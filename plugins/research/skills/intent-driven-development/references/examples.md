# Examples

## Examples

**Quick Capture — "Add CSV export to the dashboard"**

```
Goal: Authenticated users can download dashboard data as a CSV file.
In scope: Export of currently filtered rows; filename includes date.
Out of scope: Scheduled exports, email delivery, Excel format.
Assumptions: Max row count is under 10k; no PII in exported fields.

AC-001: Export generates file with correct headers
- Scenario: authenticated user, at least one data row visible
- Action: click "Export CSV"
- Expected: browser downloads file with columns [id, name, created_at]
- Must not: expose internal fields or rows belonging to other users
- Verification: automated integration test + manual schema spot-check
- Priority: Required
```

**Full Acceptance Brief trigger — "Migrate user auth to OAuth"**

Auth change + external dependency + existing session data → Full Brief with Risk Review table,
blocking decisions on session invalidation strategy, and explicit rollback AC.

**Existing spec review — user pastes a PRD**

Skill reviews it for missing scope boundaries, unverifiable requirements ("the system shall be fast"),
and silent assumptions, then returns corrected or supplemental criteria without restarting discovery.

### Existing-Issue Handoff Example

When continuing an existing issue, reconcile its original
description with later comments and verified evidence before
preparing a handoff. Do not assume the issue body is current.

**Synthetic issue:**

- Phase A: Blocked, awaiting database approval.
- Phase B: Not started, awaiting the API contract.

A later comment reports that Phase A passed its approval check,
with a review record and a successful test result. The agent
checks that both pieces of evidence apply to Phase A.
Phase B still requires API contract approval.

Verified progress must be supported by checked evidence,
not merely by a completion claim.

**Reconciled issue state (draft; not published without authorization):**

- Phase A: Completed, supported by the verified approval
  review record and successful test result.
- Phase B: Pending, awaiting API contract approval.
- Next action: Review and approve the API contract.
- Prerequisite: Obtain the contract and its designated reviewer.
- Acceptance check: Confirm approval is recorded in a
  traceable review record.

This is a proposed issue update, not an authorized edit.
Publish it only with authorization, then read back the
published description to verify its contents.

**Unverified claim variant:**

If the later comment only says "Phase A is done" without
verifiable evidence, keep Phase A's completion uncertain.
Record the missing evidence rather than treating the claim
as an accepted result. Do not silently erase the original
blocker or assert that Phase A remains blocked without
checking its current status.

**Captured versus accepted variant:**

For a task involving three fictional data categories,
preserve all requested categories in the handoff:

| Category | Verified state | Missing prerequisite/evidence | Next action | Acceptance check |
| --- | --- | --- | --- | --- |
| A | Records captured but not accepted | Acceptance review and validation results missing | Validate records against agreed criteria | Required checks pass and acceptance is recorded |
| B | Source not established; unknown total | Authoritative source and coverage evidence missing | Identify an authoritative source and establish coverage | Source and record scope are verified |
| C | Limited subset returned zero records | Subset coverage and broader scope are unknown | Determine subset coverage and whether broader data exists | Coverage is verified; global absence is not inferred from the subset |

Do not equate successful data capture with accepted work.
Keep unsupported counts and unverified completion claims
explicitly unknown.

For each incomplete category, identify its next action,
missing prerequisite or evidence, and acceptance check.
