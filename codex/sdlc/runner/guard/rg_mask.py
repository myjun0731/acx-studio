"""Secret masking, summaries and error signatures for runguard records (pure: no files, time, env or stdin).

mask(text)                       replace secret values with *** (19 patterns, names and header names kept)
summarize(text, n, mode)         "masked": mask -> collapse whitespace -> cut to n (n <= 200)
                                 "verb":   mask -> verb of the first segment + basename of its first non-flag arg
signature(tool, command, error)  12 hex: sha1(tool + NUL + command key + NUL + normalized first 3 error lines)
detect(text)                     test-only (no hook calls it): True when mask changes the first SCAN_CHARS chars

Raw input is never returned or stored by this module; callers store only these results.
Imports no other rg_* module.
"""
import hashlib, re

MAX_SUMMARY = 200        # event schema summary maxLength (AC-011-1)
SCAN_CHARS = 4096        # prefix of the raw text that summarize/signature look at (bounds regex cost)
MASK = "***"

# "pass" and "pw" count only as a whole word part (db_pass, DB_PASS, pw, passphrase), not inside PASSAGE or upward
_SECRET_WORDS = (r"password|passwd|(?<![a-z])pass(?:phrase)?(?![a-z])|pwd|(?<![a-z])pw(?![a-z])|secret|token|"
                 r"api[_-]?key|access[_-]?key|account[_-]?key|private[_-]?key|auth|credential")

# 17 Cookie / Set-Cookie header. The header value runs to a closing single quote (one followed by whitespace, another
# quote or line end) or to line end; an apostrophe inside a value (a=it's) does not end it. Every name=value pair in
# it has its value masked: a double-quoted value as a whole (RFC 6265), otherwise up to ';', a double quote, a closing
# single quote or line end, so a comma or a space inside the value is masked with it. Attribute values (Path=/) are
# masked too, and an unquoted header line is masked up to the next ';' (both accepted: over-masking never leaks).
_COOKIE = re.compile(r"(?i)\b(?:set-)?cookie\s*:\s*(?:[^\n']|'(?=[^\s'])){0,4096}")
_COOKIE_PAIR = re.compile(r"([A-Za-z0-9_.!#$%&*+^`|~-]{1,256}=)"
                          r"(?:\"[^\"\n;]{0,4096}\"|(?:[^;\"'\n]|'(?=[^\s;'\"])){1,4096})")


def _mask_cookie(m):
    return _COOKIE_PAIR.sub(r"\1" + MASK, m.group(0))


# 18 curl cookie arguments: -b / --cookie on a line that holds curl (separated, attached -bVALUE or --cookie=VALUE).
# A value is a quoted string or a run to whitespace. A value without '=' is a cookie file name and is kept; otherwise
# each name=value pair in it is masked up to the next ';' (spaces inside a quoted value included). --cookie-jar and
# -c are not matched. One match per curl runs to line end, which keeps the scan linear and covers every later -b.
_CURL = re.compile(r"(?i:\bcurl(?:\.exe)?\b)[^\n]*")
_CURL_COOKIE = re.compile(r"((?<!\S)(?:-b|--cookie(?=[\s=]))=?\s*)(\"[^\"\n]*\"|'[^'\n]*'|\S+)")
_CURL_PAIR = re.compile(r"([^;=\s\"']{1,256}=)[^;\"']*")


def _mask_curl_value(m):
    v = m.group(2)
    if "=" not in v:
        return m.group(0)
    q = v[0] if len(v) > 1 and v[0] in "\"'" and v[-1] == v[0] else ""
    inner = v[1:-1] if q else v
    return m.group(1) + q + _CURL_PAIR.sub(r"\1" + MASK, inner) + q


def _mask_curl(m):
    return _CURL_COOKIE.sub(_mask_curl_value, m.group(0))


