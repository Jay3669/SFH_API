import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import winston from "winston";
import DailyRotateFile from "winston-daily-rotate-file";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const logDirectory = path.resolve(process.env.LOG_DIRECTORY || path.join(root, "logs"));

const environment = (process.env.NODE_ENV || "development").toLowerCase();
const defaultLevels = {
  development: "debug",
  staging: "info",
  production: "info",
  test: "error",
};
const configuredLevel = process.env.LOG_LEVEL || defaultLevels[environment] || "info";
const levels = ["error", "warn", "info", "debug"];
if (!levels.includes(configuredLevel)) {
  throw new Error(`LOG_LEVEL must be one of: ${levels.join(", ")}.`);
}

const retentionDays = Number(process.env.LOG_RETENTION_DAYS || 14);
if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
  throw new Error("LOG_RETENTION_DAYS must be an integer between 1 and 365.");
}
const maxSize = process.env.LOG_MAX_SIZE || "20m";

const sensitiveKeyPattern =
  /password|passwd|authorization|cookie|token|secret|api[-_]?key|private[-_]?key|identifier|username|email|phone|mobile|address|first[-_]?name|last[-_]?name|full[-_]?name|birth|ssn|p256dh|auth|payment|card|draft/i;
const jwtPattern = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const emailPattern = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const bearerPattern = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const phonePattern = /(?:\+\d[\d\s()-]{6,}\d|\b\d{3}[- )]\d{3}[- ]\d{4}\b)/g;
const assignmentSecretPattern =
  /\b(password|passwd|token|secret|api[-_]?key)\s*[:=]\s*(['"]?)[^\s,'"}]+\2/gi;

export function sanitizeLogText(value) {
  return String(value)
    .replace(bearerPattern, "Bearer [REDACTED]")
    .replace(jwtPattern, "[REDACTED_JWT]")
    .replace(emailPattern, "[REDACTED_EMAIL]")
    .replace(phonePattern, "[REDACTED_PHONE]")
    .replace(assignmentSecretPattern, "$1=[REDACTED]")
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[REDACTED]@")
    .slice(0, 4000);
}

function sanitizeValue(value, key = "", seen = new WeakSet(), depth = 0) {
  if (
    sensitiveKeyPattern.test(key) ||
    ["endpoint", "name"].includes(key.toLowerCase()) ||
    /(?:push|subscription)[-_]?endpoint/i.test(key)
  ) return "[REDACTED]";
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    return key.toLowerCase() === "requestid" ? value : sanitizeLogText(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value)) return `[BINARY_OMITTED:${value.length}]`;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: sanitizeLogText(value.name),
      message: sanitizeLogText(value.message),
      ...(value.stack ? { stack: sanitizeLogText(value.stack) } : {}),
    };
  }
  if (typeof value !== "object") return String(value);
  if (depth >= 6) return "[MAX_DEPTH]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(item, "", seen, depth + 1));
  }

  const result = {};
  for (const [childKey, childValue] of Object.entries(value).slice(0, 80)) {
    result[childKey] = sanitizeValue(childValue, childKey, seen, depth + 1);
  }
  return result;
}

export function sanitizeLogData(value) {
  return sanitizeValue(value);
}

function sanitizeInfo() {
  return winston.format((info) => {
    for (const [key, value] of Object.entries(info)) {
      info[key] = sanitizeValue(value, key);
    }
    return info;
  })();
}

try {
  fs.mkdirSync(logDirectory, { recursive: true });
} catch (error) {
  process.stderr.write(`Unable to initialize the application log directory: ${sanitizeLogText(error.message)}\n`);
  throw error;
}

const baseFormat = winston.format.combine(
  winston.format.errors({ stack: true }),
  winston.format.timestamp({ format: "YYYY-MM-DDTHH:mm:ss.SSSZ" }),
  sanitizeInfo(),
  winston.format.json(),
);

const categoryFormat = (eventTypes) => {
  const allowedTypes = new Set(Array.isArray(eventTypes) ? eventTypes : [eventTypes]);
  return winston.format.combine(
    winston.format((info) => allowedTypes.has(info.eventType) ? info : false)(),
    winston.format.json(),
  );
};

function createFileTransport(filename, eventType, level = configuredLevel) {
  const transport = new DailyRotateFile({
    filename: path.join(logDirectory, filename),
    datePattern: "YYYY-MM-DD",
    maxSize,
    maxFiles: `${retentionDays}d`,
    level,
    format: eventType ? categoryFormat(eventType) : undefined,
  });
  transport.on("error", (error) => {
    process.stderr.write(`Log transport failure (${filename}): ${sanitizeLogText(error.message)}\n`);
  });
  return transport;
}

