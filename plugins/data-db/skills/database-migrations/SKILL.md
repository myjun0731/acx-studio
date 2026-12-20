---
name: database-migrations
description: "Safe, reversible database migration patterns: expand-contract zero-downtime changes, concurrent indexes, batched backfills, and workflows for PostgreSQL, Prisma, Drizzle, Kysely, Django, and golang-migrate. Use when writing a schema or data migration, planning a rollback, or a zero-downtime deploy."
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Database Migration Patterns

Safe, reversible database schema changes for production systems.

## When to Activate

- Creating or altering database tables
- Adding/removing columns or indexes
- Running data migrations (backfill, transform)
- Planning zero-downtime schema changes
- Setting up migration tooling for a new project

## Core Principles

1. **Every change is a migration** — never alter production databases manually
2. **Migrations are forward-only in production** — rollbacks use new forward migrations
3. **Schema and data migrations are separate** — never mix DDL and DML in one migration
4. **Test migrations against production-sized data** — a migration that works on 100 rows may lock on 10M
5. **Migrations are immutable once deployed** — never edit a migration that has run in production

## Migration Safety Checklist

Before applying any migration:

- [ ] Migration has both UP and DOWN (or is explicitly marked irreversible)
- [ ] Lock modes and expected hold times reviewed; use concurrent operations where supported
- [ ] On populated tables, new columns are nullable or have defaults compatible with their constraints
- [ ] Indexes created concurrently (not inline with CREATE TABLE for existing tables)
- [ ] Data backfill is a separate migration from schema change
- [ ] Tested against a copy of production data
- [ ] Rollback plan documented

## PostgreSQL Patterns

### Adding a Column Safely

```sql
-- Nullable column: no table rewrite, but takes ACCESS EXCLUSIVE lock
ALTER TABLE users ADD COLUMN avatar_url TEXT;

-- PostgreSQL 11+: a non-volatile default avoids a table rewrite
-- Still takes ACCESS EXCLUSIVE lock and may wait for other transactions
ALTER TABLE users ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT true;

-- BAD on a populated table: existing rows would have NULL in the new column
ALTER TABLE users ADD COLUMN role TEXT NOT NULL;
-- Fails with not_null_violation (SQLSTATE 23502); does not backfill existing rows
```

Avoiding a table rewrite does not mean avoiding locks. These `ADD COLUMN`
operations take an `ACCESS EXCLUSIVE` lock, held until the transaction ends.
Keep the transaction short and use an appropriate `lock_timeout` to bound lock
acquisition waits. A volatile default such as `clock_timestamp()` requires a
table rewrite; the PostgreSQL 11+ fast path applies to non-volatile defaults.
Adding a `NOT NULL` column without a default can succeed on an empty table.

Locks accumulate: every lock a statement takes is held until its transaction
ends. Put one lock-taking DDL statement in each migration/transaction, never
follow it with an index build or a large `UPDATE` in the same transaction, and
retry the migration when `lock_timeout` fires instead of raising the timeout.

Run the self-checking [reproduction SQL](examples/postgres-add-column.sql) on
PostgreSQL 11+:

```bash
psql -X -v ON_ERROR_STOP=1 -f examples/postgres-add-column.sql
```

It uses a temporary table, rolls back the ALTERs, and drops the fixture, checking
lock acquisition, rewrites, and the expected constraint violation.

Reference: [PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html).

### Adding an Index Without Downtime

```sql
-- BAD: Blocks writes on large tables
CREATE INDEX idx_users_email ON users (email);

-- GOOD: Non-blocking, allows concurrent writes
CREATE INDEX CONCURRENTLY idx_users_email ON users (email);

-- Note: CONCURRENTLY cannot run inside a transaction block
-- Most migration tools need special handling for this
```

- A file with several statements sent as one query runs as one implicit
  transaction, so `CREATE INDEX CONCURRENTLY` must be the only statement in its
  migration file (golang-migrate, Prisma, plain `psql -c`). Flyway detects
  `CREATE`/`DROP INDEX CONCURRENTLY` on PostgreSQL and runs it outside a
  transaction, but fails if the same script also has transactional statements
  (unless `mixed=true`), so keep it alone in its script; set
  `postgresql.transactional.lock=false` if the build hangs on Flyway's advisory lock.
- A concurrent build waits for existing transactions that touch the table, so a
  long-running transaction stalls it.
- A failed concurrent build leaves an `INVALID` index behind. Check
  `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;`, then
  `DROP INDEX CONCURRENTLY` it and rebuild (or `REINDEX INDEX CONCURRENTLY`).
  Do not "retry" with `IF NOT EXISTS`: it only checks the name and silently
  keeps the invalid index.
- Drop indexes with `DROP INDEX CONCURRENTLY` too; a plain `DROP INDEX` takes
  `ACCESS EXCLUSIVE` on the table.

### Renaming a Column (Zero-Downtime)

Use expand-contract: add the new column, dual-write atomically, drain old-only writers, backfill in batches and verify parity, cut reads over, then drop the old column in a separate migration. Step-by-step SQL, the stale-value caveat, and the self-checking example: [references/postgresql-rename-and-constraints.md](references/postgresql-rename-and-constraints.md).

