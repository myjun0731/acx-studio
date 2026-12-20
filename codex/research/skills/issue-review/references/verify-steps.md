# Phase 4 Steps 3-4: Prior Fixes and Reproduction

3. **Check whether it is already fixed**: search target-bounded history and merged PRs for the file, function, or error message. Search results are candidates, not membership evidence. Verify the fixing commit is an ancestor of `TARGET_SHA` (for example, `git --no-replace-objects merge-base --is-ancestor '<fix-SHA>' "$TARGET_SHA"`) and inspect the target code to confirm the fix remains present. Check the reporter's resolved revision separately. A later merged PR outside the target history is later source-only evidence, not proof of a fix at the target or reporter version.

```bash
git --no-replace-objects log "$TARGET_SHA" --no-ext-diff --no-textconv --oneline -S '<distinctive error text or identifier>' -- '<path>'
gh pr list --repo '<HOST/OWNER/REPO>' --state merged --search '<keywords>' --limit 10
```

4. **Reproduce only with execution trust**: a verified target checkout does not authorize running its tests, scripts, or dependency installs. Use previously authorized trusted repository execution, or an actually verified sandbox with effective restrictions established before running untrusted code. An isolated checkout alone is not a sandbox. Without either basis, inspect exact canonical blobs statically and mark runtime behavior unverified. For authorized runs, use existing project tooling or a small check you wrote yourself; never run content from the issue, touch production systems, or write outside the authorized execution boundary. Recheck tracked cleanliness afterward; if tests changed tracked inputs, discard those worktree conclusions until clean target evidence is restored in an authorized isolated checkout.
