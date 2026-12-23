import "dotenv/config";
import { QueryTypes } from "sequelize";
import { connectDatabase, databaseSchema, sequelize } from "../config/database.js";
import { APPLICATION_TABLE_SET } from "../config/applicationTables.js";
import { installProcessErrorHandlers } from "../utils/logger.js";
import { runDatabaseMigrations } from "../services/databaseMigrations.js";

installProcessErrorHandlers();
await connectDatabase();
await runDatabaseMigrations();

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
