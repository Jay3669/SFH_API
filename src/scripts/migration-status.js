import "dotenv/config";
import { QueryTypes } from "sequelize";
import { connectDatabase, databaseSchema, sequelize } from "../config/database.js";

await connectDatabase();
const applied = await sequelize.query(`SELECT name, applied_at FROM "${databaseSchema}".schema_migrations ORDER BY name`, { type: QueryTypes.SELECT });
const tables = await sequelize.query(
  "SELECT tablename FROM pg_tables WHERE schemaname = :schema ORDER BY tablename",
  { type: QueryTypes.SELECT, replacements: { schema: databaseSchema } },
);
console.log(JSON.stringify({ applied, tables: tables.map((row) => row.tablename) }, null, 2));
await sequelize.close();
