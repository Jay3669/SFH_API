export function success(res, status, message, data = {}) {
  if (res.locals) res.locals.responseMessage = message;
  return res.status(status).json({ success: true, statusCode: status, message, data });
}

export function failure(res, status, message, data = null) {
  if (res.locals) res.locals.responseMessage = message;
  return res.status(status).json({ success: false, statusCode: status, message, data });
}