const consoleTransport = new winston.transports.Console({ level: configuredLevel });
consoleTransport.on("error", (error) => {
  process.stderr.write(`Console log transport failure: ${sanitizeLogText(error.message)}\n`);
});

export const logger = winston.createLogger({
  format: baseFormat,
  defaultMeta: { service: "sfh-nexus", environment },
  transports: [
    consoleTransport,
    createFileTransport("application-%DATE%.log"),
    createFileTransport("error-%DATE%.log", ["application_error", "api_error"], "error"),
    createFileTransport("api-access-%DATE%.log", "api_access", "info"),
    createFileTransport("api-error-%DATE%.log", "api_error", "warn"),
    createFileTransport(
      "database-%DATE%.log",
      ["database", "database_query"],
      process.env.DB_LOGGING === "true" ? "debug" : "error",
    ),
  ],
  level: "debug",
  exitOnError: false,
});

function serializeError(error) {
  if (!(error instanceof Error)) return sanitizeValue(error);
  const result = {
    errorType: sanitizeLogText(error.name),
    message: sanitizeLogText(error.message),
    ...(error.stack ? { stack: sanitizeLogText(error.stack) } : {}),
  };
  for (const key of ["code", "errno", "syscall", "constraint", "table", "column", "schema"]) {
    if (error[key] !== undefined && ["string", "number"].includes(typeof error[key])) {
      result[key] = sanitizeValue(error[key], key);
    }
  }
  const databaseError = error.original || error.parent;
  if (databaseError && databaseError !== error) {
    result.database = {
      errorType: sanitizeLogText(databaseError.name || "DatabaseError"),
      message: sanitizeLogText(databaseError.message || "Database operation failed."),
      ...(databaseError.code ? { code: sanitizeValue(databaseError.code, "code") } : {}),
      ...(databaseError.constraint ? { constraint: sanitizeValue(databaseError.constraint, "constraint") } : {}),
      ...(databaseError.table ? { table: sanitizeValue(databaseError.table, "table") } : {}),
    };
  }
  return result;
}

export function requestLogContext(req) {
  return {
    requestId: req.requestId,
    method: req.method,
    apiEndpoint: req.path,
    ip: req.ip || req.socket?.remoteAddress || "unknown",
  };
}

export function sanitizedRequestPayload(req) {
  if (req.is?.("multipart/form-data")) return "[MULTIPART_OMITTED]";
  const payload = {
    ...(req.query && Object.keys(req.query).length ? { query: sanitizeValue(req.query) } : {}),
    ...(req.body && typeof req.body === "object" && Object.keys(req.body).length
      ? { body: sanitizeValue(req.body) }
      : {}),
  };
  return JSON.stringify(payload).length > 4000 ? "[PAYLOAD_OMITTED:SIZE_LIMIT]" : payload;
}

export function logApplicationError(error, context = {}) {
  logger.error("Application error", {
    eventType: "application_error",
    error: serializeError(error),
    context: sanitizeValue(context),
  });
}

export function logDatabaseError(error, context = {}) {
  logger.error("Database operation failed", {
    eventType: "database",
    ...(context.requestId ? { requestId: context.requestId } : {}),
    error: serializeError(error),
    context: sanitizeValue(context),
  });
}

export function logApiError(error, req, statusCode, responseMessage) {
  logger.error("API request failed", {
    eventType: "api_error",
    ...requestLogContext(req),
    statusCode,
    error: serializeError(error),
    request: sanitizedRequestPayload(req),
    ...(responseMessage ? { responseMessage: sanitizeLogText(responseMessage) } : {}),
  });
}

export function installProcessErrorHandlers() {
  let exiting = false;
  const terminate = (eventType, reason) => {
    if (exiting) return;
    exiting = true;
    const error = reason instanceof Error ? reason : new Error(sanitizeLogText(reason));
    logApplicationError(error, { processEvent: eventType });
    const forceExit = setTimeout(() => process.exit(1), 2000);
    forceExit.unref();
    logger.once("finish", () => process.exit(1));
    logger.end();
  };

  process.on("uncaughtException", (error) => terminate("uncaughtException", error));
  process.on("unhandledRejection", (reason) => terminate("unhandledRejection", reason));
}
