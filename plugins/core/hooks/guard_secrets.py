#!/usr/bin/env python
"""PreToolUse guardrail: block writes (Edit/Write/MultiEdit) to secret and key files.
exit 2 = blocked (the reason is passed to Claude). Ordinary files pass (exit 0).
Only the file name (basename) is checked, after normalization: Windows opens a name with trailing
dots/spaces or a ':stream' suffix (.env::$DATA) as the same file, so without normalization
`.env.` or `id_rsa ` would bypass the check.
A name that contains 'credential' or an SSH private-key name (id_rsa, id_dsa, id_ecdsa, id_ed25519)
anywhere is blocked (including variants such as deploy_id_rsa and gcpcredentials.json). Code and
document extensions (CredentialService.java, credentials-guide.md, valid_ecdsa.py) are not secret
files and pass, as do .env sample files (.env.example and similar) and SSH public keys (.pub).
Also blocked: a backup copy of a secret file (a.pem.bak, .env~, id_rsa.old: backup suffixes are stripped before the
check), common credential files (.pgpass, .htpasswd, *.tfvars, kubeconfig, .kube/config, .docker/config.json,
service-account*.json). When the file already exists its resolved name is checked too, so a symlink or a Windows 8.3
short name (ENV~1.PRO for .env.production) cannot alias a secret file; the same holds for a folder alias (KUBE~1/config,
a symlinked .kube), also for a file not created yet. An existing short-name-shaped file whose long name cannot be read
is blocked, unless the folder listing shows that name itself as the file's long name (note~1.md is an ordinary file).
Scope: only the Edit/Write/MultiEdit tools reach this hook. A shell command (Bash/PowerShell redirection, cp, tee) is
not checked here; it goes through Claude Code's own permission prompts.
stdin is read as UTF-8 bytes whatever the console code page is, so a non-ASCII file name cannot crash or slip past the
check (cp949 consoles)."""
import sys, json, os, re

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# Code and document extensions that are not secret files even when the name contains credential or a key name
CODE_DOC_EXT = {
    "py", "js", "jsx", "ts", "tsx", "mjs", "cjs", "java", "kt", "kts", "scala", "groovy", "go", "rs", "rb",
    "php", "cs", "fs", "vb", "swift", "m", "mm", "c", "h", "cc", "cpp", "hpp", "dart", "lua", "pl", "sh",
    "ps1", "sql", "vue", "svelte", "html", "css", "scss", "md", "mdx", "rst", "adoc",
}

HIGH_RISK = [
    # Certificates and key stores
    r"\.pem$", r"\.key$", r"\.p12$", r"\.pfx$", r"\.jks$", r"\.keystore$", r"\.ppk$",
    # SSH private keys and their copies (id_rsa.bak, id_ed25519_old ...). Public .pub keys are excluded in is_secret below
    r"^id_(rsa|dsa|ecdsa|ed25519)",
    # Credential file formats (.git-credentials, .netrc)
    r"^\.git-credentials", r"^[._]netrc$",
    # Secret value files
    r"\.secret", r"secrets?\.(json|ya?ml|txt)$",
    # Environment files (.env, .env.local, .env.production ...), excluding sample files
    r"^\.env$", r"^\.env\.(?!(example|sample|template|dist|defaults)$).+$",
    # Package registry tokens
    r"^\.npmrc$", r"^\.pypirc$",
    # Password and credential files of common tools
    r"^\.pgpass$", r"^\.htpasswd$", r"\.tfvars$", r"^kubeconfig(\.ya?ml)?$", r"^service[-_]?account.*\.json$",
]
# Credential files known by their folder as well as their name (.kube/config, .docker/config.json)
PARENT_NAMED = {(".kube", "config"), (".kube", "config.yaml"), (".docker", "config.json")}
# Backup suffixes stripped before the check (a.pem.bak, .env~, id_rsa.old, secrets.json.orig)
BACKUP_SUFFIX = re.compile(r"(~|\.(bak|backup|old|orig|save|sav|swp|tmp|copy))$")
# A Windows 8.3 short name (same shape as runguard's SHORT_NAME_RE): it may alias any long name
SHORT_NAME = re.compile(r"^[^~\\/.]{1,6}~[0-9]{1,6}(\.[^\\/.]{0,3})?$")
# A key name or credential inside the name (deploy_id_rsa, backup-id_ed25519, gcpcredentials.json); code and document extensions pass
EMBEDDED = re.compile(r"id_(rsa|dsa|ecdsa|ed25519)|credential")


