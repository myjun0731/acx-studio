---
name: canary-watch
description: Monitors and verifies deployed URLs after releases by checking HTTP endpoints, SSE streams, static assets, console errors, and performance regressions after deploys, merges, or dependency upgrades. Smoke, canary, and post-deploy verification.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Canary Watch — Post-Deploy Monitoring

## When to Use

- After deploying to production or staging
- After merging a risky PR
- When you want to verify a fix actually fixed it
- Continuous monitoring during a launch window
- After dependency upgrades

## How It Works

Monitors a deployed URL for regressions. This skill ships no script or hook: Claude runs each check pass itself (browser tools, `curl`). A quick check is one pass; a sustained watch repeats the pass on an interval until stopped or until the watch window expires, driven by Claude Code's `/loop` (see below).

### What It Watches

```
1. HTTP Status — is the page returning 200?
2. Console Errors — new errors that weren't there before?
3. Network Failures — failed API calls, 5xx responses?
4. Performance — LCP/CLS/INP regression vs baseline?
5. Content — did key elements disappear? (h1, nav, footer, CTA)
6. API Health — are critical endpoints responding within SLA?
7. Static Assets — are JS, CSS, image, and font requests returning 2xx/3xx with expected content types?
8. SSE Streams — do event-stream endpoints connect and receive an initial event or heartbeat?
```

### Watch Modes

**Quick check** (default): single pass, report results
```
/canary-watch https://myapp.com
```

**Sustained watch**: check every N minutes for M hours. One turn cannot wait between passes, so schedule the passes with `/loop`. Every pass re-runs the same prompt and nothing records when the loop started, so give an absolute end date and time (ISO 8601 local time, `YYYY-MM-DDTHH:MM`) rather than a duration or a bare clock time, so a window that crosses midnight is not read as already over: the first pass that finds the end time passed reports the window as expired and cancels the loop. A fixed-interval loop nobody cancels keeps firing until Claude Code's recurring-task expiry, so you can also just ask Claude to cancel it
```
/loop 5m /canary-watch https://myapp.com --until 2026-11-30T14:00
```

**Diff mode**: compare staging vs production
```
/canary-watch --compare https://staging.myapp.com https://myapp.com
```

### Alert Thresholds

```yaml
critical:  # immediate alert
  - HTTP status != 200
  - Console error count > 5 (new errors only)
  - LCP > 4s
  - API endpoint returns 5xx
  - Static asset returns 4xx/5xx
  - SSE endpoint cannot connect or drops before first heartbeat

warning:   # flag in report
  - LCP increased > 500ms from baseline
  - CLS > 0.1
  - New console warnings
  - Response time > 2x baseline
  - Static asset content type changed unexpectedly
  - SSE heartbeat latency > 2x baseline

info:      # log only
  - Minor performance variance
  - New network requests (third-party scripts added?)
```

### Notifications

When a critical threshold is crossed, Claude does this from Bash (nothing runs without a Claude session):
- Desktop notification (`osascript` on macOS, `notify-send` on Linux)
- Optional: post to a Slack/Discord webhook the user has configured
- Append a line to `~/.claude/canary-watch.log`

## Output

```markdown
## Canary Report — myapp.com — 2026-03-23 03:15 PST

### Status: HEALTHY ✓

| Check | Result | Baseline | Delta |
|-------|--------|----------|-------|
| HTTP | 200 ✓ | 200 | — |
| Console errors | 0 ✓ | 0 | — |
| LCP | 1.8s ✓ | 1.6s | +200ms |
| CLS | 0.01 ✓ | 0.01 | — |
| API /health | 145ms ✓ | 120ms | +25ms |
| Static assets | 42/42 ✓ | 42/42 | — |
| SSE /events | connected ✓ | connected | +80ms heartbeat |

### No regressions detected. Deploy is clean.
```

## Integration

Pair with:
- `/browser-qa` for pre-deploy verification
- Hooks: add a PostToolUse hook with `"matcher": "Bash"` and `"if": "Bash(git push *)"` on the handler, so your check script runs only after `git push` (the matcher alone matches tool names, not commands)
- CI: run in GitHub Actions after deploy step
