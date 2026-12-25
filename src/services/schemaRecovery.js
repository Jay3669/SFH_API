import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { QueryTypes } from "sequelize";
import { APPLICATION_TABLE_SET } from "../config/applicationTables.js";
import { databaseSchema, sequelize } from "../config/database.js";
import { logger, logDatabaseError } from "../utils/logger.js";

const migrationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations");
const recoveryMigrations = [
  "202612170001_initial_schema.js",
  "202612170002_push_notification_lifecycle.js",
  "202612170003_recover_missing_users_table.js",
  "202612180001_branch_contact_details.js",
  "202612180002_staff_onboarding.js",
  "202612190001_staff_onboarding_drafts.js",
  "202612190002_category_image_urls.js",
  "202612210001_hourly_notification_reminders.js",
];

async function getSchemaTables(transaction) {
  return sequelize.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = :schema ORDER BY tablename",
    { type: QueryTypes.SELECT, replacements: { schema: databaseSchema }, transaction },
  );
}

function assertKnownTableSet(tableNames) {
  const unexpected = tableNames.filter((name) => !APPLICATION_TABLE_SET.has(name));
  if (unexpected.length) {
    throw new Error(`Unexpected database table(s) prevent schema recovery: ${unexpected.join(", ")}`);
  }
  if (tableNames.length > APPLICATION_TABLE_SET.size) {
    throw new Error(`Database table limit exceeded: ${tableNames.length}`);
  }
}

async function ensureMigrationLedger(queryInterface, transaction) {
  await queryInterface.sequelize.query(`
    CREATE TABLE IF NOT EXISTS "${databaseSchema}"."schema_migrations" (
      name VARCHAR(255) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, { transaction });

  for (const name of recoveryMigrations) {
    const fullPath = path.join(migrationRoot, name);
    const source = await fs.readFile(fullPath, "utf8");
    const checksum = crypto.createHash("sha256").update(source).digest("hex");
    await queryInterface.sequelize.query(`
      INSERT INTO "${databaseSchema}"."schema_migrations"(name, checksum)
      VALUES (:name, :checksum)
      ON CONFLICT (name) DO NOTHING;
    `, { replacements: { name, checksum }, transaction });
  }
}

export async function recoverMissingApplicationTables() {
  const tableRows = await getSchemaTables();
  const existingTables = tableRows.map((row) => row.tablename);
  assertKnownTableSet(existingTables);

  const missingTables = [...APPLICATION_TABLE_SET].filter((name) => !existingTables.includes(name));
  if (!missingTables.length) return;

  const missingStockTables = missingTables.filter((name) =>
    name === "stock_items" || name === "stock_item_branches");
  if (missingStockTables.length) {
    throw new Error(
      `Cannot automatically recreate stock table(s) ${missingStockTables.join(", ")}. ` +
      "Restore them from a database backup before starting the API.",
    );
  }

  const nonLedgerTables = existingTables.filter((name) => name !== "schema_migrations");
  if (!existingTables.includes("schema_migrations") && !nonLedgerTables.length) {
    throw new Error("Database schema is not initialized. Run `npm run db:migrate` before starting the server.");
  }

  if (existingTables.includes("schema_migrations")) {
    const appliedRows = await sequelize.query(
      `SELECT name FROM "${databaseSchema}"."schema_migrations"`,
      { type: QueryTypes.SELECT },
    );
    const applied = new Set(appliedRows.map((row) => row.name));
    const unapplied = recoveryMigrations.filter((name) => !applied.has(name));
    if (unapplied.length) {
      throw new Error(
        `Cannot repair missing tables before pending migrations are applied: ${unapplied.join(", ")}. Run \`npm run db:migrate\`.`,
      );
    }
  }

  logger.warn("Missing application tables detected; recreating empty tables.", {
    eventType: "application_log",
    missingTables,
  });
  const transaction = await sequelize.transaction();
  try {
    const queryInterface = sequelize.getQueryInterface();
    for (const name of recoveryMigrations) {
      const migration = await import(pathToFileURL(path.join(migrationRoot, name)).href);
      await migration.up(queryInterface, { sequelize, transaction });
    }

    await ensureMigrationLedger(queryInterface, transaction);
    const repairedTables = (await getSchemaTables(transaction)).map((row) => row.tablename);
    assertKnownTableSet(repairedTables);
    const stillMissing = [...APPLICATION_TABLE_SET].filter((name) => !repairedTables.includes(name));
    if (stillMissing.length) {
      throw new Error(`Schema recovery did not recreate all required tables: ${stillMissing.join(", ")}`);
    }
    if (repairedTables.length !== APPLICATION_TABLE_SET.size) {
      throw new Error(`Schema recovery expected ${APPLICATION_TABLE_SET.size} tables but found ${repairedTables.length}.`);
    }

    await transaction.commit();
    logger.warn("Missing tables were recreated empty; deleted rows are not recoverable by schema repair.", {
      eventType: "application_log",
      restoredTables: missingTables,
    });
  } catch (error) {
    await transaction.rollback();
    logDatabaseError(error, { operation: "schema_recovery", missingTables });
    throw error;
  }
}
