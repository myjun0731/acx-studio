#!/usr/bin/env python
"""Plugin name-reference integrity check (refcheck).

Claude Code resolves workflow->leaf (`workflow('ns:name')`), workflow->agent (`agentType:'ns:name'`) and
any-level->skill (`... <Korean 'skill'>` / `... skill` in prompt prose) references only at runtime, after install. This static checker
scans only the local plugins in marketplace.json at install/release time, builds an inventory, extracts the three
reference kinds from workflows/*.js and matches them. Zero dependencies (Python stdlib), no node/install needed, deterministic.

Severity
  ERROR  a literal leaf or agent reference is missing from that plugin's inventory (hard runtime failure) -> exit code 1
  WARN   a prompt skill is in neither the same plugin nor a declared dependency, only in another local plugin
         (undeclared bundle drift; declaring it under dependencies clears the WARN. "apply if available")
  ERROR  a prompt skill exists nowhere (typo) - only when at least one skill in the same reference run resolves, or
         the reference is directly followed by the Korean or English word for 'guidance' (the "X skill guidance" idiom in either language), to suppress false positives
  INFO   near-duplicate skill names (e.g. database-migration vs database-migrations)

Taxonomy extensions (each finding also carries a stable "code"; kind/severity of the older checks are unchanged)
  dependencies + optionalDependencies both count as declared (bare names, or objects with no marketplace).
  WARN   undeclared       workflow('q:x') / workflow(`q:${..}`) / leaf-table entry into another local plugin q that is
                          in neither dependencies nor optionalDependencies (agentType: undeclared-agent below;
                          --coupling lists every cross-plugin edge including agentType)
  ERROR  leaf-unresolved  an entry of a `// <gen:leaf-table>` ... `// </gen:leaf-table>` table ({leaf: plugin}) does not
                          resolve. Every entry is strict (unlike the template estimate below). leaf-table = malformed table
  ERROR  nest-depth       workflow() targets an orchestrator (workflow -> workflow -> leaf, runtime throw)
  ERROR  shell-ref        workflow()/agentType/leaf-table names a deprecated shell plugin
                          (local plugin data/deprecated-plugins.json, generated from B5)
  ERROR  doc-token        a `plugin:name` token in SKILL.md / skill docs, agent bodies, commands or README.md names a
                          local plugin that has no such skill, agent, workflow or command (files inside a shell plugin
                          are exempt: its README carries the conversion table)
  WARN   undeclared-agent agentType 'q:x' into another local plugin q that is in neither dependencies nor
                          optionalDependencies (the call falls back to a generic agent when q is not installed)
  WARN   shell-dep        dependencies / optionalDependencies name a deprecated shell
  WARN   shell-desc       a plugin.json or marketplace entry description names a deprecated shell without a
                          deprecation or exclusion mark in the same clause
  WARN   doc-bare         in the same documents, a bare "`name` (plugin)" / "name(plugin)" / "plugin `name`" notation
                          whose plugin is a deprecated shell or lacks that element (the name must be an element of
                          some local plugin; fenced code blocks and block quotes are skipped)
  WARN   doc-path         a relative element path (agents/x.md, skills/x/SKILL.md, commands/x.md, workflows/x.js) that
                          resolves only inside another local plugin (outside code blocks and quotes)

The prompt-wording checks (skill references, write requests) are language-agnostic: they catch Korean and English wording.
A regression where translating or rewriting prompts silently disables a check is caught by the --self-test canary.

Usage
  python scripts/check_refs.py                 # text, exit 1 on ERROR
  python scripts/check_refs.py --format json    # JSON output
  python scripts/check_refs.py --strict         # exit 1 on WARN too (for rc/ga)
  python scripts/check_refs.py --self-test      # canary: a temp fixture (English and Korean injections) proves both guards are alive
  python scripts/check_refs.py --coupling       # JSON: cross-plugin edges {from, to, via, declared} (AC-005-3)
"""
import argparse, json, re, sys, tempfile
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[1]


# Files that are not valid UTF-8, recorded by _read and reported as ERROR encoding (never a silent empty pass).
# build_inventory clears it; extract_and_check reports it.
_BAD_ENCODING = set()


def _read(p):
    """File text. A file that is not valid UTF-8 is still read (invalid bytes replaced, so ASCII references are
    checked) and recorded in _BAD_ENCODING; an unreadable file is ''."""
    try:
        data = Path(p).read_bytes()
    except OSError:
        return ""
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        _BAD_ENCODING.add(Path(p))
        return data.decode("utf-8", "replace")


def _act_elements():
    """The router's element module (plugins/core/scripts/act_elements.py): one frontmatter parser for the router and
    this checker (BOM, inline and block lists)."""
    sdir = str(ROOT / "plugins" / "core" / "scripts")
    if sdir not in sys.path:
        sys.path.insert(0, sdir)
    import act_elements
    return act_elements


def _agent_frontmatter(path):
    """(name or None, tools set or None) of an agent file, read by act_elements.read_frontmatter (BOM, inline and block
    lists). tools None = the key is absent (all tools)."""
    fm = _act_elements().read_frontmatter(str(path))
    nm = fm.get("name")
    tools = fm.get("tools")
    return (nm.strip() if isinstance(nm, str) and nm.strip() else None,
            None if tools is None else {t for t in tools if t})


