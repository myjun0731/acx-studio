---
name: postgres-patterns
description: PostgreSQL database patterns for query optimization, schema design, indexing, and security. Based on Supabase best practices. Use when designing PostgreSQL schemas, indexes, or RLS policies, or when a query is too slow.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# PostgreSQL Patterns

Quick reference for PostgreSQL best practices. For detailed guidance, use the `database-reviewer` agent.

## When to Activate

- Writing SQL queries or migrations
- Designing database schemas
- Troubleshooting slow queries
- Implementing Row Level Security
- Setting up connection pooling

## Quick Reference

### Index Cheat Sheet

| Query Pattern | Index Type | Example |
|--------------|------------|---------|
| `WHERE col = value` | B-tree (default) | `CREATE INDEX idx ON t (col)` |
| `WHERE col > value` | B-tree | `CREATE INDEX idx ON t (col)` |
| `WHERE a = x AND b > y` | Composite | `CREATE INDEX idx ON t (a, b)` |
| `WHERE jsonb @> '{}'` | GIN | `CREATE INDEX idx ON t USING gin (col)` |
| `WHERE tsv @@ query` | GIN | `CREATE INDEX idx ON t USING gin (col)` |
| Time-series ranges | BRIN | `CREATE INDEX idx ON t USING brin (col)` |
| `WHERE lower(col) = value` | Expression | `CREATE INDEX idx ON t (lower(col))` (a plain index on `col` is not used) |
| `ORDER BY a DESC, id DESC LIMIT n` | B-tree matching the sort | `CREATE INDEX idx ON t (a DESC, id DESC)` (reads the first n rows, no sort) |
| FK column `child.parent_id` | B-tree | `CREATE INDEX idx ON child (parent_id)` (PostgreSQL does not create it for you) |

### Data Type Quick Reference

| Use Case | Correct Type | Avoid |
|----------|-------------|-------|
| IDs | `bigint GENERATED ALWAYS AS IDENTITY` | `int`, random UUID, app-generated ids |
| Strings | `text` | `varchar(255)` |
| Timestamps | `timestamptz` | `timestamp` |
| Money | `numeric(p,2)`, sized for the largest total (`numeric(10,2)` caps at 99,999,999.99) | `float` |
| Flags | `boolean` | `varchar`, `int` |

### Constraints

Declare the rules in the schema, not only in the application. Nullable columns also cause query bugs (see `NOT IN` below).

```sql
CREATE TABLE orders (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES customers (id),
  status      text   NOT NULL CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
  amount      numeric(12,2) NOT NULL CHECK (amount >= 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_customer_id_idx ON orders (customer_id);  -- FKs are not auto-indexed
CREATE UNIQUE INDEX customers_email_lower_uq ON customers (lower(email));
```

### Common Patterns

**Composite Index Order:**
```sql
-- Equality columns first, then range columns
CREATE INDEX idx ON orders (status, created_at);
-- Works for: WHERE status = 'pending' AND created_at > '2024-01-01'
```

**Covering Index:**
```sql
CREATE INDEX idx ON users (email) INCLUDE (name, created_at);
-- Enables an index-only scan for SELECT email, name, created_at
-- (heap is still visited for pages not marked all-visible; keep VACUUM current)
```

**Partial Index:**
```sql
CREATE INDEX idx ON users (email) WHERE deleted_at IS NULL;
-- Smaller index, only includes active users
```

**RLS Policy (Optimized):**
```sql
CREATE POLICY policy ON orders
  USING ((SELECT auth.uid()) = user_id);  -- Wrap in SELECT!
```

**UPSERT:**
```sql
INSERT INTO settings (user_id, key, value)
VALUES (123, 'theme', 'dark')
ON CONFLICT (user_id, key)
DO UPDATE SET value = EXCLUDED.value;
```