# 14 upper-case KEY=value in mid-line (after start, whitespace, ;&|( , a quote ' " ` or '='). Quotes cover the
# sh -c "VAR=secret cmd" and -e "VAR=secret" forms; '=' covers --env=VAR=secret. Only the key token is matched; its
# suffix is checked afterwards. A secret key's value runs to whitespace (a closing quote right after it is masked with
# it, accepted). A non-secret key does not consume its value: the scan resumes right after "KEY=", so a later secret
# joined by ; && | or '=' (A=1;DB_PASS=x, FOO=1&&MY_KEY=x) is still examined. Each key match advances the position,
# which keeps the scan linear. Keys such as MONKEY end in KEY (accepted over-mask).
_UPPER_KV = re.compile(r"(?:^|(?<=[\s;&|(\"'`=:]))([A-Z][A-Z0-9_]{0,63}=)")
# A value opening with ' or " runs to the matching closing quote on the same line (KEY="a b c" is masked whole, as
# #5 does); otherwise, or when the quote is never closed, it runs to whitespace.
_UPPER_VALUE = re.compile(r"\"[^\"\n]*\"|'[^'\n]*'|\S+")
_UPPER_SUFFIXES = ("PASS", "PASSWORD", "PASSWD", "PW", "PWD", "SECRET", "TOKEN", "KEY", "SESSION", "COOKIE",
                   "PRIVATE", "CREDENTIAL", "CREDENTIALS")


def _mask_upper_kv(text):
    out, pos = [], 0
    while True:
        m = _UPPER_KV.search(text, pos)
        if m is None:
            break
        out.append(text[pos:m.end()])
        pos = m.end()                             # a non-secret key's value is rescanned (it may hold KEY=value)
        if m.group(1)[:-1].endswith(_UPPER_SUFFIXES):
            v = _UPPER_VALUE.match(text, pos)
            if v is not None:
                out.append(MASK)
                pos = v.end()
    out.append(text[pos:])
    return "".join(out)


# (pattern, replacement) in application order. Group 1, when present, is the kept name part. A replacement may be
# a callback (re.sub repl function). A pattern with repl None (#14) is scanned by _mask_upper_kv.
# Order note: #9 (Authorization header / Bearer) runs before #5 so that "Authorization: Bearer <tok>" masks the token
# and not only the scheme word.
# #17 (cookie header) runs right after #5: placed before #5, #5 would drop the ';' after a quoted value
# ("token=*** b=***"); after #5 it stays ("token=***; b=***"). Neither order leaks; only readability differs.
# #18 (curl -b / --cookie) runs right after #17; it re-masks a pair that #5 already masked, which is idempotent.
# #14 (mid-line upper-case KEY=value) runs before #7; a KEY=value at line start is still handled by #7.
# #8 (URL credentials) keeps its slot and now masks up to the last '@' before the first '/'.
# #15 (sshpass) and #16 (registry login) run after #11 and before #12. Every other pattern keeps the 2.11 order.
# Each pattern holds at most one capped gap ({0,300}) between its anchor word and the flag, to keep the scan linear.
_PEM = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?"
                  r"(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|\Z)")
