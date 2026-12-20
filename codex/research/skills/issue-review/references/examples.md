# Examples

## Examples

**Verify a bug report in the current repository**

```
/research:issue-review 482
```

Fetches issue 482, pins the canonical target SHA, verifies checkout identity/revision/cleanliness or uses exact blobs, and scopes behavior and prior-fix findings to that revision. Writes the report and draft reply without posting anything.

**Review an issue in another repository and apply labels**

```
/research:issue-review owner/repo#91 --label
```

Same review, then shows the suggested labels and applies them after the user confirms.

**Draft and post a reply asking for missing information**

```
/research:issue-review https://github.com/owner/repo/issues/17 --comment
```

When the decision is NEEDS-INFO, the draft reply lists exactly which template items are missing. The reply is shown first and posted only because `--comment` was passed.