# Wording by which a prompt asks to write a file (needs a write tool). Guards against the 0.4.0 defect (design.js writer = architect).
# Language-agnostic: catches both Korean and English wording (so translating a prompt does not switch the guard off).
# English is caught only when the destination is a file/path - prose like "write a Markdown report" (returned in the body) is not a write request.
_WRITE_KO = [
    r"에\s*쓰고", r"에\s*써라", r"파일로\s*작성", r"파일을\s*작성", r"파일에\s*기록", r"저장하라",
    r"에도\s*저장", r"(?:에|로)\s*저장", r"로\s*복사하라", r"덮어쓰기",
]
_WRITE_EN = [
    # write/save/copy/append … to|into|in|as [the] [test] file|path|disk|directory|folder
    r"\b(?:write|save|copy|dump|export|store|append)\b[^.\n]{0,80}?\b(?:to|into|in|as)\s+(?:the\s+|a\s+|this\s+)?(?:[\w-]+\s+)?(?:file|path|disk|directory|folder)\b",
    # write/save/copy/append … to ${PATH}
    r"\b(?:write|save|copy|store|append)\b[^.\n]{0,80}?\b(?:to|into|in|as)\s+[`'\"]?\$\{",
    # write/save/copy/append … to|into|in|as <literal path with an extension> (docs/ARCH.md, 01-analysis.md)
    r"\b(?:write|save|copy|store|append)\b[^.\n]{0,80}?\b(?:to|into|in|as)\s+[`'\"]?(?:\.{0,2}/)?[\w-]+(?:/[\w.-]+)*\.(?:md|json|txt|ya?ml|csv|html?|xml|sql|js|ts|py|java|kt|go|rs)\b",
    # Write ${OUT} … / overwrite ${X}
    r"\b(?:write|save|create|overwrite|append)\s+[`'\"]?\$\{",
    r"\bcreate\s+(?:the|a|this)\s+(?:[\w-]+\s+)?file\b",
    r"\boverwrite\b",
]
WRITE_INTENT = re.compile("|".join(_WRITE_KO + _WRITE_EN), re.I)
# Negation or explanation before an English write phrase ("Do not overwrite", "never write ...", "how to write to a file") is not a write request.
# It counts only when it is directly before the phrase in the same clause (after the last . ; ! ? or newline). Only 'allowed/permitted/
# supposed/required to', at most one word, and 'or/nor' may sit between ("Do not modify or overwrite", "are not allowed
# to write", "no need to save", "rather than write", "instead of saving"). When another verb is negated, as in "Do not stop and write ...",
# it is still caught as a write request. Limitation: when negation and verb are further apart, as in "Do not under any circumstances write ...",
# "Never, ever write ...", it is not treated as negated (it stays an ERROR).
_NEGATED = re.compile(
    r"(?:\b(?:do|does|did|must|should|shall|will|can|may|need|is|are|was|were)\s+not"
    r"|\b(?:don't|doesn't|mustn't|shouldn't|won't|can't|cannot|never|isn't|aren't|wasn't|weren't)"
    r"|\bhow\s+to|\bno\s+need\s+to|\brather\s+than|\binstead\s+of)"
    r"(?:\s+(?:allowed|permitted|supposed|required)\s+to)?(?:\s+\w+)?(?:\s+(?:or|nor))?\s+$", re.I)


def _write_intent(prose):
    """The first write-request match that is not in a negation/explanation context (None if none).
    finditer does not overlap, so a negated match would swallow a real write request later in the same sentence
    ("Do not write anything else; save the result to docs/ARCH.md"). It searches again from the position after each match start."""
    pos = 0
    while (m := WRITE_INTENT.search(prose, pos)):
        clause = re.split(r"[.;!?\n]", prose[:m.start()])[-1]
        if not _NEGATED.search(clause):
            return m
        pos = m.start() + 1
    return None


def _prose(text):
    """Replace string escapes in JS source (backslash + n, t, r) with spaces, so a word glued right after a backslash-n
    in a prompt, such as 'Write ...', does not lose its word boundary and slip past the wording checks."""
    return re.sub(r"\\[ntr]", " ", text)
WRITE_TOOLS = {"Write", "Edit", "MultiEdit", "NotebookEdit", "Bash"}


def _agent_type_windows(text):
    """Return each agentType:'ns:name' literal with the span from the preceding agent( up to agentType (= the prompt).
    A span is used instead of bracket parsing because of nested template literals (when the prompt is a variable its definition is not seen - heuristic)."""
    code = _strip_js_comments(text)
    out = []
    for m in re.finditer(r"agentType:\s*['\"]([^'\"]+)['\"]", code):
        start = code.rfind("agent(", 0, m.start())
        out.append((m.group(1), code[start if start >= 0 else m.start():m.start()]))
    return out


# Prompt skill reference: '<kebab token run>' + the Korean word for 'skill', or '<kebab token run> skill(s)' (English).
# Run separators: '·' (Korean convention) and the English list separators ', ' / ' and ' / ' or ' / ', and '.
# Tokens may be wrapped in backticks or quotes (`x` skill, 'x' + Korean 'skill'); the English keyword also matches capitalised Skill.
_SKILL_TOKEN = r"[`'\"]?[a-z0-9][a-z0-9-]*[`'\"]?"
_SKILL_SEP = r"\s*·\s*|\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+"
SKILL_REF = re.compile(
    rf"(?<![A-Za-z0-9_'’-])({_SKILL_TOKEN}(?:(?:{_SKILL_SEP}){_SKILL_TOKEN})*)(?:\s*스킬|\s+[Ss]kills?\b)(\s*(?:지침|[Gg]uidance\b))?")


def _skill_runs(text, known):
    """Extract skill reference runs from a prompt as (token list, idiom flag). known = set of resolvable skill names.
    Idiom flag = followed by the Korean or English word for 'guidance', i.e. the "X skill guidance" form in either language.
    Tokens joined by '·' are all treated as skills (Korean convention, existing behaviour). Earlier tokens joined by English
    list separators (, / and / or) count as skills only when they contain a hyphen or are known; otherwise the run is cut there
    (e.g. 'data' in "data, and mysql-patterns skill" is prose). The token right before the 'skill' keyword (Korean or English) is always included."""
    runs = []
    for m in SKILL_REF.finditer(text):
        parts = re.split(rf"({_SKILL_SEP})", m.group(1))
        toks, seps = [t.strip("`'\"") for t in parts[0::2]], parts[1::2]
        keep = [toks[-1]]
        for i in range(len(toks) - 2, -1, -1):
            t, sep = toks[i], seps[i]
            if "·" in sep or "-" in t or t in known:
                keep.append(t)
            else:
                break
        runs.append((list(reversed(keep)), bool(m.group(2))))
    return runs


def _meta_name(text):
    m = re.search(r"export\s+const\s+meta\s*=\s*\{", text)
    if not m:
        return None
    nm = re.search(r"name:\s*['\"]([^'\"]+)['\"]", text[m.end():])
    return nm.group(1) if nm else None


