# rules-payload

Claude Code plugins cannot ship rules, so only the rule sources live here.
`core:setup` copies this folder to `<config folder>/rules/lang-toolkit/` when lang-toolkit is installed at user scope
from the same marketplace (or a marketplace listed in core `payloadMarketplaces`). This README is not copied.

Files (all four carry the frontmatter `paths: **/*.java`, so they apply only when working on Java files):

- `java/coding-style.md`: formatting, immutability, naming, modern Java features, Optional, error handling, streams
- `java/patterns.md`: repository, service layer, constructor injection, DTO mapping, builder, sealed types, API response envelope
- `java/security.md`: secrets, SQL injection, input validation, authentication and authorization, dependency security, error messages
- `java/testing.md`: test framework, organization, unit and parameterized tests, integration tests, naming, coverage

After `core:setup --apply` they are at `<config folder>/rules/lang-toolkit/java/{coding-style,patterns,security,testing}.md`.

`java/security.md` extends the language-agnostic `common/security.md`, which ships with the security plugin
(`security/rules-payload/common/security.md`, copied to `<config folder>/rules/security/`). Install security too
to get both.

These files came from dev-toolkit. If an earlier `core:setup` left `<config folder>/rules/dev-toolkit/java/`,
the same rules now load twice; delete that old folder after running `core:setup` again.
Source and changes: [../ATTRIBUTION.md](../ATTRIBUTION.md).
