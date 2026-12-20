"""Shared utilities for skill-comply scripts."""

from __future__ import annotations

import subprocess
import tempfile

# Spec/scenario generation and classification only need text back. The prompts
# carry the file under test and scenario tool output, so these calls get no
# tools, no MCP servers, and a scratch working directory instead of the user's
# project (whose settings, allow rules and CLAUDE.md would otherwise apply).
TEXT_ONLY_FLAGS = ("--tools", "", "--strict-mcp-config")


def run_text_claude(prompt: str, model: str, timeout: float) -> subprocess.CompletedProcess:
    """Run a text-only `claude -p` call from an empty temporary directory."""
    with tempfile.TemporaryDirectory(prefix="skill-comply-text-") as scratch:
        return subprocess.run(
            ["claude", "-p", "--model", model, "--output-format", "text", *TEXT_ONLY_FLAGS],
            input=prompt,
            capture_output=True,
            encoding="utf-8",
            timeout=timeout,
            cwd=scratch,
        )


def extract_yaml(text: str) -> str:
    """Extract YAML from LLM output, stripping markdown fences if present."""
    lines = text.strip().splitlines()
    if lines and lines[0].startswith("```"):
        lines = lines[1:]
    if lines and lines[-1].startswith("```"):
        lines = lines[:-1]
    return "\n".join(lines)