**Cursor Pagination:**
```sql
SELECT id, name, price FROM products WHERE id > $last_id ORDER BY id LIMIT 20;
-- One index descent per page, vs OFFSET which reads and discards every skipped row

-- Non-unique sort key: add a unique tie-breaker and compare as a row,
-- backed by an index on (created_at DESC, id DESC)
SELECT id, customer_id, amount, created_at FROM orders
WHERE (created_at, id) < ($last_created_at, $last_id)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

**Batch instead of N+1:**
```sql
-- One query for many parents, instead of one query per parent in an app loop
-- $customer_ids: one array parameter bound by the driver
SELECT id, customer_id, status, amount FROM orders
WHERE customer_id = ANY($customer_ids::bigint[]);
```

Select the columns you need rather than `SELECT *`: it over-fetches and blocks index-only scans.

**Queue Processing:**
```sql
UPDATE jobs SET status = 'processing'
WHERE id = (
  SELECT id FROM jobs WHERE status = 'pending'
  ORDER BY created_at LIMIT 1
  FOR UPDATE SKIP LOCKED
) RETURNING *;
```

### Anti-Pattern Detection

```sql
-- Find unindexed foreign keys (single-column FKs; the FK column must be the
-- leading column of some index). Only finds DECLARED FKs: also look for
-- *_id columns that have no REFERENCES constraint at all.
SELECT c.conrelid::regclass AS table_name, a.attname AS fk_column
FROM pg_constraint c
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
WHERE c.contype = 'f'
  AND NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1]
  );

-- NOT IN with a nullable subquery returns NO rows if any value is NULL.
-- Bad:  WHERE c.id NOT IN (SELECT customer_id FROM orders)
-- Good:
SELECT c.id FROM customers c
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);

-- Find slow queries
SELECT query, mean_exec_time, calls
FROM pg_stat_statements
WHERE mean_exec_time > 100
ORDER BY mean_exec_time DESC;

-- Check table bloat
SELECT relname, n_dead_tup, last_vacuum
FROM pg_stat_user_tables
WHERE n_dead_tup > 1000
ORDER BY n_dead_tup DESC;
```

### Configuration Template

```sql
-- Connection limits (adjust for RAM)
ALTER SYSTEM SET max_connections = 100;  -- requires a server restart, not a reload
ALTER SYSTEM SET work_mem = '8MB';

-- Timeouts
ALTER SYSTEM SET idle_in_transaction_session_timeout = '30s';
-- statement_timeout: set per role/database, not cluster-wide (it would also
-- kill pg_dump, migrations, index builds and maintenance jobs)
ALTER ROLE app_user SET statement_timeout = '30s';

-- Monitoring: pg_stat_statements must also be preloaded (restart required)
ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements';  -- keep any existing entries
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;  -- after the restart

-- Security defaults: PG15+ already denies CREATE on public to PUBLIC.
-- Only for databases upgraded from PG14 or earlier:
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

SELECT pg_reload_conf();  -- applies work_mem and the timeout; restart for the rest
```

### Review Checklist

When reviewing a schema or query, check in order:

1. Types: identity `bigint` keys, `text`, `timestamptz`, `numeric` for money
2. Constraints: `NOT NULL`, `CHECK`, `UNIQUE`, and declared `REFERENCES` for every FK
3. Indexes: every FK column, every filtered/sorted column, expression indexes for `lower(col)` etc.
4. Queries: no `NOT IN` on nullable subqueries, no N+1 loops, no large `OFFSET`, no `SELECT *`
5. Verify with `EXPLAIN (ANALYZE, BUFFERS)` on realistic data

Report each finding as: location, problem, severity (HIGH correctness or data loss / MEDIUM performance / LOW style), and the fix.

## Related

- Agent: `database-reviewer` - Full database review workflow
- (if the data-db plugin is installed) Skill: `data-db:clickhouse-io` - ClickHouse analytics patterns
- Skill: `backend-patterns` - API and backend patterns

---

*Based on Supabase Agent Skills (credit: Supabase team) (MIT License)*
