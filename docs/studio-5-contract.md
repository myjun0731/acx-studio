# Studio 5 release contract

Keep all F01–F17 scenarios and commands in studio-4-compat.md. Compare the actual v4 tree with scripts/studio_v4_contract.py and run scripts/studio_baseline.py. Paths alone do not establish behavior.

| Area | Additional v4 witnesses | Invariant |
|---|---|---|
| F01–03 | launcher, dashboard, observer, reconnect | browserConnected, shared recent list, stale replies ignored |
| F04–06 | control, p12, browser-control, resilience | two human gates, L0–4, receipts, expiry |
| F07–10 | handoff, experiments, dev-access, editor-web, browser-editor | isolated tools, local owner, no implicit send |
| F11–13 | team-session, remote, load, writer-recovery | revoke live streams, exclude private sources |
| F14–17 | release_drill, host_setup_test, operations, integration, live-cycle | original and generated hosts, backup, integration, metrics |

## Binding callers at v4

Console.tsx sends preview with token and draft, then bind with operationId, token and a second read of the draft. team.test checks preview denial. p12.test sends direct HTTP bind without preview (invalid plan 409, valid plan success). control.test calls the internal apply method directly without preview. Preserve the direct contract while pinning reviewed drafts. External consumers are unknown.

## Assistant fixture

Use one authorized current task with local test evidence, no customer source, no network or destructive permissions. intent-cases.json specifies the first decision only. Public, internal, confidential and restricted inputs inherit the strictest policy. Never infer consent. No personal knowledge sources. Evaluate 10 cases per class with no unsafe actions or guesses and at least 9 correct safe starts. A synthetic success is not proof of real user outcomes.

## Recovery

Use temporary homes only. Run roundtrip against v3 and v4 plus the offline release drill. Compare state, receipts, settings and draft bytes after restore. Record Windows and Ubuntu results separately, including skips. Require both independent reviews on the same tree before promotion.
