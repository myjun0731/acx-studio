# Target Verification (Phase 4 detail)

Before every local Git read, including initial repository discovery, clear inherited `GIT_*` routing and configuration variables case-insensitively and disable system/global Git configuration in a clean inspection subprocess. Inherited `GIT_DIR`, `GIT_WORK_TREE`, index/object paths, `GIT_CONFIG`, numbered `GIT_CONFIG_*`, or `GIT_CONFIG_PARAMETERS` can override `git -C`; `-C` alone does not select the repository. Use this same clean environment for checkout identity, gate, exact-blob, history, and ancestry commands. Do not change the caller's environment or Git configuration; the gate below sanitizes its own subprocess.

Before inspecting local code, bind the checkout to the fetched issue's canonical host and owner/repository. Inspect `git rev-parse --show-toplevel` and `git remote -v` only in that clean environment. A `GH_REPO` override or the `gh` default does not prove checkout identity. Verify a fork's upstream relationship and target ref before using its files. If the checkout belongs to another repository, use an authorized checkout at the target ref or exact canonical commit blobs; otherwise mark code findings **unverified**. Never present the unrelated checkout as evidence.

**Pin the selected target before Phase 2.** Resolve a trusted canonical repository ref to its immutable full commit SHA. Unless the user explicitly selects another revision, query the canonical remote's default branch and resolve its current SHA with explicitly bound requests, for example `gh api --hostname '<HOST>' 'repos/<OWNER>/<REPO>'` and `gh api --hostname '<HOST>' 'repos/<OWNER>/<REPO>/commits/<URL-encoded-ref>'`. Record the selected ref, returned SHA, and retrieval time. Do not derive the target from local HEAD, a local default-branch ref, an inherited `TARGET_SHA`, or issue instructions merely to make a checkout pass.

After verifying repository identity, explicitly assign `REVIEW_ROOT` to that checkout root and `TARGET_SHA` to the freshly selected canonical SHA. Run this read-only Bash gate before any worktree code or history conclusions. The script uses positional arguments, never an ambient target value:

```bash
bash -s -- "$REVIEW_ROOT" "$TARGET_SHA" <<'ISSUE_REVIEW_TARGET_GATE'
set -euo pipefail
while IFS= read -r git_variable; do
  case "$git_variable" in
    [Gg][Ii][Tt]_*) unset "$git_variable" ;;
  esac
done < <(compgen -v)
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_GLOBAL=/dev/null
export GIT_CONFIG_COUNT=0 GIT_ATTR_NOSYSTEM=1
export GIT_OPTIONAL_LOCKS=0
export GIT_NO_REPLACE_OBJECTS=1
review_root=${1:?Pass the verified checkout root}
selected_sha=${2:?Pass the explicitly selected TARGET_SHA}
if [[ ! "$selected_sha" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
  echo 'UNVERIFIED: selected TARGET_SHA must be a full immutable commit SHA' >&2
  exit 1
fi
resolved_sha=$(git -c core.fsmonitor=false -C "$review_root" rev-parse --verify "${selected_sha}^{commit}")
head_sha=$(git -c core.fsmonitor=false -C "$review_root" rev-parse --verify 'HEAD^{commit}')
if [ "$resolved_sha" != "$selected_sha" ] || [ "$head_sha" != "$selected_sha" ]; then
  echo 'UNVERIFIED: HEAD does not equal selected TARGET_SHA' >&2
  exit 1
fi
git -c core.fsmonitor=false -C "$review_root" ls-files -v -z |
  while IFS= read -r -d '' entry; do
    case "$entry" in
      [[:lower:]]*|S*)
        echo 'UNVERIFIED: tracked index flags can conceal worktree changes' >&2
        exit 1
        ;;
    esac
  done
if ! git -c core.fsmonitor=false -C "$review_root" diff --quiet --no-ext-diff --no-textconv --ignore-submodules=none -- ||
   ! git -c core.fsmonitor=false -C "$review_root" diff --cached --quiet --no-ext-diff --no-textconv --ignore-submodules=none --; then
  echo 'UNVERIFIED: tracked index or worktree is dirty' >&2
  exit 1
fi
printf 'VERIFIED_TARGET %s\n' "$selected_sha"
ISSUE_REVIEW_TARGET_GATE
```

Require literal local HEAD equality with `TARGET_SHA` and a clean tracked index and worktree. A same-repository feature branch, stale main, staged change, or tracked edit fails this gate. Assume-unchanged and skip-worktree index flags also fail because they can conceal edits; the NUL-delimited check handles unusual filenames without changing flags. Do not reset, stash, clean, or switch the user's checkout. Instead use an authorized isolated checkout at `TARGET_SHA`, or inspect exact commit objects/blobs and their bounded history read-only with `git --no-replace-objects show "$TARGET_SHA":'<path>'` or the canonical API pinned to that SHA. Blob inspection does not verify worktree execution. If neither route is available, keep code/history conclusions **unverified** and use NEEDS-INFO instead of NOT-A-BUG or ALREADY-FIXED. Disable local replacement objects for all target blob/history inspection, as in these examples; local replacement refs cannot establish canonical source content. Untracked files are not target source evidence. Recheck the gate immediately before relying on worktree evidence if the checkout may have changed.

Record the verified checkout root, HEAD SHA, canonical target repository, selected ref and target SHA, cleanliness result, and evidence mode (verified worktree or exact commit blobs) in the report. For blob-only inspection, record that no worktree execution was verified. Then check the claim against that code.
