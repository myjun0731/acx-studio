---
description: Lift the runguard freeze (removes .act/freeze.json after the user confirms the shell command)
allowed-tools: Read, Bash(rm .act/freeze.json)
---
Lift the runguard freeze in this project. The freeze file can only be removed with a shell command that the user confirms: while freeze is active the edit hook denies edits inside the runguard directory, and the shell gate asks before the delete. Never try another way to remove or change the file (no Write or Edit of it, no other shell command, no script). Follow these steps in order and stop at the first problem.

1. **Find the directory.** The project root is the directory the session started in (the hooks use `CLAUDE_PROJECT_DIR`), not a subdirectory you may have moved to. The act directory is `.act` under the root. If this session's context holds the hook line `[runguard] act directory: <name>/ (RUNGUARD_DIR); ...`, the hooks use `<name>` instead (they print that line at session start whenever `RUNGUARD_DIR` names another directory), and so must you; a name the user tells you also counts. A context line `[runguard] RUNGUARD_DIR is not a valid relative name ...` means the hooks use `.act`. Use that directory below.
2. **Check that a freeze is active.** Read `freeze.json` in the act directory. If it is missing, tell the user that no freeze is active, and stop. Otherwise note its `paths`.
3. **Remove the file.** Run exactly `rm .act/freeze.json` with the shell tool (with another act directory name, `rm <name>/freeze.json`). runguard asks the user to confirm this command. If the user declines or the command is blocked, tell the user that the freeze stays active and stop; do not retry in another form.
4. **Confirm.** Read `freeze.json` again; it must be gone.
5. **Report.** Tell the user in one line, in the user's language, which paths were frozen and that edits are no longer restricted by freeze.
