# PostgreSQL: Column Rename and Large-Table Constraints

### Renaming a Column (Zero-Downtime)

For a pure rename (both columns represent the same value), use expand-contract.
Keep `username` authoritative until the read cutover:

```sql
-- Step 1: Expand (migration 001)
ALTER TABLE users ADD COLUMN display_name TEXT;

-- Step 2: Deploy app v2: read username, write BOTH columns atomically.
-- Cover every INSERT/UPDATE path, including jobs, imports, and admin tools.
-- Drain old-only writers and their in-flight transactions before backfilling.

-- Step 3: Backfill in bounded primary-key ranges (separate data migration).
-- Example range; advance bounds to cover every existing id.
BEGIN;
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2s';
UPDATE users SET display_name = username
WHERE id > 0 AND id <= 10000
  AND display_name IS DISTINCT FROM username;
COMMIT;

-- Step 4: Validate AFTER all ranges complete, while dual writes continue.
-- Require zero mismatches before switching reads.
SELECT count(*) AS mismatched_rows FROM users
WHERE display_name IS DISTINCT FROM username;

-- Step 5: Deploy app v3: read display_name, still write BOTH columns.
-- Keep dual writes throughout the rollback window.

-- Step 6: After the rollback window, stop backfill/reconciliation workers.
-- Transfer required constraints/indexes/dependencies to the new column.
-- Make old-column constraints compatible with new-only INSERTs/UPDATEs.
-- Drain non-app readers of username and their in-flight transactions first.
-- Then deploy app v4 using ONLY display_name; drain remaining old-column users.

-- Step 7: Contract in a separate migration after checking dependencies.
ALTER TABLE users DROP COLUMN username;
```

Commit each range independently; checkpoint only after commit and retry failed
batch transactions. Choose bounds for the actual key space (including zero or
negative IDs if present). `IS DISTINCT FROM` repairs stale non-NULL values and
handles NULL pairs without repeatedly updating them. Do not fetch `username`
into application memory and later write that stale snapshot: copy the target
row's current value in the same `UPDATE`. At Read Committed, concurrent updates
serialize on the row and PostgreSQL rechecks the predicate after waiting.

Deploying dual writes does not repair earlier drift by itself. Finish draining
old-only writers before backfill, and validate parity before read cutover. Once
new-only writes start, the old column may be stale: do not restart this backfill
or roll back to old readers without a reconciliation plan. The timeline below
represents deployment gates, not guaranteed elapsed time or lock-free DDL.

The [self-checking SQL example](../examples/postgres-column-rename.sql) reproduces
the stale-value failure and verifies reconciliation, retries, and NULL handling:

```bash
psql -X -v ON_ERROR_STOP=1 -f examples/postgres-column-rename.sql
```

Reference: [PostgreSQL Read Committed behavior](https://www.postgresql.org/docs/current/transaction-iso.html#XACT-READ-COMMITTED).

### Adding Constraints and NOT NULL on Large Tables

A plain `ADD CONSTRAINT ... FOREIGN KEY` or `CHECK` scans every row while
holding its lock; a foreign key also takes `SHARE ROW EXCLUSIVE` on the
referenced table, blocking writes to both. `SET NOT NULL` likewise scans the
table under `ACCESS EXCLUSIVE`. Add the constraint `NOT VALID` (brief lock, no
scan, enforced for new rows), then validate it separately (`SHARE UPDATE
EXCLUSIVE`: reads and writes continue):

```sql
-- Migration A: index the referencing column first (CONCURRENTLY, own file)
CREATE INDEX CONCURRENTLY idx_orders_customer_id ON orders (customer_id);

-- Migration B: add without scanning existing rows
SET lock_timeout = '2s';
ALTER TABLE orders ADD CONSTRAINT fk_orders_customer
  FOREIGN KEY (customer_id) REFERENCES customers (id) NOT VALID;

-- Migration C: validate (fix orphan rows first, or this fails)
ALTER TABLE orders VALIDATE CONSTRAINT fk_orders_customer;

-- NOT NULL without a long ACCESS EXCLUSIVE scan (PostgreSQL 12+), as three
-- separate migrations: in one transaction the ADD's ACCESS EXCLUSIVE lock would
-- be held through the VALIDATE scan.
-- Migration D: add the CHECK without scanning
SET lock_timeout = '2s';
ALTER TABLE orders ADD CONSTRAINT orders_total_nn
  CHECK (total_amount IS NOT NULL) NOT VALID;

-- Migration E: validate (scans, but only takes SHARE UPDATE EXCLUSIVE)
ALTER TABLE orders VALIDATE CONSTRAINT orders_total_nn;

-- Migration F: scan skipped, because the valid CHECK proves there are no NULLs
SET lock_timeout = '2s';
ALTER TABLE orders ALTER COLUMN total_amount SET NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_total_nn;
```