def build_inventory(root):
    """Inventory only the local (source='./...') plugins of marketplace.json."""
    _BAD_ENCODING.clear()
    mkt = json.loads((root / ".claude-plugin" / "marketplace.json").read_text(encoding="utf-8"))
    plugins = {}
    skills_global = {}  # skill name -> set(plugin)
    for e in mkt.get("plugins", []):
        src = e.get("source")
        if not (isinstance(src, str) and src.startswith("./")):
            continue  # external (github/git-subdir) plugins are out of scope
        pdir = (root / src).resolve()
        pj_path = pdir / ".claude-plugin" / "plugin.json"
        if not pj_path.exists():
            continue
        pj = json.loads(pj_path.read_text(encoding="utf-8"))
        name = pj.get("name") or e.get("name")
        deps = _local_deps(pj.get("dependencies"))            # hard dependencies
        opt = _local_deps(pj.get("optionalDependencies"))     # optional dependencies (REQ-011)
        inv = {"workflows": set(), "agents": set(), "agent_tools": {}, "skills": set(), "orchestrators": set(), "dir": pdir,
               "deps": deps, "optional": opt, "declared": deps | opt, "commands": set()}
        wf_dir = pdir / "workflows"
        if wf_dir.is_dir():
            for f in wf_dir.glob("*.js"):
                txt = _read(f)
                n = _meta_name(txt)
                if n:
                    inv["workflows"].add(n)
                    if re.search(r"\bworkflow\(", _strip_js_comments(txt)):  # a file that *calls* workflow() is an orchestrator. Comments are stripped first so a workflow( inside a comment is not a false hit (calling it as a child is a two-level nesting throw)
                        inv["orchestrators"].add(n)
        ag_dir = pdir / "agents"
        if ag_dir.is_dir():
            for f in ag_dir.glob("*.md"):
                _read(f)                                   # records a non-UTF-8 agent file (ERROR encoding)
                fm_name, fm_tools = _agent_frontmatter(f)
                n = fm_name or f.stem
                inv["agents"].add(n)
                inv["agent_tools"][n] = fm_tools
        sk_dir = pdir / "skills"
        if sk_dir.is_dir():
            for d in sk_dir.iterdir():
                if d.is_dir() and (d / "SKILL.md").exists():
                    inv["skills"].add(d.name)
                    skills_global.setdefault(d.name, set()).add(name)
        cmd_dir = pdir / "commands"
        if cmd_dir.is_dir():
            inv["commands"] = {f.stem for f in cmd_dir.rglob("*.md")}
        plugins[name] = inv
    return plugins, skills_global


def _local_deps(raw):
    """Local dependency names from a plugin.json dependency list: bare names in the same marketplace, or objects with no marketplace."""
    out = set()
    for d in (raw or []):
        if isinstance(d, str):
            out.add(d)
        elif isinstance(d, dict) and not d.get("marketplace") and d.get("name"):
            out.add(d["name"])
    return out


def deprecated_shells(plugins):
    """Names of deprecated shell plugins of this marketplace, read from any local plugin's data/deprecated-plugins.json
    (generated into core at B5). Entries with a foreign marketplace are ignored. Empty before B5."""
    out = set()
    for inv in plugins.values():
        p = inv["dir"] / "data" / "deprecated-plugins.json"
        if not p.is_file():
            continue
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:
            continue
        for e in (data.get("plugins") or []) if isinstance(data, dict) else []:
            if isinstance(e, dict) and e.get("name") and e.get("marketplace") in (None, "acx-studio", "act"):
                out.add(e["name"])
    return out


_LEAF_OPEN, _LEAF_CLOSE = "// <gen:leaf-table>", "// </gen:leaf-table>"
_LEAF_ENTRY = re.compile(r"(?:['\"]([a-z0-9][a-z0-9-]*)['\"]|\b([a-z0-9][a-z0-9-]*))\s*:\s*['\"]([a-z0-9][a-z0-9:-]*)['\"]")


def leaf_tables(text):
    """Explicit leaf tables (AC-009-4): the {leaf: plugin} entries between `// <gen:leaf-table>` and `// </gen:leaf-table>`.
    Returns (refs, problems): refs = ['plugin:leaf', ...] (a value that already has ':' is taken as the full ref),
    problems = messages for an unclosed or empty table."""
    refs, problems, pos = [], [], 0
    while (i := text.find(_LEAF_OPEN, pos)) >= 0:
        j = text.find(_LEAF_CLOSE, i + len(_LEAF_OPEN))
        if j < 0:
            problems.append("닫는 표시 `// </gen:leaf-table>` 없음")
            break
        body = _strip_js_comments(text[i + len(_LEAF_OPEN):j])
        found = [(m.group(1) or m.group(2), m.group(3)) for m in _LEAF_ENTRY.finditer(body)]
        if not found:
            problems.append("리프 표가 비었거나 {leaf: 'plugin'} 형식이 아님")
        for leaf, val in found:
            refs.append(val if ":" in val else f"{val}:{leaf}")
        pos = j + len(_LEAF_CLOSE)
    return refs, problems


def _strip_js_comments(text):
    """Strip comments (block /* */ and line //) from JS source. Used when detecting orchestrators so that
    'workflow(' written in a comment or string is not mistaken for a real call (removing it is harmless when it is not a call).
    // and /* inside string literals ('...' "..." `...`, including nested ${...} in templates) are not comments - comments are
    removed only outside strings, so a URL (https://...) in a prompt does not cut off a write request or agentType after it."""
    out, i, n = [], 0, len(text)
    quote, depth = None, []   # quote: open string quote char, depth: open { count per template ${...}
    while i < n:
        c = text[i]
        if quote:
            if c == "\\" and i + 1 < n:
                out.append(text[i:i + 2]); i += 2; continue
            if quote == "`" and text.startswith("${", i):
                out.append("${"); i += 2; depth.append(0); quote = None; continue
            if c == quote or (c == "\n" and quote != "`"):
                quote = None
            out.append(c); i += 1; continue
        if text.startswith("/*", i):                     # block comment
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2; continue
        if text.startswith("//", i):                     # line comment
            j = text.find("\n", i)
            i = n if j < 0 else j; continue
        if c in "'\"`":
            quote = c
        elif depth and c == "{":
            depth[-1] += 1
        elif depth and c == "}":
            if depth[-1] == 0:                           # ${...} closed -> back in the template string
                depth.pop(); quote = "`"
            else:
                depth[-1] -= 1
        out.append(c); i += 1
    return "".join(out)


def _plain_string_arrays(text):
    """Collect the elements of plain string-array literals in a file (LEAVES etc.)."""
    out = []
    for m in re.finditer(r"=\s*\[\s*((?:['\"][a-z0-9][a-z0-9-]*['\"]\s*,?\s*)+)\]", text):
        out += re.findall(r"['\"]([a-z0-9][a-z0-9-]*)['\"]", m.group(1))
    return out


