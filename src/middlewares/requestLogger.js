import crypto from "node:crypto";
import { logger, requestLogContext, sanitizedRequestPayload } from "../utils/logger.js";

function requestIdFromHeader(value) {
  if (typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value)) return value;
  return crypto.randomUUID();
}

export function requestLogger(req, res, next) {
  req.requestId = requestIdFromHeader(req.get("x-request-id"));
  res.setHeader("X-Request-ID", req.requestId);
  const startedAt = process.hrtime.bigint();
  const timestamp = new Date().toISOString();

  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const statusCode = res.statusCode;
    const context = {
      ...requestLogContext(req),
      timestamp,
      statusCode,
      durationMs: Number(durationMs.toFixed(2)),
    };

    logger.info("API request completed", {
      eventType: "api_access",
      ...context,
    });

    if (statusCode < 400 || res.locals.apiErrorLogged) return;
    logger.log(statusCode >= 500 ? "error" : "warn", "API request returned an error response", {
      eventType: "api_error",
      ...context,
      ...(res.locals.responseMessage ? { responseMessage: res.locals.responseMessage } : {}),
      request: sanitizedRequestPayload(req),
    });
  });

  next();
}
