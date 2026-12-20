---
name: benchmark
description: Measure performance baselines and detect regressions across Core Web Vitals, API latency percentiles, and build/test times, with before/after comparison. Use when checking page speed, responding to 'it feels slow' reports, verifying launch performance targets, or comparing stack alternatives.
license: MIT
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Benchmark — Performance Baseline & Regression Detection

## When to Use

- Before and after a PR to measure performance impact
- Setting up performance baselines for a project
- When users report "it feels slow"
- Before a launch — ensure you meet performance targets
- Comparing your stack against alternatives

## How It Works

### Mode 1: Page Performance

Measures real browser metrics via browser MCP:

```
1. Navigate to each target URL
2. Measure Core Web Vitals:
   - LCP (Largest Contentful Paint) — target < 2.5s
   - CLS (Cumulative Layout Shift) — target < 0.1
   - INP (Interaction to Next Paint) — target < 200ms; requires scripted interactions (click/type) after load — otherwise report TBT as the lab proxy and say INP was not measured
   - FCP (First Contentful Paint) — target < 1.8s
   - TTFB (Time to First Byte) — target < 800ms
3. Measure resource sizes:
   - Total page weight (target < 1MB)
   - JS bundle size (target < 200KB gzipped)
   - CSS size
   - Image weight
   - Third-party script weight
4. Count network requests
5. Check for render-blocking resources
```

### Mode 2: API Performance

Benchmarks API endpoints. This mode sends real traffic, so it is **safe by default**:

- **Methods:** only `GET` and `HEAD` by default. Benchmark `POST`/`PUT`/`PATCH`/`DELETE` (or any endpoint with side effects such as writes, emails, or charges) only when the user explicitly opts in for that endpoint, and then only against a disposable or test environment.
- **Target:** before sending anything, show the user the exact host list. Treat every host that is not `localhost`, `127.0.0.1`, `[::1]`, `*.localhost`, `*.test`, or clearly labelled `dev`/`staging`/`qa`/`preview`/`sandbox` as production-looking: do not run against it unless the user confirms that host in chat.
- **Bounds:** at most 100 requests per endpoint, at most 10 concurrent, a 10 s per-request timeout, and stop the run at the first burst of 5xx or 429 responses. Raise these only when the user asks.

```
0. Confirm the target hosts and methods with the user (rules above)
1. Hit each endpoint up to 100 times (<= 10 concurrent, 10 s timeout)
2. Measure: p50, p95, p99 latency
3. Track: response size, status codes
4. Compare against SLA targets
```

Use a load tool if one is installed — for example `hey -n 100 -c 10 -t 10 -m GET <url>` or `oha -n 100 -c 10 -t 10s -m GET <url>`; otherwise a short sequential loop with `curl -s -o /dev/null -w '%{http_code} %{size_download} %{time_total}\n' --max-time 10 <url>`. With `hey`/`oha`, run one endpoint at a time and check the status-code summary; stop before the next endpoint if it shows 5xx or 429. In the curl loop, break on the first 5xx/429. Do not install a load tool without asking.

### Mode 3: Build Performance

Measures development feedback loop:

```
1. Cold build time
2. Hot reload time (HMR)
3. Test suite duration
4. TypeScript check time
5. Lint time
6. Docker build time
```

### Mode 4: Before/After Comparison

Run before and after a change to measure impact:

```
/benchmark baseline    # saves current metrics
# ... make changes ...
/benchmark compare     # compares against baseline
```

Output:
```
| Metric | Before | After | Delta | Verdict |
|--------|--------|-------|-------|---------|
| LCP | 1.2s | 1.4s | +200ms | WARNING: WARN |
| Bundle | 180KB | 175KB | -5KB | ✓ BETTER |
| Build | 12s | 14s | +2s | WARNING: WARN |
```

## Output

Stores baselines in `.ecc/benchmarks/` as JSON. Git-tracked so the team shares baselines.

## Integration

- CI: run `/benchmark compare` on every PR
- Pair with `/canary-watch` for post-deploy monitoring
- Pair with `/browser-qa` for full pre-ship checklist
