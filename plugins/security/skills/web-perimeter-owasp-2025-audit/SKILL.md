---
name: web-perimeter-owasp-2025-audit
description: Passive, non-destructive web perimeter security audit mapped to OWASP Top 10:2025 — cache poisoning, exposed manifests and /.git, security headers, and AI crawler rules. Use when auditing production domains, configuring Cloudflare/Vercel/Nginx edge security, or running pre-launch perimeter checks.
metadata:
  hosts: [claude]
  origin: ECC
---

# Web Perimeter Security Audit (OWASP Top 10:2025 Surface Leads)

Conduct non-destructive, deterministic perimeter security audits against web applications, APIs, and CDN edges. Map observable edge findings to relevant **OWASP Top 10:2025** categories as **perimeter leads**, and verify fixes with reproducible checks before shipping to production.

## Scope & Unverified Application-Layer Areas

External HTTP response headers, CDN cache behavior, crawler policies, and disclosure files only inspect the **publicly observable edge perimeter**. Passing this checklist does **not** establish full OWASP Top 10:2025 compliance. Always report the following application-layer areas as **unverified by perimeter probing** unless backed by separate code review and authenticated testing:

Unverified areas (A01 access control, A07 session lifecycle, A05/A06 injection and business logic, A09 logging and alerting), with what each requires: [references/unverified-areas.md](references/unverified-areas.md).

## Important Safety Contract

- Never send destructive payloads, brute-force traffic, or unisolated cache-poisoning probes against shared production cache keys.
- Before sending any `X-Forwarded-Host` or `X-Forwarded-Scheme` probe against a live target, first prove query-key isolation using fresh, validated hexadecimal cache-busters (`set -euo pipefail`, `CB_A=$(openssl rand -hex 8)` and `CB_B=$(openssl rand -hex 8)`):
  1. Fail closed before sending any request if `CB_A` or `CB_B` is empty, equal, or does not match `^[0-9a-f]{16}$`.
  2. Send a clean request with `?__cb=${CB_A}` (`--connect-timeout 3 --max-time 5`), repeat the identical `?__cb=${CB_A}` request at most twice (max 3 requests total, `--max-time 5` each) to confirm a cache `HIT`, and then send a single clean request with `?__cb=${CB_B}` (`--max-time 5`) and verify it produces a cache `MISS`.
  3. If `HIT` followed by `MISS` is not confirmed within those bounded attempts, abort the live probe and run it only against an isolated staging environment.
- Use a private `mktemp -d` working directory with `trap` cleanup for all captured headers and bodies; never write to predictable shared `/tmp` filenames.
- Verify real HTTP responses rather than relying on framework defaults; reverse proxies and CDNs frequently strip or override upstream headers.
- Treat `403 Forbidden` on directory roots (such as `/.git/`) as insufficient unless direct object paths (`/.git/HEAD`, `/.git/config`) also return `404`/`403`.
- Keep all checks local by default (`curl` / standard system tools). Only invoke external CLIs or remote scorecard APIs when the user explicitly opts in and approves sharing the target hostname.

## When to Activate

- Auditing a live domain or staging environment before launch
- Reviewing Cloudflare, Vercel, AWS CloudFront, Nginx, or Next.js middleware security configurations
- Investigating CDN Web Cache Poisoning (`X-Forwarded-Host`, `X-Forwarded-Scheme`) or CORS origin reflection
- Hardening supply chain artifacts (`package-lock.json`, `/.npmrc`, `/.yarnrc.yml`, source maps) and AI crawler boundaries (`llms.txt`, `robots.txt`, `security.txt`)

## Perimeter Audit Workflow

### 1. Exposed Artifacts, CORS & Cache Isolation Leads (Related to A01 / A02:2025)

