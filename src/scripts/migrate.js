import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { QueryTypes } from "sequelize";
import { connectDatabase, databaseSchema, sequelize } from "../config/database.js";
import { APPLICATION_TABLE_SET } from "../config/applicationTables.js";
import { installProcessErrorHandlers, logger, logDatabaseError } from "../utils/logger.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.join(root, "migrations");

installProcessErrorHandlers();
await connectDatabase();
await sequelize.query(`CREATE SCHEMA IF NOT EXISTS "${databaseSchema}"`);
await sequelize.query(`CREATE TABLE IF NOT EXISTS "${databaseSchema}".schema_migrations (name VARCHAR(255) PRIMARY KEY, checksum CHAR(64) NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);

const files = (await fs.readdir(dir)).filter((file) => file.endsWith(".js")).sort();
for (const file of files) {
  const applied = await sequelize.query(`SELECT name FROM "${databaseSchema}".schema_migrations WHERE name = :name`, {
    replacements: { name: file },
    type: QueryTypes.SELECT,
  });
  if (applied.length) continue;

  const fullPath = path.join(dir, file);
  const source = await fs.readFile(fullPath, "utf8");
  const checksum = crypto.createHash("sha256").update(source).digest("hex");
  const migration = await import(pathToFileURL(fullPath).href);

  const transaction = await sequelize.transaction();
  try {
    await migration.up(sequelize.getQueryInterface(), { sequelize, transaction });
    const tables = await sequelize.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = :schema",
      { type: QueryTypes.SELECT, transaction, replacements: { schema: databaseSchema } },
    );
    const applicationTables = tables.map((row) => row.tablename);
    if (applicationTables.length > APPLICATION_TABLE_SET.size) throw new Error(`Table limit exceeded: ${applicationTables.length}`);
    const unexpected = applicationTables.filter((name) => !APPLICATION_TABLE_SET.has(name));
    if (unexpected.length) throw new Error(`Unexpected application table(s): ${unexpected.join(", ")}`);
    await sequelize.query(
      `INSERT INTO "${databaseSchema}".schema_migrations(name, checksum) VALUES (:name, :checksum)`,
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

const tables = await sequelize.query(
  "SELECT tablename FROM pg_tables WHERE schemaname = :schema",
  { type: QueryTypes.SELECT, replacements: { schema: databaseSchema } },
);
const applicationTables = tables.map((row) => row.tablename);
const unexpected = applicationTables.filter((name) => !APPLICATION_TABLE_SET.has(name));
if (unexpected.length) throw new Error(`Unexpected application table(s): ${unexpected.join(", ")}`);
const missing = [...APPLICATION_TABLE_SET].filter((name) => !applicationTables.includes(name));
if (missing.length) throw new Error(`Migration did not create all approved tables: ${missing.join(", ")}`);
if (applicationTables.length !== APPLICATION_TABLE_SET.size) {
  throw new Error(`Migration expected ${APPLICATION_TABLE_SET.size} tables but found ${applicationTables.length}.`);
}

await sequelize.close();
