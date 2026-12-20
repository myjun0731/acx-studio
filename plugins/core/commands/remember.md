---
description: Save a learned fact, decision, or preference to long-term memory
argument-hint: "<what to remember>"
---
Save the following to **long-term memory**: $ARGUMENTS

Rules:
- Location: this session's memory directory (the path given in the system instructions). If none is given, use the fallback folder `<config folder>/projects/<project key>/memory/`, where `<config folder>` is `$CLAUDE_CONFIG_DIR` when it is set, otherwise `~/.claude`, and `<project key>` is the absolute path of the current working folder with every character other than an ASCII letter or digit (`A`–`Z`, `a`–`z`, `0`–`9`) replaced by `-`, non-ASCII letters such as Korean included (for example `C:\work\app` becomes `C--work-app`, and `C:\작업\app` becomes `C-----app`). **One file = one fact**.
- Frontmatter: `name` (kebab-case), `description` (one line), `metadata.type` (user | feedback | project | reference).
- For the feedback/project types, add a `**Why:**` line and a `**How to apply:**` line after the fact. Link related memories with `[[name]]`.
- Add one line to the `MEMORY.md` index: `- [Title](file.md) — short description`.
- If a similar memory already exists, edit that file instead of creating a new one. Delete memories that are wrong.
- Do not save anything already discoverable from the code, git, or CLAUDE.md.

After saving, tell the user in one line which file it went into, in the user's language.
