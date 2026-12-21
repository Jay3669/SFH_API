import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import request from "supertest";
import { logDirectory, logDatabaseError, sanitizeLogData } from "../src/utils/logger.js";
import { requestLogger } from "../src/middlewares/requestLogger.js";
import { errorHandler } from "../src/middlewares/error.js";
import { failure } from "../src/utils/response.js";

function createLoggingTestApp() {
  const app = express();
  app.use(requestLogger);
  app.use(express.json());
  app.post("/logging-test/bad-request", (req, res) =>
    failure(res, 400, "Invalid request."),
  );
  app.get("/logging-test/crash", (_req, _res, next) =>
    next(new Error("Query failed for user@example.com password=hunter2")),
  );
  app.get("/logging-test/database", (_req, res) => {
    logDatabaseError(Object.assign(new Error("Connection failed."), { code: "08006" }), {
      operation: "logging_test",
    });
    return res.status(200).json({ success: true });
  });
  app.use(errorHandler);
  return app;
}

async function findLogEntries(filenamePrefix, requestId) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const files = await fs.readdir(logDirectory);
    const matchingFiles = files.filter((file) => file.startsWith(filenamePrefix));
    const content = (await Promise.all(
      matchingFiles.map((file) => fs.readFile(path.join(logDirectory, file), "utf8")),
    )).join("\n");
    const rows = content
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter((row) => row?.requestId === requestId);
    if (rows.length) return rows;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return [];
}

test("log sanitization removes credential and personal-data fields", () => {
  const safe = sanitizeLogData({
    password: "do-not-log",
    accessToken: "do-not-log-token",
    email: "private@example.com",
    nested: { endpoint: "https://push.example/secret" },
    draft: { form: { firstName: "Private", pin: "123456" } },
  });
  assert.equal(safe.password, "[REDACTED]");
  assert.equal(safe.accessToken, "[REDACTED]");
  assert.equal(safe.email, "[REDACTED]");
  assert.equal(safe.nested.endpoint, "[REDACTED]");
  assert.equal(safe.draft, "[REDACTED]");
  assert.equal(sanitizeLogData({ ip: "127.0.0.1" }).ip, "127.0.0.1");
  assert.equal(sanitizeLogData({ requestId: "8d18bf74-136d-4ed8-b8c9-123456789abc" }).requestId, "8d18bf74-136d-4ed8-b8c9-123456789abc");
});

test("API access and failed-request logs include correlation IDs and redact request secrets", async () => {
  const app = createLoggingTestApp();
  const requestId = `log-test-${crypto.randomUUID()}`;
  const response = await request(app)
    .post("/logging-test/bad-request?token=query-secret")
    .set("X-Request-ID", requestId)
    .send({
      password: "body-secret",
      email: "person@example.com",
      identifier: "login-user@example.com",
      name: "Private Person",
    });

  assert.equal(response.status, 400);
  assert.equal(response.headers["x-request-id"], requestId);

  const accessEntries = await findLogEntries("api-access-", requestId);
  const errorEntries = await findLogEntries("api-error-", requestId);
  assert.equal(accessEntries.length, 1);
  assert.equal(accessEntries[0].statusCode, 400);
  assert.notEqual(accessEntries[0].ip, "[REDACTED_PHONE]");
  assert.equal(errorEntries.length, 1);
  assert.equal(errorEntries[0].apiEndpoint, "/logging-test/bad-request");
  assert.equal(JSON.stringify(errorEntries[0]).includes("body-secret"), false);
  assert.equal(JSON.stringify(errorEntries[0]).includes("query-secret"), false);
  assert.equal(JSON.stringify(errorEntries[0]).includes("person@example.com"), false);
  assert.equal(JSON.stringify(errorEntries[0]).includes("login-user@example.com"), false);
  assert.equal(JSON.stringify(errorEntries[0]).includes("Private Person"), false);
});

test("unexpected API errors are logged once and return a generic response", async () => {
  const app = createLoggingTestApp();
  const requestId = `log-test-${crypto.randomUUID()}`;
  const response = await request(app).get("/logging-test/crash").set("X-Request-ID", requestId);

  assert.equal(response.status, 500);
  assert.equal(response.body.message, "An unexpected error occurred.");

  const errorEntries = await findLogEntries("api-error-", requestId);
  assert.equal(errorEntries.length, 1);
  assert.equal(JSON.stringify(errorEntries[0]).includes("hunter2"), false);
  assert.equal(JSON.stringify(errorEntries[0]).includes("user@example.com"), false);
});

test("database errors are written to the dedicated database log", async () => {
  const requestId = `log-test-${crypto.randomUUID()}`;
  logDatabaseError(Object.assign(new Error("Database unavailable."), { code: "08006" }), { requestId });
  const entries = await findLogEntries("database-", requestId);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].error.code, "08006");
});
