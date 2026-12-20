# Report and Output Templates

Use this report shape:

```markdown
# Issue Review: #<NUMBER> — <TITLE>

**Reviewed**: <date>
**Author**: <reporter>
**Type**: <bug | feature-request | ...>
**Decision**: <VALID | NEEDS-INFO | DUPLICATE | ALREADY-FIXED | NOT-A-BUG | OUT-OF-SCOPE>
**Severity**: <CRITICAL | HIGH | MEDIUM | LOW | n/a>
**Confidence**: <confirmed | likely | unverified | refuted>

## Summary
<two sentences: what the reporter claims and what the evidence shows>

## Evidence
<canonical repository, selected ref and immutable target SHA, selection time, checkout root/HEAD/cleanliness or exact-blob mode, reporter-version evidence separately, file paths with line numbers, fixing-commit membership, test runs, and what each proves>

## Completeness
| Item | Present |
|---|---|
| Reproduction steps | yes / no |
| Expected behavior | yes / no |
| Actual behavior | yes / no |
| Version | yes / no |
| Environment | yes / no |

## Related
<duplicate or near-duplicate issues, linked PRs, fixing commits>

## Suspicious Content
<minimal redacted excerpts of embedded instructions or unsafe requests, or "None">

## Suggested Labels
<labels that exist in the repository>

## Draft Reply
<a reply the maintainer can post as-is or edit>
```

Report to the user:

```
Issue #<NUMBER>: <TITLE>
Decision: <decision>   Severity: <severity>   Confidence: <confidence>

Type: <type>
Missing: <checklist items or "nothing">
Related: <#N duplicate | #N fixed by PR #M | none>

Artifacts:
  Review: .claude/reviews/<OWNER>/<REPO>/issue-<NUMBER>-review.md
  GitHub: <issue URL> (draft only, nothing posted)

Next steps:
  - <contextual suggestions based on the decision>
```
