"""Tests for scripts.run.main: per-scenario failure handling and report output.

Nothing here starts a real `claude -p`: spec/scenario generation, scenario
execution and the classifier subprocess are all replaced by stand-ins.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from scripts import classifier, run, runner
from scripts.parser import ComplianceSpec, Detector, ObservationEvent, Step
from scripts.scenario_generator import Scenario

SPEC = ComplianceSpec(
    id="fixture", name="Fixture", source_rule="fixture", version="1",
    steps=(Step("a", "Read a file", True, Detector("Read a file")),),
    threshold_promote_to_hook=0.6,
)
SCENARIOS = [Scenario(f"s{i}", i, f"level{i}", "d", "p", ()) for i in (1, 2, 3)]
OBSERVATIONS = (ObservationEvent("T0000", "tool_complete", "Read", "x", "", ""),)


def _ok(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(cmd, 0, stdout='{"a": [0]}', stderr="")


@pytest.fixture
def harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Stub every external call and point run.py's default results dir at tmp."""
    skill = tmp_path / "SKILL.md"
    skill.write_text("x", encoding="utf-8")
    fake_root = tmp_path / "skill-root"
    (fake_root / "scripts").mkdir(parents=True)
    monkeypatch.setattr(run, "__file__", str(fake_root / "scripts" / "run.py"))
    monkeypatch.setattr(run, "generate_spec", lambda *a, **k: SPEC)
    monkeypatch.setattr(run, "generate_scenarios", lambda *a, **k: list(SCENARIOS))
    monkeypatch.setattr(
        run, "run_scenario",
        lambda sc, **k: runner.ScenarioRun(sc, OBSERVATIONS, tmp_path),
    )
    monkeypatch.setattr(classifier.subprocess, "run", _ok)

    def invoke(*extra: str) -> int:
        monkeypatch.setattr(sys, "argv", ["run", str(skill), *extra])
        try:
            run.main()
        except SystemExit as exc:
            return int(exc.code or 0)
        return 0

    return tmp_path, fake_root, invoke


def _fail_second_call(exc_factory):
    calls = {"n": 0}

    def fake(cmd, **kw):
        calls["n"] += 1
        if calls["n"] == 2:
            return exc_factory(cmd, kw)
        return _ok(cmd)

    return fake, calls


@pytest.mark.parametrize("failure", ["timeout", "nonzero", "unparseable"])
def test_classifier_failure_keeps_finished_scenarios(harness, monkeypatch, failure) -> None:
    tmp_path, _root, invoke = harness

    def outcome(cmd, kw):
        if failure == "timeout":
            raise subprocess.TimeoutExpired(cmd, kw.get("timeout"))
        if failure == "nonzero":
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="auth error")
        return subprocess.CompletedProcess(cmd, 0, stdout="not JSON", stderr="")

    fake, calls = _fail_second_call(outcome)
    monkeypatch.setattr(classifier.subprocess, "run", fake)
    out = tmp_path / "report.md"

    code = invoke("--output", str(out))

    assert code == 1
    assert calls["n"] == 3, "the remaining scenario still runs after a failure"
    report = out.read_text(encoding="utf-8")
    assert "| Scenarios | 2 |" in report
    assert "1 of 3 scenario(s) could not be run or classified" in report
    assert "level2 (" in report


def test_scenario_run_error_keeps_finished_scenarios(harness, monkeypatch) -> None:
    tmp_path, _root, invoke = harness

    def fake_run(sc, **_k):
        if sc.level == 2:
            raise RuntimeError("claude -p failed (rc=2)")
        return runner.ScenarioRun(sc, OBSERVATIONS, tmp_path)

    monkeypatch.setattr(run, "run_scenario", fake_run)
    out = tmp_path / "report.md"

    assert invoke("--output", str(out)) == 1
    report = out.read_text(encoding="utf-8")
    assert "| Scenarios | 2 |" in report
    assert "level2 (RuntimeError: claude -p failed (rc=2))" in report


def test_all_scenarios_failing_still_writes_report_and_exits_nonzero(harness, monkeypatch) -> None:
    tmp_path, _root, invoke = harness

    def fake_run(sc, **_k):
        raise ValueError("Sandbox base must be a directory")

    monkeypatch.setattr(run, "run_scenario", fake_run)
    out = tmp_path / "report.md"

    assert invoke("--output", str(out)) == 1
    report = out.read_text(encoding="utf-8")
    assert "| Scenarios | 0 |" in report
    assert "3 of 3 scenario(s) could not be run or classified" in report


