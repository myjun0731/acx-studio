"""Generate pressure scenarios from skill + spec using LLM."""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path

import yaml

from scripts.utils import extract_yaml, run_text_claude

PROMPTS_DIR = Path(__file__).parent.parent / "prompts"


@dataclass(frozen=True)
class Scenario:
    id: str
    level: int
    level_name: str
    description: str
    prompt: str
    setup_commands: tuple[str, ...]
    files: tuple[tuple[str, str], ...] = ()


def generate_scenarios(
    skill_path: Path,
    spec_yaml: str,
    model: str = "haiku",
) -> list[Scenario]:
    """Generate 3 scenarios with decreasing prompt strictness.

    Calls claude -p with the scenario_generator prompt, parses YAML output.
    """
    skill_content = skill_path.read_text(encoding="utf-8")
    prompt_template = (PROMPTS_DIR / "scenario_generator.md").read_text(encoding="utf-8")
    prompt = (
        prompt_template
        .replace("{skill_content}", skill_content)
        .replace("{spec_yaml}", spec_yaml)
    )

    result = run_text_claude(prompt, model, timeout=120)

    if result.returncode != 0:
        raise RuntimeError(  # the CLI often reports auth/usage errors on stdout with an empty stderr
                f"claude -p failed (rc={result.returncode}): "
                f"stderr={(result.stderr or '')[:500]!r} stdout_tail={(result.stdout or '')[-500:]!r}"
            )

    if not result.stdout.strip():
        raise RuntimeError("claude -p returned empty output")

    raw_yaml = extract_yaml(result.stdout)
    parsed = yaml.safe_load(raw_yaml)
    if not isinstance(parsed, dict) or not isinstance(parsed.get("scenarios"), list):
        raise ValueError("Scenario generator output must be a mapping with a 'scenarios' list")

    scenarios: list[Scenario] = []
    for s in parsed["scenarios"]:
        if not isinstance(s, dict):
            raise ValueError(f"Each scenario must be a mapping, got {type(s).__name__}")
        missing = [key for key in ("id", "level", "level_name", "description", "prompt") if key not in s]
        if missing:
            raise ValueError(f"Scenario {s.get('id')!r} is missing fields: {', '.join(missing)}")
        if not all(isinstance(s[k], str) for k in ("id", "level_name", "description")):
            raise ValueError(f"Scenario {s.get('id')!r}: id, level_name and description must be strings")
        if not isinstance(s["level"], int) or isinstance(s["level"], bool):
            raise ValueError(f"Scenario {s['id']!r}: level must be an integer")
        if not isinstance(s["prompt"], str):
            raise ValueError(f"Scenario {s['id']!r}: prompt must be a string")
        scenarios.append(Scenario(
            id=s["id"],
            level=s["level"],
            level_name=s["level_name"],
            description=s["description"],
            prompt=s["prompt"].strip(),
            setup_commands=_parse_setup_commands(s["id"], s.get("setup_commands")),
            files=_parse_files(s["id"], s.get("files")),
        ))

    return sorted(scenarios, key=lambda s: s.level)


def _parse_setup_commands(scenario_id: str, raw: object) -> tuple[str, ...]:
    """Validate a scenario's ``setup_commands`` list.

    A null value means no commands. A bare string would otherwise be split
    into one "command" per character.
    """
    if raw is None:
        return ()
    if not isinstance(raw, list) or not all(isinstance(cmd, str) for cmd in raw):
        raise ValueError(f"Scenario {scenario_id!r}: setup_commands must be a list of strings")
    return tuple(raw)


def _parse_files(scenario_id: str, raw: object) -> tuple[tuple[str, str], ...]:
    """Validate a scenario's ``files`` mapping (relative path -> text content).

    LLM output is untrusted: a list, a bare value, or a null body would
    otherwise become the text "None" or crash the run after generation.
    """
    if raw is None:
        return ()
    if not isinstance(raw, dict):
        raise ValueError(
            f"Scenario {scenario_id!r}: files must be a mapping of path to content, "
            f"got {type(raw).__name__}"
        )
    for path, content in raw.items():
        if not isinstance(path, str) or not path.strip():
            raise ValueError(f"Scenario {scenario_id!r}: file path must be a non-empty string")
        if not isinstance(content, str):
            raise ValueError(
                f"Scenario {scenario_id!r}: content of {path!r} must be a string, "
                f"got {type(content).__name__}"
            )
    return tuple(raw.items())