1. **Direct Git Object & Config Artifact Exposure (`git-dumper` vector):**
   - Disabling directory indexing on `/.git/` (`403 Forbidden`) does **not** prevent repository reconstruction if direct object paths remain readable.
   - Probe each path using a bounded, file-specific signature (`--connect-timeout 3 --max-time 5`) without printing sensitive contents:
     - `/.git/HEAD`: check if status is `200` and the first line matches `^ref: refs/` or a 40-character hex SHA (`^[0-9a-f]{40}$`).
     - `/.git/config`: check if status is `200` and the body contains `[core]` or a `[remote "` section header.
     - `/docker-compose.yml`: check if status is `200` and the body contains a top-level `services:` block.
     - Environment configuration paths (such as `/<dotenv-artifact>`): check if status is `200` and lines match `^[A-Z][A-Z0-9_]+=` without `<!DOCTYPE` or `<html`, reporting only a boolean detection signal and never echoing secret values.
2. **CORS Arbitrary Origin Reflection:**
   - Send `Origin: https://evil-probe.invalid` with `--connect-timeout 3 --max-time 5`.
   - If the response reflects `Access-Control-Allow-Origin: https://evil-probe.invalid` together with `Access-Control-Allow-Credentials: true`, record it as a **HIGH-priority perimeter lead**. Verify whether the endpoint serves authenticated or non-public user data in a browser context before escalating to **CRITICAL** (public endpoints that return identical unauthenticated content regardless of cookies are a lower-severity misconfiguration).
3. **Unkeyed Header Web Cache Poisoning (Bounded Probe & Local Staging Fixture):**
   - Only after proving query-key isolation (`?__cb=${CB_A}` reaches `HIT` within 3 bounded requests while `?__cb=${CB_B}` returns `MISS`) or on an isolated staging host, run the bounded probe script in [references/cache-poisoning-probe.md](references/cache-poisoning-probe.md) inside a private temporary directory.
   - Flag **MEDIUM (Unkeyed Input Reflection)** if `cache-probe.invalid` appears in `${WORK_DIR}/probe_headers.txt` (`Location`) or `${WORK_DIR}/probe_body.txt` on the first request alone.
   - Escalate to **HIGH (Confirmed Web Cache Poisoning)** only when the subsequent clean follow-up request (`${WORK_DIR}/clean_headers.txt` and `${WORK_DIR}/clean_body.txt`) is served from cache (`CF-Cache-Status: HIT`, `X-Cache: Hit from cloudfront`, or `Age > 0`) **and** replays the injected `cache-probe.invalid` reflection or poisoned `4xx`/`5xx` status.
   - **Self-Contained Local Staging Fixture (Positive Replay vs. Negative Control):**
     To validate your detection logic locally without touching external networks, run the loopback fixture in [references/cache-poisoning-probe.md](references/cache-poisoning-probe.md).

### 2. Software Supply Chain & Integrity Leads (Related to A03 / A08:2025)

1. **Public Lockfile & Registry Config Exposure:**
   - Verify that `/package.json`, `/package-lock.json`, `/pnpm-lock.yaml`, and `/yarn.lock` return `404` or `403` in production so attackers cannot harvest your exact dependency tree (SBOM).
   - Explicitly probe `/.npmrc` and `/.yarnrc.yml` using bounded, non-exfiltrating signatures (`--connect-timeout 3 --max-time 5`): check whether HTTP status is `200` and lines match `^(registry|@[a-z0-9_-]+:registry|//[^:]+:_authToken|npmScopes:|npmRegistries:|npmAuthToken:|nodeLinker:)` without `<!DOCTYPE` or `<html`. Report only the HTTP status code and boolean detection result; never print configuration contents or token values.
2. **Production Source Maps & Subresource Integrity (SRI):**
   - Check whether production JavaScript bundles expose `.js.map` files containing original TypeScript/business logic.
   - Require `integrity="sha384-..."` and `crossorigin="anonymous"` on third-party `<script>` tags loaded from external CDNs.

### 3. Transport & Browser Policy Leads (Related to A04 / A05:2025)