_RULES = [
    # 6 PEM private key block (whole block, so a later pattern cannot leave body lines behind)
    (_PEM, MASK),
    # 1 AWS access key id
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), MASK),
    # 2 GitHub tokens
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"), MASK),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"), MASK),
    # 3 sk- keys
    (re.compile(r"\bsk-[A-Za-z0-9_-]{16,}"), MASK),
    # 4 JWT
    (re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+"), MASK),
    # 9 Authorization header (value may be "<scheme> <credential>") and bare Bearer credentials
    (re.compile(r"(?i)(\b(?:proxy-)?authorization[\"']?\s*[:=]\s*)\S+(?:\s+\S+)?"), r"\1" + MASK),
    (re.compile(r"(?i)(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}"), r"\1" + MASK),
    # 5 key=value / key: value where the key name holds a secret word: _mask_kv below (linear form)
    (None, None),
    # 17 Cookie / Set-Cookie header values (callback, see _mask_cookie above)
    (_COOKIE, _mask_cookie),
    # 18 curl -b / --cookie values (callback, see _mask_curl above)
    (_CURL, _mask_curl),
    # 14 mid-line upper-case KEY=value whose key ends in a secret suffix: _mask_upper_kv above (rescanning form)
    (_UPPER_KV, None),
    # 7 .env lines: KEY=value at line start (over-masking of non-secret values is accepted)
    (re.compile(r"(?m)^(\s*(?:export\s+)?[A-Z][A-Z0-9_]{2,}=)\S+"), r"\1" + MASK),
    # 8 connection string password: scheme://user:pass@host. Up to the last '@' before the first '/'; when no '@'
    # comes before the first '/', the password itself may hold a raw '/' (user:pa/ss@host), so the value runs to the
    # first '@' instead. That second form over-masks host:port/path@x (accepted: over-masking never leaks). It is
    # capped at 256 chars so a run of '://a:' without '@' stays linear.
    (re.compile(r"(://[^:/\s@]+:)(?:[^\s/]*@|[^\s@]{0,256}@)"), r"\1" + MASK + "@"),
    # 10 secret flags separated by space or '=', and curl -u user:pass
    (re.compile(r"(?i)(--?(?:password|passwd|passphrase|pass|token|secret|api-?key|access-?key|client-secret|"
                r"auth-token)(?:\s+|=))\S+"), r"\1" + MASK),
    (re.compile(r"(?i)((?:^|\s)(?:-u\s*|--user(?:\s+|=))[^\s:]+:)\S+"), r"\1" + MASK),
    # 19 per-tool password flags: redis-cli -a, zip/unzip -P, sqlcmd/bcp/osql -P (upper-case P only: -p is another
    # option there), 7z -pSECRET (attached); the gap before the flag is capped at 300 chars to keep the scan linear
    (re.compile(r"((?i:\bredis-(?:cli|benchmark)(?:\.exe)?\b)[^\n]{0,300}?\s-a\s+)(?!\*\*\*)\S+"), r"\1" + MASK),
    (re.compile(r"((?i:\b(?:zip|unzip|zipcloak|sqlcmd|bcp|osql)(?:\.exe)?\b)[^\n]{0,300}?\s-P\s*)(?!\*\*\*)\S+"),
     r"\1" + MASK),
    (re.compile(r"((?i:\b7z[ar]?(?:\.exe)?\b)[^\n]{0,300}?\s-p)(?!\*\*\*)\S+"), r"\1" + MASK),
    # 11 mysql-family attached password (-pSECRET); the gap before -p is capped at 300 chars to keep the scan linear
    (re.compile(r"(?i)(\b(?:mysql|mysqldump|mariadb|mysqladmin)\b[^\n]{0,300}?\s-p)(?!\*\*\*)\S+"), r"\1" + MASK),
    # 15 sshpass -p <password> (separated or attached); the gap before -p is capped at 300 chars
    (re.compile(r"(?i)(\bsshpass\b[^\n]{0,300}?\s-p\s*)(?!\*\*\*)\S+"), r"\1" + MASK),
    # 16 registry login -p <password>: at most 8 tokens between the tool and "login" (token-count form; a second
    # character gap there would cost several times more per scan), then a 300-char capped gap before -p
    (re.compile(r"(?i)(\b(?:docker|podman|helm|nerdctl)\s+(?:\S+\s+){0,8}?login\b[^\n]{0,300}?\s-p\s+)(?!\*\*\*)\S+"),
     r"\1" + MASK),
    # 12 secrets in URL query strings
    (re.compile(r"(?i)([?&](?:token|key|sig|signature|secret|password|access_token|code)=)[^&\s]+"), r"\1" + MASK),
]
# 13 long random token: a run of >= 32 token chars holding a digit and a letter (40-char commit SHAs are masked too).
# Matched as a run and checked in a callback, which is linear and equivalent to the lookahead form in 2.11.
_LONG = re.compile(r"\b[A-Za-z0-9+/_-]{32,}={0,2}")
_HAS_DIGIT = re.compile(r"\d")
_HAS_ALPHA = re.compile(r"[A-Za-z]")


def _long_token(m):
    s = m.group(0)
    return MASK if (_HAS_DIGIT.search(s) and _HAS_ALPHA.search(s)) else s


# 5 key=value (env, JSON, header forms; case-insensitive secret word anywhere in the key name).
# 2.11 writes it as one regex with a leading [..]* before the secret word, which backtracks quadratically on long
# key-like runs. Here a key token is matched from its start and the secret word is checked afterwards; a key
# without a secret word keeps its text and its value is scanned again (so "a=password=x" still masks x).
_KV = re.compile(r"(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+[\"']?\s*[=:]\s*)")
_KV_VALUE = re.compile(r"\"[^\"]*\"|'[^']*'|\S+")
_SECRET_KEY = re.compile(r"(?i)" + _SECRET_WORDS)
_KEY_PART = re.compile(r"[A-Za-z0-9_.-]+")