def test_clean_run_exits_zero_without_incomplete_note(harness) -> None:
    tmp_path, _root, invoke = harness
    out = tmp_path / "report.md"

    assert invoke("--output", str(out)) == 0
    report = out.read_text(encoding="utf-8")
    assert "| Scenarios | 3 |" in report
    assert "could not be run or classified" not in report


def test_shell_builtin_setup_commands_are_reported(harness, monkeypatch) -> None:
    """cd/pushd/popd are not run, so the report says setup ran in the sandbox root."""
    tmp_path, _root, invoke = harness
    scenarios = [Scenario("s1", 1, "level1", "d", "p", ("cd sub", "git init", "pushd x"))]
    monkeypatch.setattr(run, "generate_scenarios", lambda *a, **k: list(scenarios))
    out = tmp_path / "report.md"

    assert invoke("--output", str(out)) == 0
    report = out.read_text(encoding="utf-8")
    assert "> Setup working directory: 2 shell builtin setup command(s)" in report
    assert "level1: cd sub; level1: pushd x" in report
    assert "Incomplete setup" not in report


def test_output_flag_creates_nothing_in_skill_directory(harness) -> None:
    tmp_path, fake_root, invoke = harness

    assert invoke("--output", str(tmp_path / "elsewhere" / "report.md")) == 0
    assert (tmp_path / "elsewhere" / "report.md").is_file()
    assert not (fake_root / "results").exists()


def test_default_output_goes_to_results_directory(harness) -> None:
    tmp_path, fake_root, invoke = harness

    assert invoke() == 0
    # SKILL.md files are named after their directory.
    assert (fake_root / "results" / f"{tmp_path.name}.md").is_file()


def test_dry_run_creates_no_results_directory(harness) -> None:
    _tmp_path, fake_root, invoke = harness

    assert invoke("--dry-run") == 0
    assert not (fake_root / "results").exists()


@pytest.mark.parametrize(("events", "expected"), [(1, 60), (30, 60), (120, 240)])
def test_classifier_timeout_scales_with_trace_length(monkeypatch, events, expected) -> None:
    seen: dict[str, object] = {}

    def fake(cmd, **kw):
        seen.update(kw)
        return subprocess.CompletedProcess(cmd, 0, stdout="{}", stderr="")

    monkeypatch.setattr(classifier.subprocess, "run", fake)
    trace = [
        ObservationEvent(f"T{i:04d}", "tool_complete", "Read", "x", "", "")
        for i in range(events)
    ]
    classifier.classify_events(SPEC, trace)
    assert seen["timeout"] == expected


_MALFORMED_SCENARIOS = {
    "level_not_int": "- {id: a, level: 1, level_name: x, description: d, prompt: p}\n"
                     "- {id: b, level: two, level_name: y, description: d, prompt: p}\n",
    "level_bool": "- {id: a, level: true, level_name: x, description: d, prompt: p}\n",
    "description_null": "- {id: a, level: 1, level_name: x, description: null, prompt: p}\n",
    "id_not_str": "- {id: [1, 2], level: 1, level_name: x, description: d, prompt: p}\n",
    "level_name_not_str": "- {id: a, level: 1, level_name: 3, description: d, prompt: p}\n",
}


def _scenario_cli(body: str):
    def fake(cmd, **_kw):
        return subprocess.CompletedProcess(cmd, 0, stdout="```yaml\nscenarios:\n" + body + "```\n", stderr="")
    return fake


@pytest.mark.parametrize("case", sorted(_MALFORMED_SCENARIOS))
def test_malformed_scenario_fields_raise_value_error(tmp_path, monkeypatch, case) -> None:
    from scripts import scenario_generator

    skill = tmp_path / "SKILL.md"
    skill.write_text("x", encoding="utf-8")
    monkeypatch.setattr(scenario_generator.subprocess, "run", _scenario_cli(_MALFORMED_SCENARIOS[case]))
    with pytest.raises(ValueError, match="must be"):
        scenario_generator.generate_scenarios(skill, "steps: []")


@pytest.mark.parametrize("case", sorted(_MALFORMED_SCENARIOS))
def test_malformed_scenario_fields_exit_1_without_traceback(harness, monkeypatch, case) -> None:
    from scripts import scenario_generator

    _tmp_path, _root, invoke = harness
    monkeypatch.setattr(run, "generate_scenarios", scenario_generator.generate_scenarios)
    monkeypatch.setattr(scenario_generator.subprocess, "run", _scenario_cli(_MALFORMED_SCENARIOS[case]))
    assert invoke("--dry-run") == 1