def _workflow_refs(text):
    """(literal refs, template namespaces, template estimate refs, leaf-table refs, leaf-table problems) of one workflow file."""
    lit = set(re.findall(r"workflow\(\s*['\"]([^'\"]+)['\"]", text))
    # template workflow(`ns:${...}`) -> combine ns with the plain string-array elements in the same file (cross product, an "estimate").
    # With several ns templates in one file the cross products mix, so unresolved template estimates are not ERRORs;
    # only "orchestrator two-level nesting among the references that resolve" is caught (only literals and leaf tables are strict).
    tmpl_ns = set(re.findall(r"workflow\(\s*`([a-z0-9-]+):\$\{", text))
    tmpl = {f"{ns}:{elem}" for ns in tmpl_ns for elem in _plain_string_arrays(text)}
    leaf, problems = leaf_tables(text)
    return lit, tmpl_ns, tmpl, set(leaf), problems


def extract_and_check(root, plugins, skills_global):
    findings = []
    shells = deprecated_shells(plugins)

    def add(sev, kind, ref, file, detail, code):
        findings.append({"severity": sev, "kind": kind, "code": code, "ref": ref, "file": file, "detail": detail})

    for pname, inv in plugins.items():
        wf_dir = inv["dir"] / "workflows"
        if not wf_dir.is_dir():
            continue
        for f in sorted(wf_dir.glob("*.js")):
            text = _read(f)
            rel = f.relative_to(root).as_posix()

            # 1) literal workflow('ns:name') and leaf-table entries - unresolved is an ERROR; template estimates are not strict
            lit_wf, tmpl_ns, tmpl_wf, leaf_wf, leaf_problems = _workflow_refs(text)
            for msg in leaf_problems:
                add("ERROR", "workflow", "<gen:leaf-table>", rel, f"리프 표 — {msg}", "leaf-table")

            def _undeclared(ns, ref):
                if ns != pname and ns in plugins and ns not in shells and ns not in inv["declared"]:
                    add("WARN", "workflow", ref, rel,
                        f"워크플로 참조 '{ref}' — '{pname}'이 '{ns}'를 dependencies/optionalDependencies에 선언하지 않음(단독 설치 시 누락)",
                        "undeclared")

            def _chk_wf(ref, strict, miss_code="unresolved"):
                ns, _, nm = ref.partition(":")
                if ns in shells:
                    add("ERROR", "workflow", ref, rel, f"워크플로 참조 '{ref}' — '{ns}'는 폐기된 껍데기 플러그인(역할 플러그인을 직접 참조하라)", "shell-ref")
                    return
                if ns not in plugins:
                    if strict:
                        add("ERROR", "workflow", ref, rel, f"워크플로 참조 '{ref}' — 알 수 없는 플러그인 '{ns}'", miss_code)
                    return
                if strict:
                    _undeclared(ns, ref)
                if nm not in plugins[ns]["workflows"]:
                    if strict:
                        add("ERROR", "workflow", ref, rel, f"워크플로 참조 '{ref}' — '{ns}'에 워크플로 '{nm}' 없음", miss_code)
                    return
                if nm in plugins[ns].get("orchestrators", set()):
                    add("ERROR", "workflow", ref, rel,
                        f"워크플로 참조 '{ref}' — 대상이 오케스트레이터(workflow() 호출)라 workflow()로 부르면 워크플로→워크플로(workflow-to-workflow) 2단 중첩(런타임 throw). 리프만 호출하라. 이 규칙은 워크플로 중첩에만 적용되며 서브에이전트 Agent 중첩은 CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH 이내에서 허용된다(docs/prd-ecosystem/LAYERING.md)",
                        "nest-depth")

            for ref in sorted(lit_wf):
                _chk_wf(ref, True)
            for ref in sorted(leaf_wf - lit_wf):
                _chk_wf(ref, True, "leaf-unresolved")
            for ns in sorted(tmpl_ns):
                if ns in shells:
                    add("ERROR", "workflow", f"{ns}:*", rel, f"템플릿 워크플로 참조 '{ns}:${{…}}' — '{ns}'는 폐기된 껍데기 플러그인", "shell-ref")
                else:
                    _undeclared(ns, f"{ns}:*")
            for ref in sorted(tmpl_wf - lit_wf - leaf_wf):
                if ref.partition(":")[0] not in shells:
                    _chk_wf(ref, False)

            # 2) agentType: 'ns:name'
            for ref in sorted(set(re.findall(r"agentType:\s*['\"]([^'\"]+)['\"]", text))):
                ns, _, nm = ref.partition(":")
                if ns in shells:
                    add("ERROR", "agent", ref, rel, f"agentType '{ref}' — '{ns}'는 폐기된 껍데기 플러그인(역할 플러그인을 직접 참조하라)", "shell-ref")
                elif ns not in plugins:
                    add("ERROR", "agent", ref, rel, f"agentType '{ref}' — 알 수 없는 플러그인 '{ns}'", "unresolved")
                elif nm not in plugins[ns]["agents"]:
                    add("ERROR", "agent", ref, rel, f"agentType '{ref}' — '{ns}'에 에이전트 '{nm}' 없음", "unresolved")
                elif ns != pname and ns not in inv["declared"]:
                    add("WARN", "agent", ref, rel,
                        f"agentType '{ref}' — '{pname}'이 '{ns}'를 dependencies/optionalDependencies에 선언하지 않음"
                        f"(단독 설치 시 일반 에이전트로 폴백)", "undeclared-agent")

            # 2.5) write capability: the prompt asks for a file write but the agentType agent's tools have no write tool -> ERROR
            for ref, window in _agent_type_windows(text):
                ns, _, nm = ref.partition(":")
                if ns not in plugins or nm not in plugins[ns]["agents"]:
                    continue  # already an ERROR in 2) above
                tools = plugins[ns]["agent_tools"].get(nm)
                hit = _write_intent(_prose(window))
                if hit and tools is not None and not (tools & WRITE_TOOLS):
                    add("ERROR", "agent-write", ref, rel,
                        f"agentType '{ref}' — 프롬프트가 파일 쓰기('{hit.group(0)}')를 요구하지만 tools({', '.join(sorted(tools))})에 쓰기 도구가 없음",
                        "write-tool")

            # 3) prompt skills: '<kebab token run>' + Korean 'skill' / '<kebab token run> skill'
            for tokens, guided in _skill_runs(_prose(text), inv["skills"] | set(skills_global)):
                resolved = [t for t in tokens if t in inv["skills"] or t in skills_global]
                if not resolved and not guided:
                    continue  # treated as prose and skipped (false-positive suppression). With the "X skill guidance" idiom a lone typo is still caught
                for t in tokens:
                    if t in inv["skills"]:
                        continue  # same plugin, OK
                    elif t in skills_global:
                        providers = skills_global[t]
                        if providers & inv.get("declared", set()):
                            continue  # provided by a declared (hard or optional) dependency plugin -> not a warning
                        other = ",".join(sorted(providers))
                        add("WARN", "skill", t, rel,
                            f"스킬 '{t}' — '{pname}'에 없고 '{other}'에만 있음(의존성 미선언, 단독 설치 시 누락)", "undeclared")
                    else:
                        add("ERROR", "skill", t, rel, f"스킬 '{t}' — 어느 로컬 플러그인에도 없음(오타 의심)", "typo")

    # 4) near-duplicate skill names (singular/plural) - applied to every local plugin, with or without workflows.
    #    (The loop above skips plugins without a workflows directory via continue, so this is a separate loop
    #     to avoid missing singular/plural confusion in the skills of plugins that have no workflows.)
    for pname, inv in plugins.items():
        sk = inv["skills"]
        for s in sorted(sk):
            if s + "s" in sk:
                add("INFO", "dup", s, pname, f"유사 스킬명 '{s}' / '{s}s' 공존 — 혼동 주의", "dup")

    # 5) document plugin:name tokens (AC-009-3): SKILL.md and skill docs, agent bodies, commands, README.md
    names = {p: inv["skills"] | inv["agents"] | inv["workflows"] | inv["commands"] for p, inv in plugins.items()}
    shell_dirs = [plugins[s]["dir"] for s in shells if s in plugins]
    for f in doc_files(root, plugins):
        if any(d == f or d in f.parents for d in shell_dirs):
            continue  # the shell README carries the old -> new conversion table on purpose
        rel = f.relative_to(root).as_posix()
        body = _strip_moved_regions(_read(f))
        for ns, nm in doc_tokens(body, plugins):
            if nm not in names[ns]:
                add("ERROR", "doc", f"{ns}:{nm}", rel, f"문서 토큰 '{ns}:{nm}' — '{ns}'에 스킬·에이전트·워크플로·커맨드 '{nm}' 없음", "doc-token")
        # 5b) bare "`name` (plugin)" / "plugin `name`" notation naming a shell or a plugin that lacks the element
        prose = _doc_prose(body)
        for nm, ns in doc_bare_refs(prose, plugins):
            if ns in shells:
                add("WARN", "doc", f"{nm} ({ns})", rel,
                    f"문서 표기 '{nm} ({ns})' — '{ns}'는 폐기된 껍데기 플러그인(역할 플러그인 이름으로 적어라)", "doc-bare")
            elif nm not in names[ns]:
                where = ",".join(sorted(p for p, n in names.items() if nm in n and p not in shells))
                add("WARN", "doc", f"{nm} ({ns})", rel,
                    f"문서 표기 '{nm} ({ns})' — '{ns}'에 '{nm}' 없음('{where}'에 있다)", "doc-bare")
        # 5c) relative element paths (agents/x.md, skills/x/SKILL.md ...) that resolve only inside another plugin
        own = next((inv["dir"] for inv in plugins.values() if inv["dir"] in f.parents), None)
        for path, others in doc_cross_paths(prose, f, own, root, plugins):
            add("WARN", "doc", path, rel,
                f"상대경로 '{path}' — 이 플러그인에 없고 '{','.join(others)}' 플러그인 폴더에만 있음(설치 후 끊긴다)",
                "doc-path")

    # 6) dependency declarations naming a deprecated shell: installing the plugin pulls the empty shell back in
    #    (optional dependencies install transitively too), so the declaration has to name the role plugin instead.
    for pname, inv in sorted(plugins.items()):
        rel = (inv["dir"] / ".claude-plugin" / "plugin.json").relative_to(root).as_posix()
        for key, names in (("dependencies", inv["deps"]), ("optionalDependencies", inv["optional"])):
            for s in sorted(names & shells):
                if s != pname:
                    add("WARN", "dependency", s, rel,
                        f"{key}에 폐기된 껍데기 플러그인 '{s}' — 설치하면 빈 껍데기가 함께 깔린다(역할 플러그인을 선언하라)",
                        "shell-dep")

    # 6b) descriptions (plugin.json and the marketplace entry) that name a deprecated shell as if it were live.
    #     A mention marked as deprecated or excluded in the same clause ("폐기된 X", "X 제외", "excluding X") is fine.
    descs = []
    for pname, inv in sorted(plugins.items()):
        if pname in shells:
            continue
        pj = inv["dir"] / ".claude-plugin" / "plugin.json"
        try:
            descs.append((pname, pj.relative_to(root).as_posix(), json.loads(_read(pj)).get("description")))
        except ValueError:
            pass
    try:
        mkt = json.loads(_read(root / ".claude-plugin" / "marketplace.json"))
        descs += [(e.get("name"), ".claude-plugin/marketplace.json", e.get("description"))
                  for e in mkt.get("plugins", []) if isinstance(e, dict) and e.get("name") not in shells]
    except ValueError:
        pass
    for pname, rel, desc in descs:
        for s in shell_mentions(desc, shells):
            add("WARN", "description", s, rel,
                f"'{pname}' description이 폐기된 껍데기 플러그인 '{s}'를 살아 있는 것처럼 언급(역할 플러그인을 적어라)",
                "shell-desc")

    # 7) files that are not valid UTF-8: their references were read with replacement characters, so say so
    for f in sorted(_BAD_ENCODING):
        try:
            rel = f.resolve().relative_to(root.resolve()).as_posix()
        except ValueError:
            rel = f.as_posix()
        add("ERROR", "encoding", "utf-8", rel, "UTF-8이 아닌 파일 — 참조 검사가 깨진 글자로 읽었다(UTF-8로 저장하라)",
            "encoding")

    # remove duplicate findings
    seen, uniq = set(), []
    for fnd in findings:
        key = (fnd["severity"], fnd["kind"], fnd["ref"], fnd["file"])
        if key not in seen:
            seen.add(key)
            uniq.append(fnd)
    return uniq


