# Studio 7 candidate gates

Keep the full [F01–F17 contract](studio-6-contract.md) and its 5.x additions. The 6.0.0 reference is 2db72edd6f206dd62cc20a8f9e1410bd49d3d732. Use throwaway profiles and synthetic projects. Never run a migration against an operator's working copy as a test.

| Area | Evidence | Recovery |
|---|---|---|
| F01–03 | launcher, dashboard, browser, roundtrip | revert launcher and restore local preferences |
| F04–08 | runner tests, control, handoff, cross, agent-policy | stop new work, reconcile unknown receipts before reopening with 6 |
| F09–12 | editor, devtools, team, resilience, load | revoke sessions, preserve drafts and locks |
| F13–17 | host_setup, release drill, integration, plugin manifests | isolated prior install and cache, retain user edits |
| 6 additions | assistant-browser, adaptive, memory-sync, study, delegation and paired ledger | retain encrypted export, keep newer jobs isolated and disabled |

Use 100 timed reads after warmup. Compare the same host without concurrent builds. A p95 increase above 10% needs investigation. Keep absolute values, never discard outliers selectively. Record pending physical PC, login, 24h and human tests separately. Explore with at least five consenting existing users. Lock sample size before confirmatory trials using pilot variability and withdrawal estimates. No claim of improvement from synthetic samples.
Windows Node 24.18.0, 100 synthetic tasks, 5 warmups + 100 reads of /v1/runs, baseline median 141.78 ms and p95 170.05 ms. Compare only on the same machine.
