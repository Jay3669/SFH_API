import "dotenv/config";
import { Sequelize } from "sequelize";
import { logger, logDatabaseError } from "../utils/logger.js";

const environment = (process.env.DB_ENV || "local").toLowerCase();
if (!["local", "production"].includes(environment)) {
  throw new Error("DB_ENV must be either local or production.");
}
const prefix = environment === "production" ? "PRODUCTION_DB_" : "LOCAL_DB_";
const schema = process.env[`${prefix}SCHEMA`] || "public";
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) {
  throw new Error("The configured PostgreSQL schema name is invalid.");
}
const sslEnabled = process.env[`${prefix}SSL`] === "true";
const url = process.env.DATABASE_URL;
const database = process.env[`${prefix}NAME`];
const username = process.env[`${prefix}USER`];
const password = process.env[`${prefix}PASSWORD`];
const host = process.env[`${prefix}HOST`];
const port = Number(process.env[`${prefix}PORT`] || 5432);
if (!url && (!database || !username || !host || !port)) {
  throw new Error(`Missing PostgreSQL settings for ${environment} environment.`);
}

export const databaseSchema = schema;
export const sequelize = new Sequelize(
  ...(url ? [url] : [database, username, password]),
  {
  dialect: "postgres",
  host: url ? undefined : host,
  port: url ? undefined : port,
  logging: process.env.NODE_ENV === "test" || process.env.DB_LOGGING !== "true"
    ? false
    : (_query, durationMs) => logger.debug("Sequelize query completed", {
      eventType: "database_query",
      ...(Number.isFinite(durationMs) ? { durationMs } : {}),
    }),
  benchmark: process.env.DB_LOGGING === "true",
  dialectOptions: {
    options: `-c search_path=${schema}`,
    ...(sslEnabled ? { ssl: { rejectUnauthorized: true } } : {}),
  },
  define: {
    schema,
    underscored: true,
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
  },
  },
);

export async function connectDatabase() {
  try {
    await sequelize.authenticate();
    logger.info("Database connection established", { eventType: "application_log" });
    return sequelize;
  } catch (error) {
    logDatabaseError(error, { operation: "database_connection", schema: databaseSchema });
    throw error;
  }
}

