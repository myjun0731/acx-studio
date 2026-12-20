---
name: laravel-plugin-discovery
description: Discover and evaluate Laravel packages via LaraPlugins.io MCP. Use when the user wants to find plugins, check package health, or assess Laravel/PHP compatibility.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Laravel Plugin Discovery

Find, evaluate, and choose healthy Laravel packages using the LaraPlugins.io MCP server.

> **Requires the LaraPlugins MCP server.** This plugin does not bundle it. Configure it first (see [MCP Requirement](#mcp-requirement)); if no `mcp__laraplugins__*` tools (such as `search-plugin-tool` / `get-plugin-details-tool`) are available in the session, tell the user the MCP is missing and fall back to Packagist/GitHub research instead of inventing health scores.

## When to Use

- User wants to find Laravel packages for a specific feature (e.g. "auth", "permissions", "admin panel")
- User asks "what package should I use for..." or "is there a Laravel package for..."
- User wants to check if a package is actively maintained
- User needs to verify Laravel version compatibility
- User wants to assess package health before adding to a project

## MCP Requirement

LaraPlugins MCP server must be configured. Add it with `claude mcp add --transport http laraplugins https://laraplugins.io/mcp/plugins`, or add to your `~/.claude.json` mcpServers:

```json
"laraplugins": {
  "type": "http",
  "url": "https://laraplugins.io/mcp/plugins"
}
```

No API key required — the server is free for the Laravel community.

## MCP Tools

The LaraPlugins MCP exposes these tools (in Claude Code they appear as `mcp__laraplugins__<tool-name>`). The two used most are `search-plugin-tool` and `get-plugin-details-tool`; the server also provides:

- `search-plugin-semantic-tool` — natural-language search (`query`, optional `limit` 1-25); best for use-case queries such as "a package for PDF invoices with custom templates"
- `get-plugin-lists-tool` — curated package lists (optional `list` slug)
- `get-curated-tool-recommendations` — curated non-package tool recommendations by category (optional `category`)

### search-plugin-tool

Search packages by keyword, health score, vendor, and version compatibility.

**Parameters:**
- `text_search` (string, optional): Keyword to search (e.g. "permission", "admin", "api")
- `health_score` (string, optional): Filter by health band — `healthy`, `medium`, `unhealthy`, or `unrated` (lowercase)
- `laravel_compatibility` (string, optional): Filter by Laravel version — `"5"`, `"6"`, `"7"`, `"8"`, `"9"`, `"10"`, `"11"`, `"12"`, `"13"`
- `php_version` (string, optional): Filter by PHP version — `"5.0"` … `"7.4"`, `"8.0"`, `"8.1"`, `"8.2"`, `"8.3"`, `"8.4"`, `"8.5"`
- `vendor_filter` (string, optional): Filter by vendor name (e.g. "spatie", "laravel")
- `is_secure` (boolean, optional): Only packages with the LaraPlugins Secure badge
- `return_archived` (boolean, optional, default false): Include archived packages
- `page` (integer, optional): Page number for pagination

### get-plugin-details-tool

Fetch detailed metrics, readme content, security advisories, and version history for a specific package.

**Parameters:**
- `package` (string): Full Composer package name (e.g. "spatie/laravel-permission")
- `include_versions` (boolean, optional, default false): Include version history in response
- `include_readme` (boolean, optional, default false): Include the full README markdown
- `include_security_advisories` (boolean, optional, default false): Include security advisories (CVEs, active advisories)

---

## How It Works

### Finding Packages

When the user wants to discover packages for a feature:

1. Use `search-plugin-tool` (or `search-plugin-semantic-tool` for a natural-language description) with relevant keywords
2. Apply filters for health score, Laravel version, or PHP version
3. Review the results with package names, descriptions, and health indicators

### Evaluating Packages

When the user wants to assess a specific package:

1. Use `get-plugin-details-tool` with the package name (add `include_security_advisories: true` before recommending it)
2. Review health score, last updated date, Laravel version support
3. Check vendor reputation and risk indicators

### Checking Compatibility

When the user needs Laravel or PHP version compatibility:

1. Search with the `laravel_compatibility` and/or `php_version` filter set to their version
2. Or get details on a specific package to see its supported versions

---

## Examples

### Example: Find Authentication Packages

```
search-plugin-tool({
  text_search: "authentication",
  health_score: "healthy"
})
```

Returns packages matching "authentication" with healthy status:
- spatie/laravel-permission
- laravel/breeze
- laravel/passport
- etc.

### Example: Find Laravel 12 Compatible Packages

```
search-plugin-tool({
  text_search: "admin panel",
  laravel_compatibility: "12"
})
```

Returns packages compatible with Laravel 12.

### Example: Get Package Details

```
get-plugin-details-tool({
  package: "spatie/laravel-permission",
  include_versions: true
})
```

Returns:
- Health score and last activity
- Laravel/PHP version support
- Vendor reputation (risk score)
- Version history
- Brief description

### Example: Find Packages by Vendor

```
search-plugin-tool({
  vendor_filter: "spatie",
  health_score: "healthy"
})
```

Returns all healthy packages from vendor "spatie".

---

## Filtering Best Practices

### By Health Score

| Health Band | Meaning |
|-------------|---------|
| `healthy` | Active maintenance, recent updates |
| `medium` | Occasional updates, may need attention |
| `unhealthy` | Abandoned or infrequently maintained |
| `unrated` | Not yet assessed |

**Recommendation**: Prefer `healthy` packages for production applications.

### By Laravel Version

| Version | Notes |
|---------|-------|
| `13` | Current release |
| `12` | Security fixes only (until Feb 2027) |
| `11` | End of life (Mar 2026) |
| `10` | End of life |
| `5`-`9` | Deprecated |

**Recommendation**: Match the target project's Laravel version.

### Combining Filters

```typescript
// Find healthy, Laravel 12 compatible packages for permissions
search-plugin-tool({
  text_search: "permission",
  health_score: "healthy",
  laravel_compatibility: "12"
})
```

---

## Response Interpretation

### Search Results

Each result includes:
- Package name (e.g. `spatie/laravel-permission`)
- Brief description
- Health status indicator
- Laravel version support badges

### Package Details

The detailed response includes:
- **Health Score**: Numeric or band indicator
- **Last Activity**: When the package was last updated
- **Laravel Support**: Version compatibility matrix
- **PHP Support**: PHP version compatibility
- **Risk Score**: Vendor trust indicators
- **Version History**: Recent release timeline

---

## Common Use Cases

| Scenario | Recommended Approach |
|----------|---------------------|
| "What package for auth?" | Search "auth" with healthy filter |
| "Is spatie/package still maintained?" | Get details, check health score |
| "Need Laravel 12 packages" | Search with laravel_compatibility: "12" |
| "Find admin panel packages" | Search "admin panel", review results |
| "Check vendor reputation" | Search by vendor, check details |

---

## Best Practices

1. **Always filter by health** — Use `health_score: "healthy"` for production projects
2. **Match Laravel version** — Always check `laravel_compatibility` matches the target project
3. **Check vendor reputation** — Prefer packages from known vendors (spatie, laravel, etc.)
4. **Review before recommending** — Use `get-plugin-details-tool` for a comprehensive assessment
5. **No API key needed** — The MCP is free, no authentication required

---

## Related Skills

- `laravel-patterns` — Laravel architecture and patterns
- `laravel-tdd` — Test-driven development for Laravel
- `laravel-security` — Laravel security best practices
- (if the research plugin is installed) `research:documentation-lookup` — General library documentation lookup (Context7)
