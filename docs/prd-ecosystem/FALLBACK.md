# Fallback policy (Phase 3)

This page lists what act does when something outside its control fails, what it deliberately does not do, and what
the user has to do next. act observes and records; it does not repair the session.

Hooks do not switch models or retry requests. Model choice stays with the caller and the agent frontmatter, as
described in the [model policy](LAYERING.md#model-policy). Only the shell safety gate fails closed; the recorder and
the breaker fail open, as decided in D8 ([Decisions D1 to D10](DECISIONS.md#decisions-d1-to-d10)).

StopFailure is recorded as the `StopFailure` event (summary `stopfail <error>`) and the `stopFailure.counts` state field.
Only the `error` code, a counter and the character lengths of `error_details` and `last_assistant_message` are kept;
their text is never stored. Spike S3-01 was favorable, so the runguard recorder registers the hook.
`RUNGUARD_STOPFAIL=off` turns this record off and leaves the rest of runguard on.

## Failure table

| failure | detection signal | what act does | what act does not do | user action |
|---|---|---|---|---|
| API error ends the turn | StopFailure hook with `error` set to `rate_limit`, `overloaded`, `server_error` or `unknown` (a value outside the known set is counted as `unknown`) | records one `StopFailure` event and adds 1 to `stopFailure.counts.<error>` in `state.json` | does not retry the request, switch the model, block the stop, or change the `circuitBreaker` and `counters.wouldBlock` values | wait and send the prompt again; change the model yourself with `/model` if one model keeps failing |
| account or billing limit | StopFailure hook with `error` set to `billing_error`, `account_on_hold` or `authentication_failed` | records the event and the counter the same way as an API error | does not sign in, store credentials, or retry with another account | fix the account or billing state outside the session, then sign in again with `/login` and resend the prompt |
| MCP server unavailable | the runtime reports the server as failed in `/mcp` or the MCP tool call returns an error; act has no signal of its own | nothing extra: runguard hooks use only the Python standard library and the local file system, so recording and the gate keep working | does not restart or reconnect the server, and does not replace the MCP tool with another tool | reconnect or re-authorize the server from `/mcp`, or fix its configuration and restart the session |
| network timeout | the tool call fails (a `PostToolUseFailure` record for a matched tool) or the turn ends with a StopFailure `server_error` or `unknown` | records the failed tool call or the StopFailure event; the breaker sees the error signature like any other error | does not retry the command or the request, and does not lengthen any timeout | check the connection, then run the command or send the prompt again |
| hook script failure | a runtime hook error message, or the gate line `[runguard] G0 gate internal error` | recorder and breaker commands end in `\|\| true`, so a failure loses that record and the tool call goes on (fail open); the gate uses `onFailure: "block"` and denies the shell call on an internal error (fail closed) | does not turn the gate off by itself and does not let a recorder failure block a tool call | for a gate failure, set `RUNGUARD_GATE=off` in settings `env` and restart, or run `claude plugin disable runguard` from a separate terminal; `RUNGUARD=off` turns every runguard hook off |
| workflow agent stall or usage-limit wait | a Workflow unit that stays `launched` and is later closed as `abandoned`, or a StopFailure `rate_limit` during a pipeline run | records the unit state and the StopFailure counter; the sdlc pipeline keeps its progress in the `stage` field of `.sdlc/<slug>/state.json` | does not restart the workflow, poll for the usage limit to reset, or move `stage` forward | after the limit resets, run `/sdlc:pipeline` again with the same request; it reads `stage` from `.sdlc/<slug>/state.json` and resumes from the step after that stage instead of starting over |
