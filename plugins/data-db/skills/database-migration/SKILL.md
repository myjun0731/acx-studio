---
name: database-migration
description: Execute database migrations across ORMs and platforms with zero-downtime strategies, data transformation, and rollback procedures. Use when migrating databases, changing schemas, performing data transformations, or implementing zero-downtime deployment strategies.
metadata:
  hosts: [claude, codex]
  origin: wshobson/agents
---

# Database Migration

Master database schema and data migrations across ORMs (Sequelize, TypeORM, Prisma), including rollback strategies and zero-downtime deployments.

## When to Use This Skill

- Migrating between different ORMs
- Performing schema transformations
- Moving data between databases
- Implementing rollback procedures
- Zero-downtime deployments
- Database version upgrades
- Data model refactoring

## ORM Migrations

### Sequelize Migrations

```javascript
// migrations/20231201-create-users.js
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.createTable("users", {
      id: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        autoIncrement: true,
      },
      email: {
        type: Sequelize.STRING,
        unique: true,
        allowNull: false,
      },
      createdAt: Sequelize.DATE,
      updatedAt: Sequelize.DATE,
    });
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.dropTable("users");
  },
};

// Run: npx sequelize-cli db:migrate
// Rollback: npx sequelize-cli db:migrate:undo
```

### TypeORM Migrations

```typescript
// migrations/1701234567-CreateUsers.ts
import { MigrationInterface, QueryRunner, Table } from "typeorm";

export class CreateUsers1701234567 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: "users",
        columns: [
          {
            name: "id",
            type: "int",
            isPrimary: true,
            isGenerated: true,
            generationStrategy: "increment",
          },
          {
            name: "email",
            type: "varchar",
            isUnique: true,
          },
          {
            name: "created_at",
            type: "timestamp",
            default: "CURRENT_TIMESTAMP",
          },
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable("users");
  }
}

// Run: npx typeorm migration:run -d ./dist/data-source.js
// Rollback: npx typeorm migration:revert -d ./dist/data-source.js
// (TypeScript without compiling: npx typeorm-ts-node-commonjs migration:run -d ./src/data-source.ts,
//  or typeorm-ts-node-esm for ESM projects)
```

### Prisma Migrations

```prisma
// schema.prisma
model User {
  id        Int      @id @default(autoincrement())
  email     String   @unique
  createdAt DateTime @default(now())
}

// Generate migration: npx prisma migrate dev --name create_users
// Apply: npx prisma migrate deploy
```

## Schema Transformations

### Adding Columns with Defaults

```javascript
// Safe migration: add column with default
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("users", "status", {
      type: Sequelize.STRING,
      defaultValue: "active",
      allowNull: false,
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn("users", "status");
  },
};
```

### Renaming Columns (Zero Downtime)

```javascript
// Step 1: Add new column (old code keeps working)
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("users", "full_name", {
      type: Sequelize.STRING,
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn("users", "full_name");
  },
};

// Step 2: Deploy app code that writes BOTH name and full_name (still reads name)

// Step 3: Backfill rows written before Step 2 (batch it on large tables)
module.exports = {
  up: async (queryInterface) => {
    await queryInterface.sequelize.query(
      // Portable form; it skips rows where name IS NULL but full_name is not.
      // Fully NULL-safe: PostgreSQL `full_name IS DISTINCT FROM name`, MySQL `NOT (full_name <=> name)`
      "UPDATE users SET full_name = name WHERE full_name IS NULL OR full_name <> name",
    );
  },
};

// Step 4: Deploy app code that reads full_name (keep dual-writing until rollback window closes)

// Step 5: Deploy code that stops using name, then remove old column
module.exports = {
  up: async (queryInterface) => {
    await queryInterface.removeColumn("users", "name");
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("users", "name", {
      type: Sequelize.STRING,
    });
  },
};
```

### Changing Column Types

For large tables, split the change into separate migrations shipped in separate deploys
(expand -> backfill -> contract), the same sequence as renaming a column:

