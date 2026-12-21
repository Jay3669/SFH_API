import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure } from "../utils/response.js";
import { logApiError, logDatabaseError } from "../utils/logger.js";

export function notFound(req, res) {
  return failure(res, HTTP_STATUS.NOT_FOUND, "Route not found.");
}

export function errorHandler(error, req, res, next) {
  let status = HTTP_STATUS.INTERNAL_SERVER_ERROR;
  let message = "An unexpected error occurred.";
  let data = null;

  if (error?.name === "ZodError") {
    status = HTTP_STATUS.BAD_REQUEST;
    message = "Validation failed.";
    data = error.flatten();
  } else if (error?.name === "SequelizeUniqueConstraintError") {
    status = HTTP_STATUS.CONFLICT;
    message = "A record with those values already exists.";
  } else if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) {
    status = error.status;
    message = status >= 500 ? "An unexpected error occurred." : error.message;
  }

  res.locals.apiErrorLogged = true;
  res.locals.responseMessage = message;
  if (error?.name?.startsWith("Sequelize") || error?.original?.code || error?.parent?.code) {
    logDatabaseError(error, { requestId: req.requestId, method: req.method, apiEndpoint: req.path });
  }
  logApiError(error, req, status, message);

  if (res.headersSent) return next(error);
  return failure(res, status, message, data);
}