def _mask_kv(text):
    out, pos = [], 0
    while True:
        m = _KV.search(text, pos)
        if m is None:
            break
        out.append(text[pos:m.end()])
        pos = m.end()                             # a non-secret key's value is rescanned (it may hold key=value)
        if _SECRET_KEY.search(_KEY_PART.match(m.group(1)).group(0)):
            v = _KV_VALUE.match(text, pos)
            if v is not None:
                out.append(MASK)
                pos = v.end()
    out.append(text[pos:])
    return "".join(out)


def mask(text):
    """Return text with secret values replaced by ***. Non-str input gives ""."""
    if not isinstance(text, str) or not text:
        return ""
    for rx, repl in _RULES:
        if rx is None:
            text = _mask_kv(text)
        elif repl is None:                        # #14: key-only pattern, scanned by _mask_upper_kv
            text = _mask_upper_kv(text)
        else:
            text = rx.sub(repl, text)
    return _LONG.sub(_long_token, text)


def detect(text):
    """Test-only: no hook calls it; the test harness uses it as a mask() oracle (low #21).
    True when text[:SCAN_CHARS] holds something mask() would replace (D-2b-09). Non-str input gives False."""
    if not isinstance(text, str):
        return False
    head = text[:SCAN_CHARS]
    return mask(head) != head


def _bounded(text):
    """Cut raw text to SCAN_CHARS. When cut, drop the trailing partial token (it may be a cut-off secret)."""
    if not isinstance(text, str):
        return ""
    if len(text) <= SCAN_CHARS:
        return text
    head = text[:SCAN_CHARS]
    m = re.search(r"\s\S*\Z", head)
    return head[:m.start()] if m else ""


_SEG_SPLIT = re.compile(r"\|\||&&|[;|&\n]")
_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


def _basename(tok):
    tok = tok.strip("\"'`")
    parts = re.split(r"[\\/]+", tok.rstrip("\\/"))
    return parts[-1] if parts and parts[-1] else tok


def _cmdkey(masked):
    """Verb of the first non-empty segment + basename of its first non-flag argument (at most 2 tokens)."""
    for seg in _SEG_SPLIT.split(masked):
        toks = [t for t in seg.split() if t not in ("(", ")", "{", "}", "!")]
        while toks and _ASSIGN.match(toks[0]):
            toks.pop(0)
        if not toks:
            continue
        out = [_basename(toks[0])]
        for t in toks[1:]:
            if not t.startswith("-"):
                out.append(_basename(t))
                break
        return " ".join(x for x in out if x)
    return ""


def summarize(text, n, mode="masked"):
    """Masked one-line summary of at most min(n, 200) chars. Masking always runs before cutting."""
    try:
        n = int(n)
    except (TypeError, ValueError):
        n = MAX_SUMMARY
    n = max(0, min(n, MAX_SUMMARY))
    masked = mask(_bounded(text))
    if mode == "verb":
        out = _cmdkey(masked)
    else:
        out = " ".join(masked.split())
    return out[:n]


_EXIT_LINE = re.compile(r"^\s*Exit code \d+\s*$")
_HEX = re.compile(r"\b[0-9a-fA-F]{16,}\b")
_PATH = re.compile(r"(?:[A-Za-z]:)?(?:[\\/]|\.{1,2}[\\/])?(?:[\w.@~+-]+[\\/])+[\w.@~+-]*")
_NUM = re.compile(r"\d+")
_SHELL_TOOLS = ("Bash", "PowerShell")


def signature(tool_name, command, error):
    """12-hex signature of an error. Different commands give different signatures for a bare 'Exit code 1';
    the same command with the same error (only line numbers, paths or hashes differ) gives the same one."""
    tool = tool_name if isinstance(tool_name, str) else ""
    cmdkey = ""
    if tool in _SHELL_TOOLS and isinstance(command, str) and command.strip():
        cmdkey = _cmdkey(mask(_bounded(command)))
    raw = _bounded(error)
    kept = "\n".join(l for l in raw.splitlines() if not _EXIT_LINE.match(l))
    body = mask(kept)
    body = _HEX.sub("<h>", body)
    body = _PATH.sub("<p>", body)
    body = _NUM.sub("0", body)
    lines = [l.strip() for l in body.splitlines() if l.strip()][:3]
    src = tool + "\0" + cmdkey + "\0" + "\n".join(lines)
    return hashlib.sha1(src.encode("utf-8", "surrogatepass")).hexdigest()[:12]
