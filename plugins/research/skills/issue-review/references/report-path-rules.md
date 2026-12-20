# Review Artifact Path Rules

Identify the canonical owner and repository from the fetched issue URL. Validate both as single GitHub path components using `^[A-Za-z0-9][A-Za-z0-9_.-]*$`, reject `.` and `..`, and require the issue number to be a positive decimal integer. Do not use an issue title or arbitrary user text as a filename. Resolve the destination beneath the review directory, refusing symlinked parent directories and any existing file rather than overwriting an earlier review. A rerun needs a new timestamped filename or an explicitly authorized replacement.

Write the review artifact to `.claude/reviews/<OWNER>/<REPO>/issue-<NUMBER>-review.md`. These repository namespaces keep `owner-a/repo#17` separate from `owner-b/repo#17`. If an installed host uses a different review directory, preserve the same identity and containment rules there.
