"""Read-only evidence discovery for explicitly selected business modules."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol, TypeVar


class AuditReport(Protocol):
    def section(self, title: str) -> None: ...
    def ok(self, message: str) -> None: ...
    def warn(self, message: str) -> None: ...
    def fail(self, message: str) -> None: ...


ReportT = TypeVar("ReportT", bound=AuditReport, contravariant=True)


class LinkChecker(Protocol[ReportT]):
    def __call__(
        self, root: Path, files: list[Path], report: ReportT,
        *, skip_templates: bool = True,
    ) -> None: ...


# -- local carrier per role: a nested CLAUDE.md, which Claude Code loads on demand
# -- when it works in that directory; the mapped role path is the shared fallback --
LOCAL_CARRIERS = (("agents", "CLAUDE.md"), ("context", "CONTEXT.md"))


def carrier_candidates(root: Path, module: Path, name: str, mapped: str) -> list[Path]:
    directories = [module, *module.parents]
    directories = [root] if module == root else directories[:directories.index(root) + 1]
    candidates = [directory / name for directory in directories] + [root / mapped]
    return list(dict.fromkeys(candidates))


def check_modules(
    root: Path,
    roles: dict[str, str],
    names: list[str],
    report: ReportT,
    resolve_source: Callable[[Path, Path], Path | None],
    read_source: Callable[[Path, ReportT, str], str | None],
    check_links: LinkChecker[ReportT],
) -> None:
    """Use the audit's existing containment, UTF-8 and Markdown checks unchanged."""
    report.section("modules")
    sources: set[Path] = set()
    # -- the root constitution is always loaded; it is not module-specific evidence --
    constitution = resolve_source(root, root / roles["constitution"])
    has_constitution = constitution is not None and constitution.is_file()
    # Claude Code loads both ./CLAUDE.md and ./.claude/CLAUDE.md at launch, so neither
    # is module-specific evidence, whichever one is mapped as the constitution.
    root_instructions = {constitution} if has_constitution else set()
    for launch_file in ("CLAUDE.md", ".claude/CLAUDE.md"):
        candidate_file = root / launch_file
        if candidate_file.is_file():
            resolved_file = resolve_source(root, candidate_file)
            if resolved_file is not None:
                root_instructions.add(resolved_file)
    for name in sorted(set(names)):
        requested = Path(name)
        module = resolve_source(root, root / requested)
        if requested.is_absolute() or module is None or not module.is_dir():
            report.fail(
                f"Module must be a repository-relative directory inside root: {name!r}"
            )
            continue
        module_label = str(module.relative_to(root))
        report.ok(f"Selected module: {module_label!r}")
        for role, filename in LOCAL_CARRIERS:
            found = False
            seen: set[Path] = set()
            for candidate in carrier_candidates(root, module, filename, roles[role]):
                if not candidate.exists() and not candidate.is_symlink():
                    continue
                resolved = resolve_source(root, candidate)
                if resolved is not None and resolved in seen:
                    continue
                if resolved is not None:
                    seen.add(resolved)
                if resolved is None or not resolved.is_file():
                    report.fail(
                        f"Module {role} source must be a repository-contained regular file: "
                        f"{str(candidate.relative_to(root))!r}"
                    )
                    found = True
                    break
                if read_source(resolved, report, f"module {role} source") is None:
                    found = True
                    break
                source_label = str(candidate.relative_to(root))
                if role == "agents" and resolved in root_instructions:
                    if module == root:
                        report.ok(
                            f"Module {module_label!r} is the repository root; its {role} "
                            f"source is the root constitution {source_label!r}"
                        )
                    elif candidate.parent == module:
                        report.warn(
                            f"Local {role} source {source_label!r} resolves to the "
                            "root constitution; it adds no module-specific rules"
                        )
                    else:
                        # -- an ancestor hit on the constitution is not module evidence --
                        continue
                    sources.add(resolved)
                    found = True
                    break
                sources.add(resolved)
                if candidate.parent == module:
                    report.ok(f"Local {role} source: {source_label!r}")
                else:
                    report.warn(
                        f"Shared {role} candidate: {source_label!r}; "
                        f"confirm it covers module {module_label!r}"
                    )
                found = True
                break
            if not found:
                report.warn(
                    f"No {role} source found for module {module_label!r}"
                    + (" beyond the root constitution" if role == "agents" and has_constitution else "")
                    + "; review existing rules or glossary before creating a file"
                )
    check_links(root, sorted(sources), report, skip_templates=False)
    report.warn(
        "Module responsibilities, instruction loading, terminology and code/contract "
        "consistency require semantic review; file presence is not proof of coverage"
    )