def doc_files(root, plugins):
    """Documents whose plugin:name tokens are checked: plugins' skills/**/*.md, agents/*.md, commands/**/*.md,
    docs/**/*.md, workflows/*.md, every README.md under a local plugin, and the repository README.md."""
    out = set()
    for inv in plugins.values():
        d = inv["dir"]
        for pat in ("skills/**/*.md", "agents/*.md", "commands/**/*.md", "docs/**/*.md", "workflows/*.md",
                    "**/README.md"):
            out.update(x for x in d.glob(pat) if x.is_file())
    top = Path(root) / "README.md"
    if top.is_file():
        out.add(top)
    return sorted(out)


_MOVED_REGION = re.compile(r"<!-- gen:(moved-in|moved-out) -->.*?<!-- /gen:\1 -->", re.S)


def _strip_moved_regions(text):
    """text without the generated old -> new tables of plugin READMEs (gen_taxonomy readme_moved). Like the shell
    README and RENAMES.md they name the old call names on purpose; the rest of the file is still checked."""
    return _MOVED_REGION.sub("", text or "")


def doc_tokens(text, plugins):
    """(plugin, name) for each `plugin:name` token whose plugin is a local plugin. A token glued to a word, path, URL or
    @ on its left (foo-core:x, a/core:x, x@core:y) is not a reference, nor is one that continues as a file name on its
    right (docs:guide.md)."""
    if not plugins:
        return []
    alt = "|".join(re.escape(p) for p in sorted(plugins, key=len, reverse=True))
    pat = rf"(?<![\w./@:-])({alt}):([a-z0-9][a-z0-9-]*)(?![\w-]|\.\w)"
    return [(m.group(1), m.group(2)) for m in re.finditer(pat, text)]