def normalize(path):
    base = os.path.basename(str(path).replace("\\", "/"))
    base = base.split(":", 1)[0]          # NTFS alternate data streams (.env::$DATA, id_rsa:x)
    base = base.rstrip(" .")              # trailing dots/spaces that Windows ignores (.env. / id_rsa )
    return base.lower()


def strip_backup(base):
    """Name without backup suffixes (a.pem.bak.old -> a.pem). The name itself when nothing is left."""
    while True:
        cut = BACKUP_SUFFIX.sub("", base)
        if cut == base or not cut.strip("."):
            return base
        base = cut


def is_secret(base):
    if not base:
        return False
    stripped = strip_backup(base)
    if stripped != base and _is_secret_name(stripped):
        return True
    return _is_secret_name(base)


def _is_secret_name(base):
    if base.endswith(".pub") and re.search(r"id_(rsa|dsa|ecdsa|ed25519)", base):
        return False
    if any(re.search(p, base) for p in HIGH_RISK):
        return True
    if EMBEDDED.search(base):
        ext = base.rsplit(".", 1)[1] if "." in base.lstrip(".") else ""
        return ext not in CODE_DOC_EXT
    return False


def _parent(path):
    parts = [p for p in str(path).replace("\\", "/").split("/") if p]
    return parts[-2].lower().rstrip(" .") if len(parts) > 1 else ""


def _resolved(path):
    """Resolved path of an existing file (symlink target; on Windows also the long name of an 8.3 alias), else None."""
    try:
        if os.path.lexists(path):
            return os.path.realpath(path)
    except Exception:
        pass
    return None


def _listed(path, base):
    """True when the folder listing holds a long name equal to base, i.e. base is the file's real name and not an 8.3
    alias (a directory listing returns long names only). False when the folder cannot be listed."""
    try:
        folder = os.path.dirname(str(path).replace("\\", "/")) or "."
        return any(normalize(n) == base for n in os.listdir(folder))
    except Exception:
        return False


def blocked_name(path, nt=None):
    """The name to report when writing path must be blocked, else None. nt: treat path as a Windows path
    (default: the running OS)."""
    nt = (os.name == "nt") if nt is None else nt
    raw = os.path.basename(str(path).replace("\\", "/")).lower()
    base = normalize(path)
    for name in (base, raw):
        if is_secret(name):
            return base or raw
    if (_parent(path), base) in PARENT_NAMED:
        return f"{_parent(path)}/{base}"
    real = _resolved(path)
    if real is None:
        # A new file: its own name was checked above, but its folder may be an alias (KUBE~1, a symlinked folder)
        rdir = _resolved(os.path.dirname(str(path).replace("\\", "/")))
        if rdir is not None and (normalize(rdir), base) in PARENT_NAMED:
            return f"{normalize(rdir)}/{base}"
        return None
    rbase = normalize(real)
    if is_secret(rbase):
        return rbase                      # symlink or 8.3 alias (ENV~1.PRO) of a secret file
    if (_parent(real), rbase) in PARENT_NAMED:
        return f"{_parent(real)}/{rbase}"  # reached through an aliased folder (KUBE~1/config, a symlinked .kube)
    if nt and SHORT_NAME.fullmatch(base) and rbase == base and not _listed(path, base):
        return base                       # an existing 8.3 alias whose long name could not be read: fail closed
    return None


def read_input():
    """Hook input decoded as UTF-8 from the raw bytes (the console code page must not matter)."""
    return json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))


def main():
    try:
        data = read_input()
    except Exception:
        sys.exit(0)
    if not isinstance(data, dict):
        sys.exit(0)
    ti = data.get("tool_input") or {}
    if not isinstance(ti, dict):  # Edit/Write always send an object; nothing to inspect otherwise
        sys.exit(0)
    path = ti.get("file_path") or ti.get("path") or ""
    if not path:
        sys.exit(0)
    try:
        name = blocked_name(path)
    except Exception:
        name = os.path.basename(str(path)) or "?"   # an unexpected error must not let the write through
    if name:
        try:
            sys.stderr.write(
                f"[guard-secrets] '{name}' 은(는) 비밀/키 파일로 보여 쓰기를 막았습니다. "
                f"의도된 변경이면 사람이 직접 편집하거나, core 플러그인의 hooks/guard_secrets.py 에서 예외 처리하세요.\n"
            )
            sys.stderr.flush()
        except Exception:
            pass
        sys.exit(2)
    sys.exit(0)

if __name__ == "__main__":
    main()
