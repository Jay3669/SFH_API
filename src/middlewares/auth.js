import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure } from "../utils/response.js";

export async function authenticate(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return failure(res, HTTP_STATUS.UNAUTHORIZED, "A bearer access token is required.");
  }
  try {
    const payload = jwt.verify(header.slice(7), process.env.JWT_ACCESS_SECRET);
    const user = await User.findByPk(payload.sub);
    if (!user || user.status !== "active") {
      return failure(res, HTTP_STATUS.UNAUTHORIZED, "Invalid or inactive account.");
    }
    req.user = user;
    req.jwt = payload;
    return next();
  } catch (error) {
    if (error?.name === "TokenExpiredError" || error?.name === "JsonWebTokenError") {
      return failure(res, HTTP_STATUS.UNAUTHORIZED, "Invalid or expired access token.");
    }
    return next(error);
  }
}

export function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return failure(res, HTTP_STATUS.FORBIDDEN, "You do not have permission.");
    }
    return next();
  };
}