```javascript
// Migration 1 (expand): add the new column
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("users", "age_int", {
      type: Sequelize.INTEGER,
    });
  },
  down: async (queryInterface) => {
    await queryInterface.removeColumn("users", "age_int");
  },
};

// Deploy: app writes both age and age_int (still reads age)

// Migration 2 (backfill): copy and transform existing rows (batch it on large tables)
module.exports = {
  up: async (queryInterface) => {
    // PostgreSQL syntax; on MySQL write CAST(age AS SIGNED) (MySQL CAST does not accept INTEGER)
    await queryInterface.sequelize.query(`
      UPDATE users
      SET age_int = CAST(age AS INTEGER)
      WHERE age IS NOT NULL AND age_int IS NULL
    `);
  },
};

// Deploy: app reads age_int, then stops using age

// Migration 3 (contract): drop the old column in its own later deploy
module.exports = {
  up: async (queryInterface) => {
    await queryInterface.removeColumn("users", "age");
  },
  down: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("users", "age", {
      type: Sequelize.STRING,
    });
  },
};
```

## Data Transformations

### Complex Data Migration

Split it the same way: add and backfill the new columns in one migration, and drop the old
column in a later one, after the app reads only the new columns.

```javascript
// Migration 1 (expand + backfill): add the new columns and copy the data
module.exports = {
  up: async (queryInterface, Sequelize) => {
    // One transaction for the columns and the copy. On PostgreSQL (transactional
    // DDL) a crash part-way rolls everything back, so a rerun starts clean.
    // MySQL commits each ALTER implicitly: there a failed run leaves the columns
    // behind, so run `down` (or drop street/city/state) before retrying.
    // On large tables, batch the copy by primary key instead (one transaction
    // per batch); then a failed run also needs `down` before a retry.
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const column of ["street", "city", "state"]) {
        await queryInterface.addColumn(
          "users", column, { type: Sequelize.STRING }, { transaction },
        );
      }

      const [users] = await queryInterface.sequelize.query(
        "SELECT id, address_string FROM users WHERE address_string IS NOT NULL",
        { transaction },
      );

      for (const user of users) {
        const addressParts = user.address_string.split(",");

        await queryInterface.sequelize.query(
          `UPDATE users
           SET street = :street,
               city = :city,
               state = :state
           WHERE id = :id`,
          {
            replacements: {
              id: user.id,
              street: addressParts[0]?.trim() ?? null,
              city: addressParts[1]?.trim() ?? null,
              state: addressParts[2]?.trim() ?? null,
            },
            transaction,
          },
        );
      }
    });
  },

  down: async (queryInterface) => {
    // address_string is still in place, so nothing needs reconstructing
    for (const column of ["street", "city", "state"]) {
      await queryInterface.removeColumn("users", column);
    }
  },
};

// Deploy: app reads street/city/state, then stops using address_string

// Migration 2 (contract): drop the old column in its own later deploy
module.exports = {
  up: async (queryInterface) => {
    await queryInterface.removeColumn("users", "address_string");
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("users", "address_string", {
      type: Sequelize.STRING,
    });

    // CONCAT_WS skips NULL parts (PostgreSQL and MySQL)
    await queryInterface.sequelize.query(`
      UPDATE users
      SET address_string = CONCAT_WS(', ', street, city, state)
    `);
  },
};
```

## Rollback Strategies

### Transaction-Based Migrations

```javascript
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const transaction = await queryInterface.sequelize.transaction();

    try {
      await queryInterface.addColumn(
        "users",
        "verified",
        { type: Sequelize.BOOLEAN, defaultValue: false },
        { transaction },
      );

      await queryInterface.sequelize.query(
        "UPDATE users SET verified = true WHERE email_verified_at IS NOT NULL",
        { transaction },
      );

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn("users", "verified");
  },
};
```

### Checkpoint-Based Rollback

On PostgreSQL, DDL is transactional: run the change and its verification in one
transaction, and any thrown error rolls everything back.

```javascript
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      // Perform migration
      await queryInterface.addColumn(
        "users",
        "new_field",
        { type: Sequelize.STRING, allowNull: false, defaultValue: "" },
        { transaction },
      );

      // Verify a condition that can actually hold (::int: pg returns COUNT as a string)
      const [rows] = await queryInterface.sequelize.query(
        "SELECT COUNT(*)::int AS count FROM users WHERE new_field IS NULL",
        { transaction },
      );

      if (rows[0].count > 0) {
        throw new Error("Migration verification failed"); // rolls back the whole transaction
      }
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn("users", "new_field");
  },
};
```

Never "restore" a production table with `DROP TABLE` + `CREATE TABLE ... AS SELECT`: CTAS copies
data only (no primary key, indexes, defaults, constraints or foreign keys), and the DROP fails if
other tables reference it. MySQL DDL is not transactional; there, rely on a tested `down` migration
and a database backup.

## Additional patterns and templates

More detailed templates and worked examples live in `references/details.md`. Read that file for the full pattern library.
