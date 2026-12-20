---
description: Freeze edits to the given directories (writes .act/freeze.json; edits elsewhere in the project are denied)
argument-hint: "<dir> [dir ...] (1 to 8 project-relative paths)"
allowed-tools: Read, Write
---
Turn on runguard freeze for this project. While freeze is active, the runguard edit hook denies Edit, Write, MultiEdit and NotebookEdit outside the frozen paths, and the shell gate asks before shell writes or deletes outside them. Edits inside the runguard directory are always denied while freeze is active, so freeze cannot be changed by an edit. Use only the Read and Write tools. Follow these steps in order and stop at the first problem.

The requested paths are the arguments the user typed after the command name.

1. **Find the directory.** The project root is the directory the session started in (the hooks use `CLAUDE_PROJECT_DIR`), not a subdirectory you may have moved to. The act directory is `.act` under the root. If this session's context holds the hook line `[runguard] act directory: <name>/ (RUNGUARD_DIR); ...`, the hooks use `<name>` instead (they print that line at session start whenever `RUNGUARD_DIR` names another directory), and so must you; a name the user tells you also counts. A context line `[runguard] RUNGUARD_DIR is not a valid relative name ...` means the hooks use `.act`. Use that directory below.
2. **Check that runguard is enabled.** Read `runguard.json` in the act directory. If it is missing or does not contain `"owner": "runguard"`, tell the user to run `/runguard:enable` first, and stop.
3. **Check that no freeze is active.** Read `freeze.json` in the act directory. If it exists, show the user its `paths` and tell them that a freeze is already active: it must be lifted with `/runguard:unfreeze` before a new one can be written (the edit hook denies writing it while it is active). Stop.
4. **Check the paths.** Take the requested paths. Each one must be relative to the project root. Replace `\` with `/` and drop a trailing `/`. Reject the request (and say which value is wrong) if there are no paths or more than 8, if a path is longer than 256 characters, starts with `/`, starts with a drive letter such as `C:`, is `.` alone, or climbs out of the root with `..`. One invalid path turns the whole freeze off, so do not write a file with any of them.
5. **Write the file.** Write `freeze.json` in the act directory with exactly this shape, the checked paths in `paths` and the current UTC time in ISO 8601 form in `at`:

   ```json
   {"v": 1, "paths": ["src/x"], "at": "2026-01-01T00:00:00Z"}
   ```

6. **Read it back.** Read `freeze.json` again and confirm that it is valid JSON with `"v": 1` and the same `paths`. If not, tell the user what differs.
7. **Report.** Tell the user in one or two lines, in the user's language: which paths are frozen, that edits outside them are denied and shell writes or deletes outside them ask first (in non-interactive runs they pass unless `gate.escalateAskModes` is set in a trusted config), that `RUNGUARD_FREEZE=off` turns freeze off after restarting the session, and that `/runguard:unfreeze` lifts it.
