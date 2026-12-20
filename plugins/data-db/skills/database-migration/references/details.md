# database-migration — additional patterns and templates

## Zero-Downtime Migrations

### Blue-Green Deployment Strategy

```javascript
// Phase 1: Make changes backward compatible
module.exports = {
  up: async (queryInterface, Sequelize) => {
    // Add new column (both old and new code can work)
    await queryInterface.addColumn("users", "email_new", {
      type: Sequelize.STRING,
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn("users", "email_new");
  },
};

// Phase 2: Deploy code that writes to both columns

// Phase 3: Backfill data (batch it on large tables)
module.exports = {
  up: async (queryInterface) => {
    await queryInterface.sequelize.query(`
      UPDATE users
      SET email_new = email
      WHERE email_new IS NULL
    `);
  },

  down: async () => {
    // Nothing to undo: the copy leaves `email` untouched.
  },
};

// Phase 4: Deploy code that reads from new column (keep dual-writing until the rollback window closes)

// Phase 5: Deploy code that stops using `email`, then remove the old column.
// `email_new` stays the final column name; renaming it back is another
// expand -> backfill -> contract cycle, not a step to bolt on here.
module.exports = {
  up: async (queryInterface) => {
    await queryInterface.removeColumn("users", "email");
  },

  down: async (queryInterface, Sequelize) => {
    // Restores the column and refills it from email_new. Anything that existed
    // only in the dropped column is gone: back up before running `up`.
    await queryInterface.addColumn("users", "email", {
      type: Sequelize.STRING,
    });
    await queryInterface.sequelize.query(
      "UPDATE users SET email = email_new WHERE email IS NULL",
    );
  },
};
```

## Cross-Database Migrations

### PostgreSQL to MySQL

```javascript
// Handle differences
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const dialectName = queryInterface.sequelize.getDialect();

    if (dialectName === "mysql") {
      await queryInterface.createTable("users", {
        id: {
          type: Sequelize.INTEGER,
          primaryKey: true,
          autoIncrement: true,
        },
        data: {
          type: Sequelize.JSON, // MySQL JSON type
        },
      });
    } else if (dialectName === "postgres") {
      await queryInterface.createTable("users", {
        id: {
          type: Sequelize.INTEGER,
          primaryKey: true,
          autoIncrement: true,
        },
        data: {
          type: Sequelize.JSONB, // PostgreSQL JSONB type
        },
      });
    } else {
      throw new Error(`Unsupported dialect: ${dialectName}`);
    }
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable("users");
  },
};
```
