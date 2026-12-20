---
description: Find relevant facts in long-term memory and summarize them
argument-hint: "[topic (omit for the whole index)]"
---
Look up long-term memory in this session's memory directory (the path given in the system instructions). If none is given, use the fallback folder `<config folder>/projects/<project key>/memory/`, where `<config folder>` is `$CLAUDE_CONFIG_DIR` when it is set, otherwise `~/.claude`, and `<project key>` is the absolute path of the current working folder with every character other than an ASCII letter or digit (`A`–`Z`, `a`–`z`, `0`–`9`) replaced by `-`, non-ASCII letters such as Korean included (for example `C:\work\app` becomes `C--work-app`, and `C:\작업\app` becomes `C-----app`). This is the same rule `/remember` uses, so a fact saved there is found here.

- First read the `MEMORY.md` index, then read the files of the entries related to $ARGUMENTS.
- If there is no argument, summarize the whole index grouped by category.
- Check that the files, functions, and flags a memory points to still exist, and say so if a memory is out of date.
- Answer in the user's language.