1. **Conditional Strict Transport Security (HSTS) & TLS Posture:**
   - Verify that plain `http://` redirects immediately (`301`/`308`) to `https://` and that HTTPS responses include `Strict-Transport-Security` with an appropriate `max-age` (e.g., `max-age=31536000`).
   - Treat `includeSubDomains` and `preload` as **conditional deployment decisions**, not universal defaults:
     - Only add `includeSubDomains` after confirming that **every** subdomain under the registered domain supports valid HTTPS; otherwise browsers will refuse connections to HTTP-only internal or legacy subdomains.
     - Keep `preload` submission a separate, explicit operational decision after reviewing the [HSTS preload requirements](https://hstspreload.org/), because removal from browser preload lists takes months to propagate.
2. **Content-Security-Policy (CSP) Evaluation:**
   - Verify that `Content-Security-Policy` defines `default-src`, `script-src`, `object-src 'none'`, `base-uri 'self'`, and `frame-ancestors`.
   - Flag `script-src 'unsafe-eval'` **independently** whenever present, because cryptographic nonces (`'nonce-...'`) and hashes (`'sha256-...'`) only neutralize `'unsafe-inline'` and do **not** disable `eval()` or string-to-code execution.
   - Flag `script-src 'unsafe-inline'` unless accompanied by `'strict-dynamic'` or per-response nonces/hashes (and no `unsafe-inline` fallback in modern browsers).

### 4. Crawler Boundary & Session Cookie Leads (Related to A06 / A07:2025)

1. **AI Crawler & Agentic Boundary Governance:**
   - Verify whether `robots.txt` explicitly defines rules for AI crawlers (`GPTBot`, `ClaudeBot`, `PerplexityBot`, `Google-Extended`, `CCBot`) and whether `/llms.txt` declares machine-readable usage guidance (an A2A `/.well-known/agent-card.json`, if present, describes agent capabilities, not crawler policy).
   - Because attackers routinely spoof `User-Agent: ChatGPT-User` or `Googlebot` to bypass naive WAF rules, never trust `User-Agent` strings alone: verify crawlers using **Forward-Confirmed Reverse DNS (FCrDNS)** (`PTR` lookup on the client IP followed by a forward `A`/`AAAA` lookup confirming the IP matches the official domain), official published IP CIDR lists (e.g., OpenAI/Anthropic IP ranges), or cryptographic HTTP message signatures (`RFC 9421` Web Bot Auth).
2. **Session Cookie Hardening (Perimeter Surface):**
   - Every `Set-Cookie` header carrying an authentication or session identifier must include `HttpOnly` and `Secure`.
   - Evaluate `SameSite` and lifetime against the application's architecture:
     - Default to `SameSite=Lax` (or `Strict`) for first-party flows; only permit `SameSite=None; Secure` when intentional cross-site embedding/federation is required and explicit anti-CSRF tokens or Fetch Metadata (`Sec-Fetch-Site`) checks are enforced.
     - Ephemeral browser-session cookies may intentionally omit `Max-Age` and `Expires` so they clear on browser close; persistent cookies must set a bounded `Max-Age` or `Expires` appropriate to the session risk tier.

### 5. Error Surface & Disclosure Policy Leads (Related to A09 / A10:2025)

1. **Fail-Closed Error Handling (No Stack Trace Leaks):**
   - Request a non-existent route (`/api/__probe_404_<random>`) with `--connect-timeout 3 --max-time 5` and verify that the server returns a clean, minimal JSON or HTML error without leaking stack traces (`java.sql.SQLException`, `PrismaClientKnownRequestError`, `Traceback`, `at Object.<anonymous>`, `/var/task/`, `node_modules/`).
2. **Vulnerability Disclosure Policy (`/.well-known/security.txt`):**
   - Verify RFC 9116 compliance (`Contact:` and non-expired `Expires:` fields) at `/.well-known/security.txt`.

## Optional External Verification (Explicit Opt-In Only)

Run all checks locally with `curl` by default. Use a third-party scanner only with explicit user authorization for a public domain; pinned procedure: [references/external-verification.md](references/external-verification.md).

## References

- [references/cache-poisoning-probe.md](references/cache-poisoning-probe.md): read before any cache probe.
- [references/unverified-areas.md](references/unverified-areas.md): read when writing the report.
- [references/external-verification.md](references/external-verification.md): read only after explicit opt-in.
- [references/remediation-nextjs.md](references/remediation-nextjs.md): Next.js headers and path-denial middleware; read when proposing fixes.
