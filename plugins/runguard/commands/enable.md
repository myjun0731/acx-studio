---
description: Turn on runguard run recording for this repository (creates the .act/ ownership marker)
---
Enable runguard recording in the current project. runguard hooks only record when the project's act directory holds the runguard ownership marker; the hooks never create it themselves. Follow these steps in order and stop at the first problem.

1. **Check Python.** Run `python3 --version` with the shell tool (Windows: `python --version`, or `py -3 --version` when that fails). The hooks try the same three commands in that order. If all fail or the version is below 3.8, tell the user that the runguard hooks need Python 3.8 or later on PATH, and stop.
2. **Find the directory.** Use the same rule as the hooks. Print the project root and the act directory name with the shell tool, using the Python command from step 1, for example `python3 -c "import os,re;d=os.environ.get('RUNGUARD_DIR') or '.act';print(os.environ.get('CLAUDE_PROJECT_DIR') or os.getcwd());print(d if re.fullmatch(r'[A-Za-z0-9._-]{1,32}(/[A-Za-z0-9._-]{1,32}){0,2}',d) and not {'.','..'}&set(d.split('/')) else 'INVALID '+d)"`. The first line is the project root: when `CLAUDE_PROJECT_DIR` is not set, the root is the directory the session started in, not a subdirectory you moved to. If the second line starts with `INVALID`, the hooks ignore that `RUNGUARD_DIR` and use `.act`: tell the user the value must be a relative name of letters, digits, `.`, `_` and `-` with at most 3 parts separated by `/`, and stop without creating anything. Otherwise the act directory is that name under the root; use it in the steps below.
3. **Check what is there. Never overwrite or delete anything.**
   - If the act directory does not exist, create it.
   - If `runguard.json` already exists inside it: read it. If it contains `"owner": "runguard"`, tell the user that runguard is already enabled and skip to step 5. Otherwise tell the user the directory belongs to something else and suggest setting `RUNGUARD_DIR` to another name, then stop.
   - If the directory exists with other files but no `runguard.json`, do not touch those files. Ask the user whether runguard may add its marker to this directory or whether they prefer another `RUNGUARD_DIR`, and continue only after they agree.
4. **Write the marker.** Create `runguard.json` in the act directory with exactly this content (put the current UTC time in ISO 8601 form in `createdAt`):

   ```json
   {"owner": "runguard", "schemaVersion": 1, "createdAt": "2026-01-01T00:00:00Z"}
   ```

5. **Ask about .gitignore.** Run records stay local and should not be committed. Ask the user whether to add the act directory (for example `.act/`) to the repository's `.gitignore`. Only edit `.gitignore` if they say yes; append one line and keep the rest of the file unchanged.
6. **Report.** Tell the user in one or two lines, in the user's language: where the marker is (when it is not `.act`, that the next sessions show a `[runguard] act directory: ...` line that the freeze, unfreeze and rollback commands rely on), that recording starts with the next tool call (the session line appears at the next session start), that `RUNGUARD=off` turns all runguard hooks off and `RUNGUARD_GATE=off` turns off only the shell safety gate (both take effect after restarting the session), and that deleting `runguard.json` turns recording off again.
