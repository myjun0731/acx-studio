# golang-migrate Migrations

## golang-migrate (Go)

### Workflow

```bash
# Create migration pair
migrate create -ext sql -dir migrations -seq add_user_avatar

# Apply all pending migrations
migrate -path migrations -database "$DATABASE_URL" up

# Rollback last migration
migrate -path migrations -database "$DATABASE_URL" down 1

# Force version (fix dirty state)
migrate -path migrations -database "$DATABASE_URL" force VERSION
```

### Migration Files

```sql
-- migrations/000003_add_user_avatar.up.sql
ALTER TABLE users ADD COLUMN avatar_url TEXT;

-- migrations/000003_add_user_avatar.down.sql
ALTER TABLE users DROP COLUMN IF EXISTS avatar_url;

-- migrations/000004_index_user_avatar.up.sql  (only this statement)
CREATE INDEX CONCURRENTLY idx_users_avatar ON users (avatar_url) WHERE avatar_url IS NOT NULL;

-- migrations/000004_index_user_avatar.down.sql  (only this statement)
DROP INDEX CONCURRENTLY IF EXISTS idx_users_avatar;
```

The postgres driver runs a multi-statement file in one transaction, so
`CONCURRENTLY` statements need a file of their own.