def _doc_prose(text):
    """Document text without fenced code blocks (``` / ~~~) and block quotes (lines starting with >): examples and
    quoted upstream text are not references of this plugin. Blank lines keep the line count."""
    out, fence = [], None
    for line in (text or "").splitlines():
        s = line.lstrip()
        if fence:
            if s.startswith(fence):
                fence = None
            out.append("")
            continue
        if s.startswith(("```", "~~~")):
            fence = s[:3]
            out.append("")
            continue
        out.append("" if s.startswith(">") else line)
    return "\n".join(out)


def doc_bare_refs(text, plugins):
    """(name, plugin) for the bare notations "`name` (plugin)", "name(plugin)" (a hyphenated name) and "plugin `name`"
    whose plugin is a local plugin and whose name is an element (skill, agent, workflow, command) of some local plugin.
    A name that is no element anywhere is prose and skipped (false-positive suppression)."""
    if not plugins:
        return []
    known = set()
    for inv in plugins.values():
        known |= inv["skills"] | inv["agents"] | inv["workflows"] | inv["commands"]
    alt = "|".join(re.escape(p) for p in sorted(plugins, key=len, reverse=True))
    out = []
    after = rf"(?:`([a-z0-9][a-z0-9-]*)`|(?<![\w`:/.-])([a-z0-9]+(?:-[a-z0-9]+)+)(?![\w`/.-]))[ \t]*\([ \t]*({alt})[ \t]*\)"
    for m in re.finditer(after, text):
        out.append((m.group(1) or m.group(2), m.group(3)))
    before = rf"(?<![\w./@:`-])({alt})[ \t]+`([a-z0-9][a-z0-9-]*)`"
    for m in re.finditer(before, text):
        out.append((m.group(2), m.group(1)))
    return [(nm, ns) for nm, ns in out if nm in known and nm != ns]


_ELEMENT_PATH = re.compile(r"(?<![\w./-])((?:\.\./)*(?:agents|skills|commands|workflows)/[\w.-]+(?:/[\w.-]+)*\.(?:md|js))")


def doc_cross_paths(text, f, own, root, plugins):
    """[(path, [other plugins])] for relative element paths (agents/x.md, skills/x/SKILL.md, commands/x.md,
    workflows/x.js) that resolve neither next to the file, nor in its own plugin, nor at the repository top, but do
    exist in another local plugin. A path that exists nowhere (an upstream repository's layout) is not reported."""
    out = []
    for m in _ELEMENT_PATH.finditer(text):
        path = m.group(1)
        bare = re.sub(r"^(?:\.\./)+", "", path)
        local = [f.parent / path, Path(root) / bare] + ([own / bare] if own else [])
        if any(c.exists() for c in local):
            continue
        others = sorted(p for p, inv in plugins.items() if inv["dir"] != own and (inv["dir"] / bare).is_file())
        if others:
            out.append((path, others))
    return out


_DEPRECATION_MARK = re.compile(r"폐기|제외|제거|deprecat|retired|removed|exclud|except|without", re.I)


def shell_mentions(desc, shells):
    """Deprecated shell names that a description mentions without a deprecation or exclusion mark in the same clause
    (the clause ends at , ; . ( ) + or a line break)."""
    if not isinstance(desc, str) or not shells:
        return []
    out = []
    for s in sorted(shells):
        for m in re.finditer(rf"(?<![\w-]){re.escape(s)}(?![\w-])", desc):
            left = re.split(r"[,;.()+\n]", desc[:m.start()])[-1]
            right = re.split(r"[,;.()+\n]", desc[m.end():])[0]
            if not (_DEPRECATION_MARK.search(left) or _DEPRECATION_MARK.search(right)):
                out.append(s)
                break
    return out


def coupling(root=ROOT):
    """Cross-plugin edges for AC-005-3: [{from, to, via: [kinds], refs: [...], declared: hard|optional|None}], sorted.
    via kinds: workflow (literal, template namespace, leaf table), agent (agentType), skill (prompt skill that resolves
    only in another plugin). The plugin's own references and unknown plugins are not edges."""
    root = Path(root)
    plugins, skills_global = build_inventory(root)
    edges = {}

    def edge(src, dst, via, ref):
        if dst == src or dst not in plugins:
            return
        e = edges.setdefault((src, dst), {"via": set(), "refs": set()})
        e["via"].add(via)
        e["refs"].add(ref)

    for pname, inv in plugins.items():
        wf_dir = inv["dir"] / "workflows"
        if not wf_dir.is_dir():
            continue
        for f in sorted(wf_dir.glob("*.js")):
            text = _read(f)
            lit, tmpl_ns, _, leaf, _ = _workflow_refs(text)
            for ref in lit | leaf:
                edge(pname, ref.partition(":")[0], "workflow", ref)
            for ns in tmpl_ns:
                edge(pname, ns, "workflow", f"{ns}:*")
            for ref in set(re.findall(r"agentType:\s*['\"]([^'\"]+)['\"]", text)):
                edge(pname, ref.partition(":")[0], "agent", ref)
            for tokens, _ in _skill_runs(_prose(text), inv["skills"] | set(skills_global)):
                for t in tokens:
                    if t not in inv["skills"]:
                        for prov in skills_global.get(t, ()):
                            edge(pname, prov, "skill", t)
    out = []
    for (src, dst), e in sorted(edges.items()):
        inv = plugins[src]
        declared = "hard" if dst in inv["deps"] else "optional" if dst in inv["optional"] else None
        out.append({"from": src, "to": dst, "via": sorted(e["via"]), "refs": sorted(e["refs"]), "declared": declared})
    return out


