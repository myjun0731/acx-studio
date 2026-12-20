#!/usr/bin/env python
"""Public hygiene check (neutral): no private IPs, user home paths or private terms in files bound for the public repo.

Rules (fixed)
  private-ip  RFC 1918 IPv4 addresses (10/8, 172.16/12, 192.168/16)
  home-path   a user home path in any common spelling: a Windows profile under a drive letter (single, doubled
              JSON-escaped or forward slashes, any letter case), the Git Bash drive form, the macOS Users
              directory, and a POSIX home directory (lower or upper case or digit after it)
  term#<n>    case-insensitive substring match against entry n of the private terms file. The term itself is never
              printed, so the output is safe to keep as evidence.

Private terms file
  ACT_PRIVATE_TERMS_FILE, else ~/.config/act/private-terms.txt. One entry per line, '#' starts a comment line.
  The file must live outside the repository (its real path under `git rev-parse --show-toplevel` -> exit 2).
  Missing file: WARN and skip the term check, or exit 2 with --require-terms (no empty pass). An empty file with
  --require-terms is exit 2 as well.

Encodings: UTF-8 first; UTF-16 (BOM, or the NUL pattern of ASCII text) and CP949 are decoded and checked like UTF-8
text. A file that is still undecodable binary (NUL bytes) is reported as `INFO <file> skipped (binary)`. Large files
are checked line by line (no size limit).

Archives: a .tar.gz / .tgz / .tar / .zip file is opened (stdlib tarfile / zipfile, nothing is extracted to disk) and
every regular member name and text member is checked with the same rules, reported as `ERROR <file>!<member>:<line>
<rule>` (line 0 = the member name; a flagged member name is printed as #<n>, its position, never itself). Binary
members, nested archives and members over 2 MB are skipped and counted on an `INFO <file> archive members=<n>
skipped=<k>` line. Reading stops after 10000 members or 64 MB uncompressed (bomb guard): the rest is unchecked, so this
is `ERROR <file>:0 archive-capped`. An archive that cannot be read to the end (truncated, corrupt, an encrypted member)
keeps the findings of the members read before the error and adds `ERROR <file>:0 archive-unreadable` (fail closed;
the cause is on an INFO line). A file with an archive name that tarfile / zipfile cannot even recognise (cut or
damaged before the first header, or not that archive at all) is archive-unreadable too, never `skipped (binary)`;
if its bytes still decode as text they are checked as well. --history sees only "Binary files differ" for an archive, so check the working tree
copy.

.sdlc/ (local pipeline artifacts): a file under a .sdlc/ directory is skipped only while git ignores it and does not
track it. A tracked or staged .sdlc file, or one git would add (not ignored, e.g. a clone without the ignore rule), is
checked and also reported as `ERROR <file>:0 sdlc-path`. Outside a git repository .sdlc/ is skipped.

Allow list (for files whose subject matter is a private network or a home path, e.g. a home-lab VLAN guide)
  ACT_NEUTRAL_ALLOW_FILE, else scripts/neutral-allow.txt next to this script. One entry per line, '#' comment lines:
      <rule> <path> max=<n>  # <reason>
  rule is private-ip or home-path; private terms can never be allowed. path is relative to the git top of the allow
  file (else its directory), forward slashes, no globs. The reason is required. Findings of that rule in that file are
  allowed while their count is at most n; above n every one of them is reported. A malformed entry is exit 2; an entry
  for a missing file is a WARN. Allowed findings are counted on an `INFO allowed=<n>` line and are not in findings=.
  --no-allow ignores the list (full audit).

History (--history <range>, e.g. origin/dev..HEAD)
  The working-tree checks above miss a term that a commit added and a later commit removed: once pushed it stays in
  the public history. --history checks the lines ADDED by every commit of the range (`git log -p`, the '+' lines of
  each hunk) with the same rules and reports `ERROR <commit>:<file> <rule>` (the term is never printed). The '+++'
  file header is read only between "diff --git" and the first "@@", so an added line whose text is "++ <path>" stays
  an added line; a header name with a space (TAB-terminated) or quoted special characters is unquoted.
  The allow list applies per commit and file, and only to a path that is the allowed file's own spelling (same case,
  forward slashes, no trailing space or dot), so another file of a commit cannot borrow it. A range git cannot read is exit 2.

Usage
  python scripts/check_neutral.py [--changed-since <ref>] [--history <range>] [--require-terms] [--no-allow] [paths...]
  --changed-since <ref>  add `git diff --name-only <ref>` (working tree vs ref, staged included) and
                         `git ls-files --others --exclude-standard` (untracked). No shell substitution needed, so the
                         command is the same in PowerShell and bash.
  paths                  files or directories (directories are walked, .git skipped, .sdlc as described above)
Output: `ERROR <file>:<line> <rule>` per finding; last line always `[neutral] files=<n> terms=<m> findings=<k>`.
Exit: 0 no findings (WARN allowed), 1 findings, 2 configuration error.
"""
import argparse, os, re, subprocess, sys, tarfile, zipfile, zlib
try:
    import lzma
