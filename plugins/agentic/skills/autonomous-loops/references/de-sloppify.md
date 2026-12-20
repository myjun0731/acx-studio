# 4. The De-Sloppify Pattern — details

Moved from SKILL.md. The problem, why not negative instructions, the separate cleanup pass, and its use in a loop.

### The Problem

When you ask an LLM to implement with TDD, it takes "write tests" too literally:
- Tests that verify TypeScript's type system works (testing `typeof x === 'string'`)
- Overly defensive runtime checks for things the type system already guarantees
- Tests for framework behavior rather than business logic
- Excessive error handling that obscures the actual code

### Why Not Negative Instructions?

Adding "don't test type systems" or "don't add unnecessary checks" to the Implementer prompt has downstream effects:
- The model becomes hesitant about ALL testing
- It skips legitimate edge case tests
- Quality degrades unpredictably

### The Solution: Separate Pass

Instead of constraining the Implementer, let it be thorough. Then add a focused cleanup agent:

```bash
# Writing steps need permission flags (see Section 1), or every edit is denied.
WRITE=(--permission-mode acceptEdits --allowedTools "Bash(npm *),Bash(npx *)")

# Step 1: Implement (let it be thorough)
claude -p "Implement the feature with full TDD. Be thorough with tests." "${WRITE[@]}"

# Step 2: De-sloppify (separate context, focused cleanup)
claude -p "Review all changes in the working tree. Remove:
- Tests that verify language/framework behavior rather than business logic
- Redundant type checks that the type system already enforces
- Over-defensive error handling for impossible states
- Console.log statements
- Commented-out code

Keep all business logic tests. Run the test suite after cleanup to ensure nothing breaks." "${WRITE[@]}"
```

### In a Loop Context

```bash
WRITE=(--permission-mode acceptEdits --allowedTools "Bash(npm *),Bash(npx *)")

for feature in "${features[@]}"; do
  # Implement
  claude -p "Implement $feature with TDD." "${WRITE[@]}"

  # De-sloppify
  claude -p "Cleanup pass: review the uncommitted changes in the working tree (git status, git diff), remove test/code slop, run tests." "${WRITE[@]}"

  # Verify
  claude -p "Run build + lint + tests. Fix any failures." "${WRITE[@]}"

  # Commit
  claude -p "Commit with message: feat: add $feature" --allowedTools "Bash(git add *),Bash(git commit *)"
done
```