### Adding Constraints and NOT NULL on Large Tables

Add `FOREIGN KEY`/`CHECK` constraints `NOT VALID`, then `VALIDATE CONSTRAINT` separately; for `SET NOT NULL`, validate a `CHECK (col IS NOT NULL)` first so PostgreSQL can skip the scan. Lock details and SQL: [references/postgresql-rename-and-constraints.md](references/postgresql-rename-and-constraints.md).

### Removing a Column Safely

```sql
-- Step 1: Remove all application references to the column
-- Step 2: Deploy application without the column reference
-- Step 3: Drop column in next migration
ALTER TABLE orders DROP COLUMN legacy_status;

-- For Django: use SeparateDatabaseAndState to remove from model
-- without generating DROP COLUMN (then drop in next migration)
```

### Large Data Migrations

```sql
-- BAD: one transaction row-locks every row until commit, plus bloat,
-- a WAL spike and replica lag
UPDATE users SET normalized_email = LOWER(email);

-- GOOD: bounded primary-key ranges, each committed separately.
-- Run from a script or job (not a transaction-wrapping migration runner);
-- advance :lo/:hi until past max(id).
BEGIN;
SET LOCAL lock_timeout = '2s';
UPDATE users SET normalized_email = LOWER(email)
WHERE id > :lo AND id <= :hi
  AND normalized_email IS DISTINCT FROM LOWER(email);
COMMIT;
```

Do not use "`WHERE new_col IS NULL` ... `LIMIT`" as the progress marker: rows
whose source is NULL stay NULL and are re-selected forever, and each batch
re-scans the table. A `DO` block with `COMMIT` inside also fails when the runner
wraps the migration in a transaction. Throttle batches by replica lag and let
autovacuum keep up. For an in-place value transform (`SET status = lower(status)`),
first deploy app code that writes only the new format, otherwise old instances
re-introduce old values after the backfill; enforce it with a `CHECK ... NOT
VALID` + `VALIDATE`, and mark the migration irreversible (or snapshot the old
values) because the original data is lost.

## Tool-Specific Workflows

Read the file for the migration tool in use:

- [references/prisma.md](references/prisma.md) — Prisma (TypeScript/Node.js): workflow, schema example, custom SQL migration.
- [references/drizzle.md](references/drizzle.md) — Drizzle (TypeScript/Node.js): workflow, schema example.
- [references/kysely.md](references/kysely.md) — Kysely (TypeScript/Node.js): kysely-ctl workflow, migration file, programmatic migrator.
- [references/django.md](references/django.md) — Django (Python): workflow, data migration, SeparateDatabaseAndState.
- [references/golang-migrate.md](references/golang-migrate.md) — golang-migrate (Go): workflow, migration files.

## Zero-Downtime Migration Strategy

For critical production changes, follow the expand-contract pattern:

```
Phase 1: EXPAND
  - Add new column/table (nullable or with default)
  - Deploy: app reads OLD, writes BOTH atomically
  - Drain old-only writers and in-flight transactions
  - Backfill in committed batches, then verify parity

Phase 2: MIGRATE
  - Deploy: app reads from NEW, writes to BOTH
  - Monitor parity and retain dual writes throughout the rollback window

Phase 3: CONTRACT
  - End rollback window; stop backfill and migrate constraints/dependencies
  - Drain non-app old-column readers and their in-flight transactions
  - Deploy: app only uses NEW; drain remaining old-column users
  - Drop old column/table in separate migration
```

### Timeline Example

```
Day 1: Migration adds new_status column (nullable)
Day 1: Deploy app v2 — reads status, writes both columns atomically
Day 2: Drain old-only writers; backfill in batches; require zero mismatches
Day 3: Deploy app v3 — reads new_status, still writes both columns
Day 7: End rollback window; stop backfill; migrate constraints/dependencies
Day 7: Drain non-app old-column readers and their in-flight transactions
Day 7: Deploy app v4 — only uses new_status; drain remaining old-column users
Later: Separate migration drops status after all contract gates pass
```

## Anti-Patterns

| Anti-Pattern | Why It Fails | Better Approach |
|-------------|-------------|-----------------|
| Manual SQL in production | No audit trail, unrepeatable | Always use migration files |
| Editing deployed migrations | Causes drift between environments | Create new migration instead |
| Adding NOT NULL column without default to populated table | Fails because existing rows would contain NULL | Add nullable, backfill, then `CHECK (col IS NOT NULL) NOT VALID` + `VALIDATE`, then set NOT NULL |
| Inline index on large table | Blocks writes during build | CREATE INDEX CONCURRENTLY |
| Schema + data in one migration | Hard to rollback, long transactions | Separate migrations |
| Dropping column before removing code | Application errors on missing column | Remove code first, drop column next deploy |

## References

- [references/postgresql-rename-and-constraints.md](references/postgresql-rename-and-constraints.md) — zero-downtime column rename and large-table constraints. Read when renaming a column or adding a constraint or NOT NULL to a populated table.
- Tool-specific files (Prisma, Drizzle, Kysely, Django, golang-migrate) are listed under Tool-Specific Workflows above. Read the one for the tool in use.