except ImportError:          # a Python built without lzma: no LZMA member can be read either
    lzma = None
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[1]
RULES = (
    ("private-ip", re.compile(r"\b(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+\b")),
    ("home-path", re.compile(                                      # spellings: see the docstring (home-path)
        r"(?i:[a-z]:\\{1,4}users(?:\\{1,4}|/))"                     # backslash form: any character before it
        r"|(?i:(?<![a-z])[a-z]:/users(?:\\{1,4}|/))"
        r"|(?<![\w.:/-])/[a-zA-Z]/[Uu]sers/\w"
        r"|(?<![\w.:/-])/Users/\w"
        r"|/home/\w")),
)
TERMS_ENV = "ACT_PRIVATE_TERMS_FILE"
ALLOW_ENV = "ACT_NEUTRAL_ALLOW_FILE"
ALLOW_DEFAULT = ROOT / "scripts" / "neutral-allow.txt"
ALLOWABLE = {name for name, _ in RULES}
ALLOW_LINE = re.compile(r"^(?P<rule>\S+)\s+(?P<path>\S+)\s+max=(?P<max>[1-9]\d*)\s*#\s*(?P<reason>\S.*)$")
MAX_BYTES = 2 * 1024 * 1024          # read whole up to this size, line by line above it
ARCHIVE_TAR = (".tar.gz", ".tgz", ".tar")
ARCHIVE_ZIP = (".zip",)
ARCHIVE_MEMBER_MAX = 2 * 1024 * 1024  # a larger archive member is skipped (counted on the INFO line)
ARCHIVE_TOTAL_MAX = 64 * 1024 * 1024  # stop reading an archive after this many uncompressed bytes
ARCHIVE_MAX_MEMBERS = 10000
# Read errors of a broken archive: zlib and lzma decompressor errors are not OSError subclasses, so they are named
# here; every one of them ends the scan as archive-unreadable (fail closed) instead of a traceback.
_ARCHIVE_READ_ERRORS = ((OSError, tarfile.TarError, zipfile.BadZipFile, EOFError, RuntimeError, ValueError, zlib.error)
                        + ((lzma.LZMAError,) if lzma else ()))
SKIP_DIRS = {".git"}
SDLC_DIR = ".sdlc"


class ConfigError(Exception):
    """Configuration error: exit 2."""


