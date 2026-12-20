---
description: Analyze coverage, identify gaps, and generate missing tests in this session, repeating until 80%. For a parallel sweep that adds one new test file per source file (covering its gap units) and never edits existing tests, run the `/qa:test-coverage-boost` workflow instead.
---

# Test Coverage

Analyze test coverage, identify gaps, and generate missing tests to reach 80%+ coverage.

## Step 1: Detect Test Framework

| Indicator | Coverage Command |
|-----------|-----------------|
| `jest.config.*` or `package.json` jest | `npx jest --coverage --coverageReporters=json-summary` |
| `vitest.config.*` | `npx vitest run --coverage` |
| `pytest.ini` / `pyproject.toml` pytest | `pytest --cov=<package-or-src> --cov-report=json` (the import package, or `src` for a src layout; a name that is never imported collects no data) |
| Python `unittest` (`tests/test_*.py`, no pytest config) | `python -m coverage run --source=<package> -m unittest discover -s tests; python -m coverage json` (`;`, not `&&`: a failing test exits 1 and would skip the report) |
| `Cargo.toml` | `cargo llvm-cov --json` |
| `pom.xml` with JaCoCo | `mvn test jacoco:report` |
| `build.gradle(.kts)` with the `jacoco` plugin | `./gradlew test jacocoTestReport` (HTML under `build/reports/jacoco/test/html/`; XML needs `reports { xml.required = true }`) |
| `go.mod` | `go test "-coverprofile=coverage.out" ./...` (keep the quotes: Windows PowerShell 5.1 splits an unquoted `-name=a.b` argument at the dot) |

If the coverage tool is not installed (`pytest-cov`, `coverage`, `@vitest/coverage-v8`, `cargo-llvm-cov`, JaCoCo plugin), say so and ask before installing it — installing is a project or system change. For Python without `coverage`, the standard library gives line coverage with no install:
`python -m trace --count --summary --missing --coverdir=<tmp> --module unittest discover -s tests`
(`--module`, not `-m`: in `trace`, `-m` means `--missing`). Read only the project's own modules from the summary; it also lists the standard library. It reports lines, not branches.

## Step 2: Analyze Coverage Report

1. Run the coverage command
2. Parse the output (JSON summary or terminal output)
3. List files **below 80% coverage**, sorted worst-first
4. For each under-covered file, identify:
   - Untested functions or methods
   - Missing branch coverage (if/else, switch, error paths)
   - Dead code that inflates the denominator

## Step 3: Generate Missing Tests

For each under-covered file, generate tests following this priority:

1. **Happy path** — Core functionality with valid inputs
2. **Error handling** — Invalid inputs, missing data, network failures
3. **Edge cases** — Empty arrays, null/undefined, boundary values (0, -1, MAX_INT)
4. **Branch coverage** — Each if/else, switch case, ternary

### Test Generation Rules

- Place tests adjacent to source: `foo.ts` → `foo.test.ts` (or project convention)
- Use existing test patterns from the project (import style, assertion library, mocking approach)
- Mock external dependencies (database, APIs, file system)
- Each test should be independent — no shared mutable state between tests
- Name tests descriptively: `test_create_user_with_duplicate_email_returns_409`

## Step 4: Verify

1. Run the full test suite — all tests must pass
2. Re-run coverage — verify improvement
3. If still below 80%, repeat Step 3 for remaining gaps

## Step 5: Report

Show before/after comparison:

```
Coverage Report
──────────────────────────────
File                   Before  After
src/services/auth.ts   45%     88%
src/utils/validation.ts 32%    82%
──────────────────────────────
Overall:               67%     84%  PASS:
```

## Focus Areas

- Functions with complex branching (high cyclomatic complexity)
- Error handlers and catch blocks
- Utility functions used across the codebase
- API endpoint handlers (request → response flow)
- Edge cases: null, undefined, empty string, empty array, zero, negative numbers
