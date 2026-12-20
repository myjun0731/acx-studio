"""CLI entry point for skill-comply."""

from __future__ import annotations

import argparse
import logging
import subprocess
import sys
from pathlib import Path
from typing import Any

import yaml

from scripts.grader import grade
from scripts.report import generate_report
from scripts.runner import _redact_home_path, run_scenario, setup_builtins
from scripts.scenario_generator import generate_scenarios
from scripts.spec_generator import generate_spec

logger = logging.getLogger(__name__)


def _positive_int(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError(f"must be a positive integer, got {value}")
    return number


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")

    parser = argparse.ArgumentParser(
        description="skill-comply: Measure skill compliance rates",
    )
    parser.add_argument(
        "skill",
        type=Path,
        help="Path to skill/rule file to test",
    )
    parser.add_argument(
        "--model",
        default="sonnet",
        help="Model for scenario execution (default: sonnet)",
    )
    parser.add_argument(
        "--gen-model",
        default="haiku",
        help="Model for spec/scenario generation (default: haiku)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Generate spec and scenarios without executing",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Output report path (default: results/<skill-name>.md)",
    )

    parser.add_argument(
        "--max-turns",
        type=_positive_int,
        default=30,
        help="Turn cap per scenario; long multi-step workflows need more (default: 30)",
    )
    parser.add_argument(
        "--timeout",
        type=_positive_int,
        default=900,
        help="Seconds per scenario before the partial trace is graded (default: 900)",
    )
    parser.add_argument(
        "--fixtures",
        type=Path,
        default=None,
        help="Directory copied into every scenario sandbox (plans, config, sources)",
    )

    args = parser.parse_args()

    if args.fixtures is not None and not args.fixtures.is_dir():
        logger.error("Error: Fixtures directory not found: %s", args.fixtures)
        sys.exit(1)

    if not args.skill.is_file():
        logger.error("Error: Skill file not found: %s", args.skill)
        sys.exit(1)

    # Step 1: Generate compliance spec
    logger.info("[1/4] Generating compliance spec from %s...", args.skill.name)
    spec = generate_spec(args.skill, model=args.gen_model)
    logger.info("       %d steps extracted", len(spec.steps))

    # Step 2: Generate scenarios
    spec_yaml = yaml.dump({
        "steps": [
            {"id": s.id, "description": s.description, "required": s.required}
            for s in spec.steps
        ]
    })
    logger.info("[2/4] Generating scenarios (3 prompt strictness levels)...")
    try:
        scenarios = generate_scenarios(args.skill, spec_yaml, model=args.gen_model)
    except (ValueError, yaml.YAMLError) as exc:
        logger.error("Error: scenario generation returned unusable YAML: %s",
                     _redact_home_path(str(exc))[:500])
        sys.exit(1)
    logger.info("       %d scenarios generated", len(scenarios))

    for s in scenarios:
        logger.info("       - %s: %s", s.level_name, s.description[:60])

    if args.dry_run:
        logger.info("\n[dry-run] Spec and scenarios generated. Skipping execution.")
        logger.info("\nSpec: %s (%d steps)", spec.id, len(spec.steps))
        for step in spec.steps:
            marker = "*" if step.required else " "
            logger.info("  [%s] %s: %s", marker, step.id, step.description)
        return

    # Step 3: Execute scenarios
    logger.info("[3/4] Executing scenarios (model=%s)...", args.model)
    graded_results: list[tuple[str, Any, list[Any]]] = []
    timed_out_levels: tuple[str, ...] = ()
    failed_levels: tuple[str, ...] = ()
    setup_skipped: tuple[str, ...] = ()
    setup_ignored: tuple[str, ...] = ()

    for scenario in scenarios:
        logger.info("       Running %s...", scenario.level_name)
        # One failed scenario (sandbox setup, the scenario agent, or the classifier
        # timing out / failing / returning unparseable output) must not discard the
        # scenarios that already ran: record it and still write the report.
        # ClassifierParseError is a RuntimeError.
        try:
            run = run_scenario(
                scenario,
                model=args.model,
                max_turns=args.max_turns,
                timeout=args.timeout,
                fixtures_dir=args.fixtures,
            )
            result = grade(spec, list(run.observations))
        except (RuntimeError, ValueError, OSError, subprocess.TimeoutExpired) as exc:
            detail = _redact_home_path(f"{type(exc).__name__}: {exc}")[:300]
            failed_levels += (f"{scenario.level_name} ({detail})",)
            logger.error(
                "       %s failed and is not graded: %s", scenario.level_name, detail,
            )
            continue
        if run.setup_skipped:
            setup_skipped += tuple(f"{scenario.level_name}: {cmd}" for cmd in run.setup_skipped)
            logger.warning(
                "       %s: %d setup command(s) did not complete (not run, or exited non-zero), so the sandbox differs "
                "from what the scenario assumed: %s",
                scenario.level_name, len(run.setup_skipped),
                _redact_home_path("; ".join(run.setup_skipped))[:300],
            )
        ignored = setup_builtins(getattr(scenario, "setup_commands", ()))
        if ignored:
            setup_ignored += tuple(f"{scenario.level_name}: {cmd}" for cmd in ignored)
            logger.warning(
                "       %s: %d shell builtin setup command(s) were not run, so every setup command ran in "
                "the sandbox root: %s",
                scenario.level_name, len(ignored), _redact_home_path("; ".join(ignored))[:300],
            )
        if run.timed_out:
            timed_out_levels += (scenario.level_name,)
            logger.warning(
                "       %s hit the %ds timeout; its partial trace is graded, "
                "so compliance may be understated.",
                scenario.level_name, args.timeout,
            )
        graded_results.append((scenario.level_name, result, list(run.observations)))
        logger.info("       %s: %.0f%%", scenario.level_name, result.compliance_rate * 100)

    # Step 4: Generate report
    skill_name = args.skill.parent.name if args.skill.stem == "SKILL" else args.skill.stem
    output_path = args.output or (Path(__file__).parent.parent / "results" / f"{skill_name}.md")
    logger.info("[4/4] Generating report...")

    report = generate_report(args.skill, spec, graded_results, scenarios=scenarios)
    conditions = [
        "> Execution boundary: setup supplies a local gh simulation and a local bare origin. "
        "This report verifies no live GitHub pull request, merge, or hosted CI result.",
    ]
    if timed_out_levels:
        conditions += [
            f"> Incomplete execution: {len(timed_out_levels)} scenario(s) timed out. "
            "Their partial traces were graded; the reported compliance is not a completed run.",
        ]
    if setup_skipped:
        conditions += [
            f"> Incomplete setup: {len(setup_skipped)} setup command(s) did not complete "
            "(refused by the setup allowlist, executable not found, argument not safe for a batch file, "
            "or ran and exited non-zero), so those sandboxes "
            "differ from the scenario's premise: "
            + _redact_home_path("; ".join(setup_skipped)).replace("\n", " ")[:1000],
        ]
    if setup_ignored:
        conditions += [
            f"> Setup working directory: {len(setup_ignored)} shell builtin setup command(s) (cd, pushd, popd) "
            "were not run, so every setup command ran in the sandbox root, not the directory the scenario "
            "assumed: "
            + _redact_home_path("; ".join(setup_ignored)).replace("\n", " ")[:1000],
        ]
    if failed_levels:
        conditions += [
            f"> Incomplete execution: {len(failed_levels)} of {len(scenarios)} scenario(s) "
            "could not be run or classified and are not graded: "
            + "; ".join(failed_levels).replace("\n", " "),
        ]
    report = report.replace("\n\n", "\n\n" + "\n".join(conditions) + "\n\n", 1)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(report, encoding="utf-8")
    logger.info("       Report saved to %s", output_path)

    # Summary
    if not graded_results:
        logger.error("No scenario was graded.")
        sys.exit(1)
    overall = sum(r.compliance_rate for _, r, _obs in graded_results) / len(graded_results)
    logger.info("\n%s", "=" * 50)
    if failed_levels:
        label = (
            f"Compliance over {len(graded_results)} of {len(scenarios)} "
            "graded scenario(s) (incomplete)"
        )
    elif timed_out_levels:
        label = "Partial-trace Compliance (incomplete)"
    else:
        label = "Overall Compliance"
    logger.info("%s: %.0f%%", label, overall * 100)
    if overall < spec.threshold_promote_to_hook:
        logger.info(
            "Recommendation: Some steps have low compliance. "
            "Consider promoting them to hooks. See the report for details."
        )
    if failed_levels:
        sys.exit(1)


if __name__ == "__main__":
    main()