def _git(args, cwd):
    """stdout of a git command, or None when git is missing or the command fails."""
    try:
        p = subprocess.run(["git"] + args, cwd=cwd, capture_output=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if p.returncode != 0:
        return None
    return p.stdout.decode("utf-8", "replace")


def _toplevel(cwd):
    out = _git(["rev-parse", "--show-toplevel"], cwd)
    return Path(out.strip()).resolve() if out and out.strip() else None


def _is_under(path, base):
    try:
        path.relative_to(base)
        return True
    except ValueError:
        return False


def load_terms(require):
    """Return (terms list, messages). Raises ConfigError for a configuration error."""
    raw = os.environ.get(TERMS_ENV)
    p = Path(raw).expanduser() if raw else Path.home() / ".config" / "act" / "private-terms.txt"
    real = p.resolve()
    repos = {r for r in (_toplevel(os.getcwd()), _toplevel(str(ROOT))) if r is not None}
    if any(_is_under(real, r) for r in repos):
        raise ConfigError("private terms file must be outside the repository")
    if not real.is_file():
        if require:
            raise ConfigError("private terms file required")
        return [], ["WARN private terms file not found; term check skipped"]
    try:
        text = real.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as e:
        raise ConfigError(f"cannot read private terms file ({type(e).__name__})")
    terms = []
    for line in text.splitlines():
        s = line.strip()
        if s and not s.startswith("#"):
            terms.append(s.casefold())
    if not terms:
        if require:
            raise ConfigError("private terms file has no entries")
        return [], ["WARN private terms file has no entries; term check skipped"]
    return terms, []


def load_allow(disabled):
    """Return ({(normcased real path, rule): max}, messages). Raises ConfigError for a malformed list."""
    if disabled:
        return {}, []
    raw = os.environ.get(ALLOW_ENV)
    p = Path(raw).expanduser() if raw else ALLOW_DEFAULT
    if not p.is_file():
        if raw:
            raise ConfigError("allow file not found")
        return {}, []
    base = _toplevel(str(p.resolve().parent)) or p.resolve().parent
    try:
        text = p.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as e:
        raise ConfigError(f"cannot read allow file ({type(e).__name__})")
    allow, msgs = {}, []
    for n, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        m = ALLOW_LINE.match(s)
        if not m:
            raise ConfigError(f"allow file line {n}: expected '<rule> <path> max=<n>  # <reason>'")
        rule, rel = m.group("rule"), m.group("path")
        if rule not in ALLOWABLE:
            raise ConfigError(f"allow file line {n}: rule {rule!r} cannot be allowed")
        if "\\" in rel or any(c in rel for c in "*?[") or rel.startswith("/") or ".." in rel.split("/"):
            raise ConfigError(f"allow file line {n}: path must be relative, forward slashes, no globs")
        target = (base / rel).resolve()
        if not target.is_file():
            msgs.append(f"WARN allow entry for missing file: {rel}")
            continue
        key = (os.path.normcase(str(target)), rule)
        if key in allow:
            raise ConfigError(f"allow file line {n}: duplicate entry")
        allow[key] = int(m.group("max"))
    return allow, msgs


def apply_allow(path, found, allow):
    """Split findings into (reported, allowed count) using the allow list."""
    if not allow or not found:
        return found, 0
    key = os.path.normcase(str(path.resolve()))
    reported, allowed = [], 0
    for rule in {r for _, r in found}:
        hits = [f for f in found if f[1] == rule]
        cap = allow.get((key, rule))
        if cap is not None and len(hits) <= cap:
            allowed += len(hits)
        else:
            reported += hits
    reported.sort()
    return reported, allowed


def _rel_parts(path, top):
    real = path.resolve()
    return real.relative_to(top).parts if top is not None and _is_under(real, top) else path.parts


def _excluded(path, top):
    """True when a .git directory is on the path, counted from the repository top when the file is inside it."""
    return any(part in SKIP_DIRS for part in _rel_parts(path, top)[:-1])


def _in_sdlc(path, top):
    return SDLC_DIR in _rel_parts(path, top)[:-1]


def sdlc_ignored(paths, top):
    """{normcased real path} of the .sdlc files that git ignores and does not track (the only ones skipped).

    Outside a git repository (top None) every .sdlc file counts as ignored. A file outside top is ignored too (git
    cannot add it to this repository). `git check-ignore` never lists a tracked or staged path."""
    out, ask = set(), []
    for p in paths:
        key = os.path.normcase(str(p.resolve()))
        if top is None or not _is_under(p.resolve(), top):
            out.add(key)
        else:
            ask.append((p.resolve().relative_to(top).as_posix(), key))
    if not ask:
        return out
    try:
        proc = subprocess.run(["git", "-c", "core.quotepath=off", "check-ignore", "-z", "--stdin"], cwd=str(top),
                              input="\0".join(r for r, _ in ask).encode("utf-8") + b"\0", capture_output=True,
                              timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        raise ConfigError("git check-ignore failed")
    if proc.returncode not in (0, 1):
        raise ConfigError("git check-ignore failed")
    ignored = {x for x in proc.stdout.decode("utf-8", "replace").split("\0") if x}
    out.update(key for rel, key in ask if rel in ignored)
    return out


def changed_files(ref):
    cwd = os.getcwd()
    top = _toplevel(cwd)
    if top is None:
        raise ConfigError("--changed-since needs a git repository")
    diff = _git(["-c", "core.quotepath=off", "diff", "--name-only", "-z", ref], str(top))
    if diff is None:
        raise ConfigError(f"git diff failed for ref {ref!r}")
    others = _git(["-c", "core.quotepath=off", "ls-files", "--others", "--exclude-standard", "-z"], str(top))
    if others is None:
        raise ConfigError("git ls-files failed")
    out = []
    for name in (diff + others).split("\0"):
        if name:
            p = top / name
            if p.is_file():          # a deleted file is listed by diff but has nothing to scan
                out.append(p)
    return out


def expand(paths):
    out = []
    for raw in paths:
        p = Path(raw)
        if p.is_file():
            out.append(p)
        elif p.is_dir():
            for dp, dns, fns in os.walk(p):
                dns[:] = sorted(d for d in dns if d not in SKIP_DIRS)
                out += [Path(dp) / fn for fn in sorted(fns)]
        else:
            raise ConfigError(f"path not found: {raw}")
    return out


def _display(p):
    try:
        rel = os.path.relpath(p)
    except ValueError:       # another drive on Windows
        rel = str(p)
    if rel.startswith(".."):
        rel = str(p)
    return rel.replace(os.sep, "/")


def _utf16_guess(data):
    """'utf-16-le' / 'utf-16-be' when data looks like UTF-16 text (BOM, or NUL in every other byte of ASCII text)."""
    if data[:2] == b"\xff\xfe":
        return "utf-16"
    if data[:2] == b"\xfe\xff":
        return "utf-16"
    head = data[:4096]
    if len(head) < 4:
        return None
    even, odd = head[0::2], head[1::2]
    if odd.count(0) >= 0.5 * len(odd) and even.count(0) <= 0.1 * len(even):
        return "utf-16-le"
    if even.count(0) >= 0.5 * len(even) and odd.count(0) <= 0.1 * len(odd):
        return "utf-16-be"
    return None


def decode(data):
    """(text, encoding) or (None, None) for binary. UTF-8 first, then UTF-16 (BOM or NUL pattern), then CP949 (a
    private term written in a Korean code page is still found); anything else is decoded as UTF-8 with replacement
    unless it holds NUL bytes (binary)."""
    enc = _utf16_guess(data)
    if enc:
        try:
            return data.decode(enc), enc
        except UnicodeDecodeError:
            pass
    if b"\0" in data:
        return None, None
    try:
        return data.decode("utf-8-sig"), "utf-8"
    except UnicodeDecodeError:
        pass
    try:
        return data.decode("cp949"), "cp949"
    except UnicodeDecodeError:
        return data.decode("utf-8", "replace"), "utf-8"


def _match(n, line, terms, found):
    for name, rx in RULES:
        if rx.search(line):
            found.append((n, name))
    if terms:
        low = line.casefold()
        for i, t in enumerate(terms, 1):
            if t in low:
                found.append((n, f"term#{i}"))


def _archive_kind(path):
    """(kind, why) for a file by its name. Not a .tar.gz / .tgz / .tar / .zip name: (None, None). An archive name
    whose content really is that archive: ('tar' or 'zip', None). An archive name whose content cannot be recognised
    (truncated or damaged before the first header, the probe raised, or not that archive at all): (None, <why>) --
    the caller reports it as archive-unreadable (fail closed) instead of letting it fall through to 'skipped
    (binary)'."""
    name = path.name.lower()
    if name.endswith(ARCHIVE_TAR):
        kind, probe = "tar", tarfile.is_tarfile
    elif name.endswith(ARCHIVE_ZIP):
        kind, probe = "zip", zipfile.is_zipfile
    else:
        return None, None
    try:
        if probe(str(path)):
            return kind, None
        return None, "not a readable " + kind + " archive"
    except _ARCHIVE_READ_ERRORS as e:
        return None, type(e).__name__


def _archive_members(path, kind):
    """Yield (member name, bytes or None) for the regular file members. None = over ARCHIVE_MEMBER_MAX (not read
    past the cap). Stops after ARCHIVE_MAX_MEMBERS members or ARCHIVE_TOTAL_MAX bytes read (archive bomb guard)."""
    total, count = 0, 0
    if kind == "tar":
        with tarfile.open(str(path), "r:*") as tf:
            for m in tf:
                if not m.isfile():
                    continue
                count += 1
                if count > ARCHIVE_MAX_MEMBERS or total > ARCHIVE_TOTAL_MAX:
                    yield None, None
                    return
                if m.size > ARCHIVE_MEMBER_MAX:
                    yield m.name, None
                    continue
                fh = tf.extractfile(m)
                data = fh.read(ARCHIVE_MEMBER_MAX + 1) if fh else b""
                total += len(data)
                yield m.name, data
    else:
        with zipfile.ZipFile(str(path)) as zf:
            for m in zf.infolist():
                if m.is_dir():
                    continue
                count += 1
                if count > ARCHIVE_MAX_MEMBERS or total > ARCHIVE_TOTAL_MAX:
                    yield None, None
                    return
                if m.file_size > ARCHIVE_MEMBER_MAX:
                    yield m.filename, None
                    continue
                with zf.open(m) as fh:
                    data = fh.read(ARCHIVE_MEMBER_MAX + 1)
                total += len(data)
                yield m.filename, data


def _scan_archive(path, kind, terms):
    """Check the text members of an archive (and every member name) with the same rules. A finding's line is the
    string '!<member>:<line>' (member name: line 0; a member whose name is flagged is shown as #<n>, its position). Binary, nested-archive and oversize members are skipped and
    counted on one INFO line."""
    found, skipped, members, capped = [], 0, 0, False
    try:
        for name, data in _archive_members(path, kind):
            if name is None:
                capped = True
                break
            members += 1
            hit = []
            _match(0, name, terms, hit)
            label = f"#{members}" if hit else name   # a flagged member name is never printed (term or home path)
            found += [(f"!{label}:0", rule) for _, rule in hit]
            if data is None or len(data) > ARCHIVE_MEMBER_MAX:
                skipped += 1
                continue
            text, _enc = decode(data)
            if text is None:
                skipped += 1
                continue
            for n, line in enumerate(text.splitlines(), 1):
                _match(f"!{label}:{n}", line, terms, found)
    except _ARCHIVE_READ_ERRORS as e:
        # fail closed: keep what was found before the error and report the unread rest as a finding
        found.append((":0", "archive-unreadable"))
        return True, found, f"INFO {_display(path)} unreadable archive ({type(e).__name__}) after members={members}"
    if capped:
        found.append((":0", "archive-capped"))   # members past the bomb guard were not checked
    info = None
    if skipped or capped:
        info = (f"INFO {_display(path)} archive members={members} skipped={skipped} (binary or over "
                f"{ARCHIVE_MEMBER_MAX // 1024 // 1024}MB)" + (" capped (member count or size limit)" if capped else ""))
    return True, found, info


def scan(path, terms):
    """Return (scanned: bool, findings list of (line, rule), info message or None). Files over MAX_BYTES are read
    line by line (text decoded as UTF-8 with replacement unless they start as UTF-16), never skipped. A .tar.gz /
    .tgz / .tar / .zip archive is opened and its text members are checked (see _scan_archive)."""
    kind, why = _archive_kind(path)
    if kind:
        return _scan_archive(path, kind, terms)
    if why:
        return _scan_unrecognised_archive(path, why, terms)
    try:
        size = path.stat().st_size
        if size > MAX_BYTES:
            return _scan_large(path, terms)
        data = path.read_bytes()
    except OSError as e:
        return False, [], f"INFO {_display(path)} unreadable ({type(e).__name__})"
    text, _enc = decode(data)
    if text is None:
        return False, [], f"INFO {_display(path)} skipped (binary)"
    found = []
    for n, line in enumerate(text.splitlines(), 1):
        _match(n, line, terms, found)
    return True, found, None


def _scan_unrecognised_archive(path, why, terms):
    """An archive name whose content tarfile / zipfile cannot open (see _archive_kind): archive-unreadable (fail
    closed, the cause on the INFO line). Content that still decodes as text (a plain text file under an archive name,
    an uncompressed tar cut short) is also checked line by line, so its findings are not lost."""
    found = []
    try:
        size = path.stat().st_size
        if size > MAX_BYTES:
            _ok, found, _info = _scan_large(path, terms)
        else:
            text, _enc = decode(path.read_bytes())
            for n, line in enumerate((text or "").splitlines(), 1):
                _match(n, line, terms, found)
    except OSError:
        pass
    found.append((":0", "archive-unreadable"))
    return True, found, f"INFO {_display(path)} unreadable archive ({why}) before the first member"


def _scan_large(path, terms):
    with open(path, "rb") as f:
        head = f.read(4096)
    enc = _utf16_guess(head)
    if enc is None and b"\0" in head:
        return False, [], f"INFO {_display(path)} skipped (binary)"
    found = []
    with open(path, encoding=enc or "utf-8", errors="replace", newline=None) as f:
        for n, line in enumerate(f, 1):
            _match(n, line.rstrip("\n"), terms, found)
    return True, found, None


def history_findings(rng, terms, allow, top):
    """(commits checked, findings, allowed) over the lines added by each commit of rng. Prints ERROR lines."""
    try:
        p = subprocess.run(["git", "-c", "core.quotepath=off", "log", "-p", "--no-color", "--no-ext-diff",
                            "--no-renames", "-U0", "--format=commit %H", rng, "--"], cwd=top or os.getcwd(), capture_output=True, timeout=600)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ConfigError(f"--history {rng}: git log failed ({type(e).__name__})")
    if p.returncode != 0:
        raise ConfigError(f"--history {rng}: git log failed ({p.stderr.decode('utf-8', 'replace').strip()[-200:]})")
    commits, findings, allowed = 0, 0, 0
    commit, path, found = None, None, []

    def flush():
        nonlocal findings, allowed, found
        if commit and path and found:
            target = _history_allow_target(top, path)
            kept, ok_n = apply_allow(target, found, allow) if target is not None else (sorted(found), 0)
            allowed += ok_n
            for rule in sorted({r for _, r in kept}):
                print(f"ERROR {commit[:12]}:{path} {rule}")
            findings += len({r for _, r in kept})
        found = []

    # State: 'header' from "diff --git" to the first "@@" (only there is "+++ " the file name), 'hunk' after it (every
    # '+' line is an added line, even one whose text is "++ /dev/null"), None outside a file diff.
    state = None
    for raw in p.stdout.split(b"\n"):
        line = raw.decode("utf-8", "replace").rstrip("\r")
        if state == "hunk" and line[:1] in ("+", "-", " ", "\\"):
            if line.startswith("+") and path:
                _match(0, line[1:], terms, found)
            continue
        if line.startswith("commit ") and len(line) == 47:
            flush()
            commit, path, state = line[7:], None, None
            commits += 1
        elif line.startswith("diff --git "):
            flush()
            path, state = None, "header"
        elif state == "header" and line.startswith("+++ "):
            t = _diff_path(line[4:])
            path = None if t == "/dev/null" else (t[2:] if t.startswith("b/") else t)
        elif state is not None and line.startswith("@@"):
            state = "hunk"
    flush()
    return commits, findings, allowed


def _history_allow_target(top, path):
    """The working-tree file a --history path may borrow an allow entry from, or None (no allow for it). The git path
    must name that file exactly: forward slashes, no ':' or control characters, no component ending in a space or a
    dot, and the resolved file's path relative to the top must be the same string (case included). Otherwise a
    different file of the commit ('docs\\a.md', 'docs/a.md ', 'docs/A.MD', 'docs/a.md.') would fold into an allowed
    one through Windows path normalisation."""
    if not path or "\\" in path or ":" in path or any(ord(c) < 32 for c in path):
        return None
    parts = path.split("/")
    if any(not x or x in (".", "..") or x[-1] in " ." for x in parts):
        return None
    base = Path(top) if top is not None else Path(os.getcwd()).resolve()
    target = base / path
    try:
        rel = target.resolve().relative_to(base).as_posix()
    except (OSError, ValueError):
        return None
    return target if rel == path else None


def _diff_path(t):
    """The path of a '+++ ' diff header: git ends a name holding a space with a TAB and C-quotes a name with special
    characters ("b/a\\tb", octal UTF-8 bytes)."""
    if t.startswith('"') and t.endswith('"') and len(t) >= 2:
        out, i, s = bytearray(), 0, t[1:-1]
        esc = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}
        while i < len(s):
            c = s[i]
            if c == "\\" and i + 1 < len(s):
                nxt = s[i + 1]
                oct3 = s[i + 1:i + 4]
                if len(oct3) == 3 and all(ch in "01234567" for ch in oct3):
                    out.append(int(oct3, 8) & 0xFF)
                    i += 4
                    continue
                if nxt in esc:
                    out.append(esc[nxt])
                    i += 2
                    continue
            out += c.encode("utf-8")
            i += 1
        return out.decode("utf-8", "replace")
    return t[:-1] if t.endswith("\t") else t


def run(a):
    terms, msgs = load_terms(a.require_terms)
    allow, amsgs = load_allow(a.no_allow)
    for m in msgs + amsgs:
        print(m)
    if not a.paths and not a.changed_since and not a.history:
        raise ConfigError("nothing to check: give paths, --changed-since <ref> or --history <range>")
    if a.history and not a.paths and not a.changed_since:
        commits, findings, allowed = history_findings(a.history, terms, allow, _toplevel(os.getcwd()))
        if allowed:
            print(f"INFO allowed={allowed} (allow list)")
        print(f"INFO history={a.history} commits={commits}")
        return 0, len(terms), findings
    files = expand(a.paths)
    if a.changed_since:
        files += changed_files(a.changed_since)
    top = _toplevel(os.getcwd())
    seen, todo = set(), []
    for p in files:
        key = os.path.normcase(str(p.resolve()))
        if key in seen or _excluded(p, top):
            continue
        seen.add(key)
        todo.append((p, key))
    skip = sdlc_ignored([p for p, _ in todo if _in_sdlc(p, top)], top)
    scanned, findings, allowed = 0, 0, 0
    for p, key in todo:
        if key in skip:
            continue
        ok, found, info = scan(p, terms)
        if info:
            print(info)
        if _in_sdlc(p, top):
            print(f"ERROR {_display(p)}:0 sdlc-path")
            findings += 1
        if not ok:
            continue
        scanned += 1
        found, ok_n = apply_allow(p, found, allow)
        allowed += ok_n
        for n, rule in found:          # n is a line number, or '!<member>:<line>' inside an archive
            print(f"ERROR {_display(p)}{n if isinstance(n, str) else ':' + str(n)} {rule}")
        findings += len(found)
    if allowed:
        print(f"INFO allowed={allowed} (allow list)")
    if a.history:
        commits, hf, hallowed = history_findings(a.history, terms, allow, top)
        findings += hf
        print(f"INFO history={a.history} commits={commits}" + (f" allowed={hallowed}" if hallowed else ""))
    return scanned, len(terms), findings


def main():
    ap = argparse.ArgumentParser(description="public hygiene check (private IP, home path, private terms)")
    ap.add_argument("--changed-since", metavar="REF", help="also check files changed since REF plus untracked files")
    ap.add_argument("--history", metavar="RANGE", help="also check the lines added by each commit of RANGE (git log -p)")
    ap.add_argument("--require-terms", action="store_true", help="fail (exit 2) when the private terms file is missing")
    ap.add_argument("--no-allow", action="store_true", help="ignore the allow list (full audit)")
    ap.add_argument("paths", nargs="*")
    a = ap.parse_args()
    try:
        scanned, nterms, findings = run(a)
    except ConfigError as e:
        print(f"ERROR {e}")
        print("[neutral] files=0 terms=0 findings=0")
        sys.exit(2)
    print(f"[neutral] files={scanned} terms={nterms} findings={findings}")
    sys.exit(1 if findings else 0)


if __name__ == "__main__":
    main()