def check(root=ROOT):
    plugins, skills_global = build_inventory(Path(root))
    return extract_and_check(Path(root), plugins, skills_global)


def summary(root=ROOT):
    """Sorted '<SEVERITY> <code> <ref> <file>' lines (stable, order-free form for fixtures and tests)."""
    return sorted(f"{f['severity']} {f['code']} {f['ref']} {f['file']}" for f in check(root))


_SELFTEST_CASES = [
    # (file name, workflow source, expected (severity, kind, ref) or None = there must be no finding)
    # A skill typo is an ERROR only when at least one skill in the same run resolves (false-positive rule) -> real-skill is put in the run.
    ("skill_en.js", "await agent('Apply the real-skill and cannary-skill skill guidance if available.')",
     ("ERROR", "skill", "cannary-skill")),
    ("skill_ko.js", "await agent('있으면 real-skill·cannary-skill 스킬 지침을 적용하라.')",
     ("ERROR", "skill", "cannary-skill")),
    ("skill_lone_en.js", "await agent('Apply the codebase-onbaording skill guidance if available.')",
     ("ERROR", "skill", "codebase-onbaording")),
    ("skill_lone_ko.js", "await agent('codebase-onbaording 스킬 지침이 있으면 적용하라.')",
     ("ERROR", "skill", "codebase-onbaording")),
    ("skill_list_en.js", "await agent('Apply the real-skill, other-skill and typo-skil skill guidance if available.')",
     ("ERROR", "skill", "typo-skil")),
    ("write_en.js", "await agent(`Write the finished document to the file ${p}.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_esc_en.js", "await agent(`Review it.\\nWrite ${OUT} as Markdown.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_ko.js", "await agent(`완성본을 ${p} 에 파일로 작성하라.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_copy_en.js", "await agent(`Copy the content of ${a} verbatim to ${b} (overwrite).`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_litpath_en.js", "await agent(`Write the result to docs/ARCH.md.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_saveas_en.js", "await agent(`Save the analysis as 01-analysis.md in the work folder.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_append_en.js", "await agent(`Append the summary to ${p}.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_url_en.js", "await agent(`See https://example.com for context. Write the finished document to the file ${p}.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_negother_en.js", "await agent(`Do not stop early; write the result to docs/ARCH.md.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("skill_tick_en.js", "await agent('Apply the `codebase-onbaording` Skill guidance if available.')",
     ("ERROR", "skill", "codebase-onbaording")),
    ("skill_dq_en.js", "await agent(`Apply the \"codebase-onbaording\" skill guidance if available.`)",
     ("ERROR", "skill", "codebase-onbaording")),
    # A negated write verb must not swallow a real write request later in the same sentence (re-checked at each match start).
    ("write_negswallow_en.js", "await agent(`Do not write anything else; save the result to docs/ARCH.md.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_negswallow2_en.js", "await agent(`Never copy the input verbatim, write the summary to docs/ARCH.md.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    # when other words follow the negation word, it is not a negation
    ("write_isnot_en.js", "await agent(`The draft is not final, so write the result to docs/ARCH.md.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    ("write_rather_en.js", "await agent(`Rather than summarizing, write the result to docs/ARCH.md.`, { agentType: 'canary:reader' })",
     ("ERROR", "agent-write", "canary:reader")),
    # negative controls: there must be no false positives
    ("ok_skill.js", "await agent('Apply the real-skill and other-skill skill guidance. Review naming skills and data, and real-skill skill.')", None),
    ("ok_prose.js", "await agent('Write a Markdown report in the user\\'s language. Write from an architect\\'s perspective.', { agentType: 'canary:reader' })", None),
    ("ok_writer.js", "await agent(`Write the finished document to the file ${p}.`, { agentType: 'canary:writer' })", None),
    ("ok_negated.js", "await agent('Do not overwrite anything; report only. Never write to the file ${p}.', { agentType: 'canary:reader' })", None),
    ("ok_howto.js", "await agent('Explain how to write to a file in Java as part of the review.', { agentType: 'canary:reader' })", None),
    ("ok_copy_answer.js", "await agent('Copy the error message into your answer. See https://example.com/a.md for context.', { agentType: 'canary:reader' })", None),
    ("ok_comment.js", "await agent(`Review only.`, // then write the result to docs/ARCH.md\n  { agentType: 'canary:reader' })", None),
    ("ok_neg_or.js", "await agent(`Do not modify or overwrite any file; report only.`, { agentType: 'canary:reader' })", None),
    ("ok_neg_allowed.js", "await agent(`You only read; you are not allowed to write to the file.`, { agentType: 'canary:reader' })", None),
    ("ok_noneed.js", "await agent(`There is no need to save it to a file; return the text.`, { agentType: 'canary:reader' })", None),
    ("ok_rather.js", "await agent(`Rather than write to a file, return the text.`, { agentType: 'canary:reader' })", None),
    ("ok_instead.js", "await agent(`Instead of a copy to the file, return the text as a diff.`, { agentType: 'canary:reader' })", None),
    # the s of a possessive 's is not a skill token
    ("ok_possessive.js", "await agent(`Apply each plugin's skill guidance if available. Apply the reviewer’s skill guidance too.`)", None),
]


def self_test():
    """Canary: inject English and Korean defects into a temp marketplace fixture and check that both guards (skill
    references, write capability) catch them and that the negative controls have no false positives. exit 1 on failure."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        (root / ".claude-plugin").mkdir()
        (root / ".claude-plugin" / "marketplace.json").write_text(
            json.dumps({"name": "canary", "plugins": [{"name": "canary", "source": "./p"}]}), encoding="utf-8", newline="\n")
        p = root / "p"
        (p / ".claude-plugin").mkdir(parents=True)
        (p / ".claude-plugin" / "plugin.json").write_text(json.dumps({"name": "canary"}), encoding="utf-8", newline="\n")
        (p / "agents").mkdir()
        (p / "agents" / "reader.md").write_text("---\nname: reader\ntools: Read, Grep, Glob\n---\nread-only\n", encoding="utf-8", newline="\n")
        (p / "agents" / "writer.md").write_text("---\nname: writer\ntools: Read, Write\n---\nwriter\n", encoding="utf-8", newline="\n")
        for sk in ("real-skill", "other-skill"):
            (p / "skills" / sk).mkdir(parents=True)
            (p / "skills" / sk / "SKILL.md").write_text(f"---\nname: {sk}\ndescription: x\n---\n", encoding="utf-8", newline="\n")
        (p / "workflows").mkdir()
        for fn, body, _ in _SELFTEST_CASES:
            name = fn[:-3].replace("_", "-")
            (p / "workflows" / fn).write_text(
                f"export const meta = {{ name: '{name}' }}\n{body}\n", encoding="utf-8", newline="\n")
        found = check(root)
    bad = 0
    for fn, _, want in _SELFTEST_CASES:
        rel = f"p/workflows/{fn}"
        got = [(f["severity"], f["kind"], f["ref"]) for f in found if f["file"] == rel and f["severity"] in ("ERROR", "WARN")]
        ok = (want in got) if want else (not got)
        bad += not ok
        print(f"  {'ok ' if ok else 'FAIL'} {fn}: expected {want or 'no finding'}, got {got or 'none'}")
    # taxonomy guards: optional dependencies, leaf table, nesting, shell references, document tokens (exact finding set)
    with tempfile.TemporaryDirectory() as td:
        _write_fixture(Path(td), _SELFTEST_TAX_FILES)
        got = summary(Path(td))
    for line in sorted(set(_SELFTEST_TAX_EXPECT) | set(got)):
        ok = (line in got) == (line in _SELFTEST_TAX_EXPECT)
        bad += not ok
        if not ok:
            print(f"  FAIL taxonomy: {'missing' if line in _SELFTEST_TAX_EXPECT else 'unexpected'} {line}")
    print(f"  {'ok ' if got == sorted(_SELFTEST_TAX_EXPECT) else 'FAIL'} taxonomy fixture: {len(got)} findings")
    print(f"[refcheck self-test] {'PASS' if not bad else f'FAIL ({bad})'}")
    return bad == 0


def _write_fixture(root, files):
    """Write {relative path: str | dict(JSON)} under root (LF, UTF-8)."""
    for rel, body in files.items():
        p = Path(root) / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body if isinstance(body, str) else json.dumps(body), encoding="utf-8", newline="\n")


# Synthetic marketplace for the taxonomy guards (names are synthetic: pa, pb, q, shellp).
_SELFTEST_TAX_FILES = {
    ".claude-plugin/marketplace.json": {"name": "fx", "plugins": [
        {"name": n, "source": f"./{n}"} for n in ("pa", "pb", "q", "shellp")]},
    "pa/.claude-plugin/plugin.json": {"name": "pa", "optionalDependencies": ["q"]},
    "pa/workflows/opt.js": "export const meta = { name: 'opt' }\nawait workflow('q:leaf')\n",
    "pa/workflows/leafa.js": "export const meta = { name: 'leafa' }\nreturn { ok: true }\n",
    "pa/workflows/orch.js": "export const meta = { name: 'orch' }\nawait workflow('pa:leafa')\n",
    "pa/workflows/nest.js": "export const meta = { name: 'nest' }\nawait workflow('pa:orch')\n",
    "pa/workflows/table.js": ("export const meta = { name: 'table' }\n// <gen:leaf-table>\n"
                              "const LEAF = { 'leafa': 'pa', leaf: 'q', 'leafx': 'nope' }\n// </gen:leaf-table>\n"
                              "for (const n of Object.keys(LEAF)) await workflow(`${LEAF[n]}:${n}`)\n"),
    "pa/workflows/shell.js": ("export const meta = { name: 'shell' }\nawait workflow('shellp:y')\n"
                              "await agent('x', { agentType: 'shellp:x' })\n"),
    "pa/skills/s1/SKILL.md": "---\nname: s1\ndescription: x\n---\nUse q:leaf, pa:s1 and pa:no-such-skill. See https://h/q:zz and x@q:zz.\n",
    "pb/.claude-plugin/plugin.json": {"name": "pb"},
    "pb/workflows/undecl.js": "export const meta = { name: 'undecl' }\nawait workflow('q:leaf')\n",
    "q/.claude-plugin/plugin.json": {"name": "q"},
    "q/workflows/leaf.js": "export const meta = { name: 'leaf' }\nreturn { ok: true }\n",
    "q/data/deprecated-plugins.json": {"version": 1, "plugins": [{"name": "shellp", "marketplace": "act"}]},
    "shellp/.claude-plugin/plugin.json": {"name": "shellp"},
    "shellp/README.md": "Conversion table: shellp:gone -> q:leaf\n",
}
_SELFTEST_TAX_EXPECT = [
    "ERROR doc-token pa:no-such-skill pa/skills/s1/SKILL.md",
    "ERROR leaf-unresolved nope:leafx pa/workflows/table.js",
    "ERROR nest-depth pa:orch pa/workflows/nest.js",
    "ERROR shell-ref shellp:x pa/workflows/shell.js",
    "ERROR shell-ref shellp:y pa/workflows/shell.js",
    "WARN undeclared q:leaf pb/workflows/undecl.js",
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--format", choices=["text", "json"], default="text")
    ap.add_argument("--strict", action="store_true", help="WARN 도 실패(exit 1)로 취급")
    ap.add_argument("--self-test", action="store_true", help="카나리 픽스처로 언어 무관 가드가 동작하는지 확인")
    ap.add_argument("--coupling", action="store_true", help="플러그인 간 참조 간선과 의존 선언 여부를 JSON으로 출력(AC-005-3)")
    a = ap.parse_args()
    if a.self_test:
        sys.exit(0 if self_test() else 1)
    if a.coupling:
        print(json.dumps(coupling(ROOT), ensure_ascii=False, indent=2))
        sys.exit(0)
    findings = check(ROOT)
    n_err = sum(1 for f in findings if f["severity"] == "ERROR")
    n_warn = sum(1 for f in findings if f["severity"] == "WARN")

    if a.format == "json":
        print(json.dumps(findings, ensure_ascii=False, indent=2))
    else:
        if not findings:
            print("[refcheck] 이름 참조 무결성 OK")
        for f in findings:
            mark = {"ERROR": "✘", "WARN": "!", "INFO": "·"}[f["severity"]]
            print(f"  {mark} [{f['severity']}] {f['file']}: {f['detail']}")
        print(f"[refcheck] ERROR {n_err} · WARN {n_warn} · 총 {len(findings)}")

    fail = n_err > 0 or (a.strict and n_warn > 0)
    sys.exit(1 if fail else 0)


if __name__ == "__main__":
    main()
