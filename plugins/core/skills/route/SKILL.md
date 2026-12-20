---
name: route
description: Deterministic router that maps a development request to the installed skills, agents and workflows for each sdlc stage slot, and reports missing role plugins. Use when the sdlc pipeline asks for a roster, or for "which reviewer will run", "route this request", "/core:route", or "core:route list".
metadata:
  hosts: [claude]
---

# core:route

`route.py` in this skill folder does all routing. It is deterministic: the same registry and the same request always give the same bytes. The session only decides a stage when no keyword matches (step 3 below). Run every command from the project root with `python3` (Windows: `python` or `py -3`).

Outputs go to `<project>/.act/route/` (`registry.json`, `route.json`), which is outside version control. Never copy them into tracked files.

## Is the router on?

```
python3 "<this skill's base directory>/route.py" enabled
```

Prints `on` or `off`. `ACT_ROUTE=on|off` in the environment wins; otherwise `defaultEnabled` in the core plugin's `data/roster.json` (`../../data/roster.json` from this skill folder) decides. When it prints `off`, do not route: the sdlc workflows run with their built-in defaults. Stop here.

## Route a request

1. Build the registry once per session (later calls reuse it while the installed plugins are unchanged):
   ```
   python3 "<this skill's base directory>/route.py" registry
   ```
   Add `--refresh` after installing, enabling or disabling a plugin in the same session. Adding, removing or editing a loose skill or agent (`<config folder>/skills|agents`, `<project>/.claude/skills|agents`) is picked up without it. Loose elements are listed but never bound to a slot: the sdlc workflows accept only `plugin:name` references.
2. Plan:
   ```
   python3 "<this skill's base directory>/route.py" plan --text "<the user's request>" [--to <stage>] [--stack java]... [--files-from <file listing changed paths>] [--role <role>]
   ```
   - `--to <stage>`: plan every stage from the entry stage (the classified one, or `--stage`) through `<stage>`, in the order of `stages` in `roster.json` (`analyze, design, implement, test, review, report`). The plan then also carries `stages` (the covered stages, in order) and one `roster` for all of them; `stage` stays the entry stage. Without `--to` only the entry stage is planned. A `--to` stage that comes before the entry stage is an input error (exit 2). A whole-pipeline plan must start at the first stage: `--stage analyze --classified-by session --to report`. Keyword classification alone would start at the first stage a keyword names ("add a test button" starts at `test`), and the design and implement slots would then not be routed.
   - `--stack` / `--files-from`: the stacks of the change (for example the output of `git diff --name-only` saved to a file; UTF-8 or UTF-16 such as PowerShell `>` output, quoted non-ASCII paths are fine). They pick the stack lanes such as `review.lang.java/agent`. `--stack` takes a roster stack id (`java`, `frontend_ts`, `frontend_react`, `dart`, `python_django`, ...) or a taxonomy word that maps to one (`Java`, `spring`, `typescript`, `react`, `flutter`, `django`); a value with no roster stack gets a warning on stderr and a lane without a default binding.
   - `--role research|arch|build|qa|review|docs`: keep only elements of that role plugin or tagged with that role. The reviewers and build resolvers of the stack and object plugins (`*-reviewer`, `*-build-resolver`, the security reviewer included) carry the `review` / `build` role for this filter only; that name-based role never makes them candidates of another slot (a stack-neutral build-fix slot stays unbound rather than taking some stack's resolver). A slot whose elements are all outside the role degrades; for the security slot that is a `coverageGap`.
3. Exit code 3 with `{"needsSessionClassification": true}` means no keyword matched. Decide the stage yourself with the size and stage reasoning of the sdlc `orch-pipeline` skill ("Step 0 — Classify size (right-sizing)"), pick one of `analyze, design, implement, test, review, report`, and call again:
   ```
   python3 "<this skill's base directory>/route.py" plan --text "<the request>" --stage <stage> --classified-by session [--to <stage>]
   ```
4. Exit code 0 prints the route.v1 plan (also saved to `.act/route/route.json`). Pass only its `roster` object to the sdlc workflow as `args.roster`, and its `untrusted` list (present only when a plugin from another marketplace reuses the name of a trusted plugin) as `args.untrusted`. Do not pass the registry or the whole plan.
5. Tell the user in one or two lines which slots are `degraded` (no installed candidate, a generic agent runs instead). A slot with `coverageGap: true` is a blocking security slot with no reviewer: say that the security gate is not covered and must not be treated as passed. If `trustWarnings` is not empty, say that the user's trust file was ignored and the default trust applied (a stricter `act-only` setting in it is not in effect). The `review.db` and `review.migration` workflow bindings are conditional: the sdlc deliver step runs them only when the change touches SQL, mapper or migration files.

Exit code 2 is a usage or input error (a broken registry file, an unknown stage, a `--to` before the entry stage); show the message and stop.

## Which role plugins are installed

```
python3 "<this skill's base directory>/route.py" list
```

One line per role plugin (research, arch, build, qa, review, docs) and runguard: `installed`, `disabled` (installed but not enabled, with the `claude plugin enable` command), `partial` (the role plugin is not installed but other plugins carry elements tagged with that role) or `missing`, with the install command for anything not installed. Show the lines as they are. Add `--show-external` to also list the elements of other marketplaces that the current trust settings would admit, per slot nature (read-advisory, read-blocks, write).

## Trust

Only elements of the act marketplace and the official marketplace are candidates by default. Another marketplace (or host-synced plugins, marketplace `synced`) is admitted only through the user's own trust file `<config folder>/act/route-trust.json` (`CLAUDE_CONFIG_DIR`, otherwise `~/.claude`):

```json
{"mode": "allowlist", "allow": ["<marketplace>"], "allowWrite": []}
```

- `mode`: `act-only` (act only), `allowlist` (default: act, official and `allow`), `installed` (also every enabled external element, but only for non-blocking read slots; blocking slots still need `allow`, write slots need `allowWrite`).
- `--trust <mode>` and `--allow <marketplace>` change this for one run only. Never add them unless the user asked for it in this conversation.
- Trust keys in project files (`.act/`, `.claude/`) are never read. A trust file that is not valid JSON, has an unknown key or an unknown mode is ignored as a whole: the defaults apply, the plan carries `trustWarnings: ["trust-file-invalid"]` and a warning goes to stderr. A UTF-8 BOM or UTF-16 (as Windows editors save it) is accepted.
- Limit: anyone who can write the user's config folder can also change `settings.json`, so the trust file protects against untrusted projects and marketplaces, not against a compromised user account.

External element names stay in `.act/route/`. Do not copy them into reports or commits.
