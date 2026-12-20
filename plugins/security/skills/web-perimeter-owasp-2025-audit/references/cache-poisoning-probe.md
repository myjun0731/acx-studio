# Cache Poisoning Probe Scripts

## Bounded probe

```bash
set -euo pipefail
CB_A="$(openssl rand -hex 8)"
CB_B="$(openssl rand -hex 8)"
if [[ ! "${CB_A}" =~ ^[0-9a-f]{16}$ ]] || [[ ! "${CB_B}" =~ ^[0-9a-f]{16}$ ]] || [[ "${CB_A}" == "${CB_B}" ]]; then
  echo "Fail closed: invalid cache-buster entropy" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT

TARGET_BASE="https://example.com/"
# Step 1: Prove query-key isolation (max 3 attempts for HIT on CB_A, then MISS on CB_B)
CACHE_HIT=0
for attempt in 1 2 3; do
  curl -sS --connect-timeout 3 --max-time 5 -D "${WORK_DIR}/iso_a_headers.txt" -o /dev/null "${TARGET_BASE}?__cb=${CB_A}"
  if grep -Eiq '^(cf-cache-status:\s*HIT|x-cache:\s*Hit|age:\s*[1-9])' "${WORK_DIR}/iso_a_headers.txt"; then
    CACHE_HIT=1
    break
  fi
done
curl -sS --connect-timeout 3 --max-time 5 -D "${WORK_DIR}/iso_b_headers.txt" -o /dev/null "${TARGET_BASE}?__cb=${CB_B}"
if [[ "${CACHE_HIT}" -ne 1 ]] || ! grep -Eiq '^(cf-cache-status:[[:space:]]*MISS([[:space:]]|$)|x-cache:[[:space:]]*Miss([[:space:]]|$))' "${WORK_DIR}/iso_b_headers.txt" || grep -Eiq '^(cf-cache-status:[[:space:]]*HIT|x-cache:[[:space:]]*Hit|age:[[:space:]]*[1-9])' "${WORK_DIR}/iso_b_headers.txt"; then
  echo "Aborting live probe: query-key cache isolation not proven; use isolated staging." >&2
  exit 1
fi

# Step 2: Isolated GET probe on a fresh cache-buster key
CB_PROBE="$(openssl rand -hex 8)"
[[ "${CB_PROBE}" =~ ^[0-9a-f]{16}$ && "${CB_PROBE}" != "${CB_A}" && "${CB_PROBE}" != "${CB_B}" ]] || exit 1
PROBE_URL="${TARGET_BASE}?__cb=${CB_PROBE}"

curl -sS --connect-timeout 3 --max-time 5 \
  -D "${WORK_DIR}/probe_headers.txt" -o "${WORK_DIR}/probe_body.txt" "${PROBE_URL}" \
  -H "X-Forwarded-Host: cache-probe.invalid" \
  -H "X-Forwarded-Scheme: nothttps"

# Step 3: Clean follow-up GET to the identical URL without probe headers
curl -sS --connect-timeout 3 --max-time 5 \
  -D "${WORK_DIR}/clean_headers.txt" -o "${WORK_DIR}/clean_body.txt" "${PROBE_URL}"
```

## Self-contained local staging fixture

```bash
python3 - << 'EOF'
import http.server, threading, urllib.request

STORE = {}
class EdgeFixture(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        mode, _, query = self.path.partition("?")
        xfh = self.headers.get("X-Forwarded-Host", "clean.example")
        # /vulnerable caches by query only (unkeyed X-Forwarded-Host)
        # /safe includes X-Forwarded-Host in the cache key (negative control)
        key = (mode, query) if mode == "/vulnerable" else (mode, query, xfh)
        if key in STORE:
            body, hit = STORE[key], "HIT"
        else:
            body = f"<link href='https://{xfh}/app.js'>".encode()
            STORE[key], hit = body, "MISS"
        self.send_response(200)
        self.send_header("CF-Cache-Status", hit)
        self.end_headers()
        self.wfile.write(body)

srv = http.server.HTTPServer(("127.0.0.1", 0), EdgeFixture)
port = srv.server_port
threading.Thread(target=srv.serve_forever, daemon=True).start()

def check_path(path):
    url = f"http://127.0.0.1:{port}{path}?__cb=deadbeef01234567"
    req1 = urllib.request.Request(url, headers={"X-Forwarded-Host": "cache-probe.invalid"})
    urllib.request.urlopen(req1, timeout=3).read()
    resp2 = urllib.request.urlopen(url, timeout=3)
    body2 = resp2.read().decode()
    hit2 = resp2.headers.get("CF-Cache-Status")
    return hit2 == "HIT" and "cache-probe.invalid" in body2

assert check_path("/vulnerable") is True, "Expected positive replay detection on /vulnerable"
assert check_path("/safe") is False, "Expected negative control to stay clean on /safe"
srv.shutdown()
print("Staging fixture verified: positive replay detected and negative control clean.")
EOF
```
