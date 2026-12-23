import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { QueryTypes } from "sequelize";
import { APPLICATION_TABLE_SET } from "../config/applicationTables.js";
import { databaseSchema, sequelize } from "../config/database.js";
import { logger, logDatabaseError } from "../utils/logger.js";

const migrationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations");

async function assertKnownTableSet(transaction) {
  const tables = await sequelize.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = :schema",
    { type: QueryTypes.SELECT, transaction, replacements: { schema: databaseSchema } },
  );
  const tableNames = tables.map((row) => row.tablename);
  if (tableNames.length > APPLICATION_TABLE_SET.size) {
    throw new Error(`Table limit exceeded: ${tableNames.length}`);
  }
  const unexpected = tableNames.filter((name) => !APPLICATION_TABLE_SET.has(name));
  if (unexpected.length) {
    throw new Error(`Unexpected application table(s): ${unexpected.join(", ")}`);
  }
}

export async function runDatabaseMigrations() {
  await sequelize.query(`CREATE SCHEMA IF NOT EXISTS "${databaseSchema}"`);
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "${databaseSchema}".schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = (await fs.readdir(migrationRoot)).filter((file) => file.endsWith(".js")).sort();
  for (const file of files) {
    const fullPath = path.join(migrationRoot, file);
    const source = await fs.readFile(fullPath, "utf8");
    const checksum = crypto.createHash("sha256").update(source).digest("hex");
    const migration = await import(pathToFileURL(fullPath).href);
    const transaction = await sequelize.transaction();

    try {
      await sequelize.query(
        "SELECT pg_advisory_xact_lock(20261221, hashtext(:lockKey))",
        { replacements: { lockKey: databaseSchema }, transaction },
      );
      const appliedRows = await sequelize.query(
        `SELECT name FROM "${databaseSchema}".schema_migrations WHERE name = :name`,
        { replacements: { name: file }, type: QueryTypes.SELECT, transaction },
      );
      if (appliedRows.length) {
        await transaction.commit();
        continue;
      }

      await migration.up(sequelize.getQueryInterface(), { sequelize, transaction });
      await assertKnownTableSet(transaction);
      await sequelize.query(
        `INSERT INTO "${databaseSchema}".schema_migrations(name, checksum)
         VALUES (:name, :checksum)`,
        { replacements: { name: file, checksum }, transaction },
      );
      await transaction.commit();
      logger.info("Database migration applied", { eventType: "application_log", migration: file });
    } catch (error) {
      await transaction.rollback();
      logDatabaseError(error, { operation: "database_migration", migration: file });
      throw error;
    }
  }
}
