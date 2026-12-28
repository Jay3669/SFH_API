import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { Op } from "sequelize";
import User from "../models/User.js";
import { Role, Branch } from "../models/index.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import {
  publishBusinessEvent,
  publishRecordAction,
  refreshUserSubscriptionFlag,
} from "../services/notificationService.js";
import { logger } from "../utils/logger.js";
import { createAuthTokens, verifyRefreshToken } from "../utils/authTokens.js";

function publicUser(user) {
  const value = user.toJSON();
  delete value.password_hash;
  delete value.password;
  return value;
}

export async function register(req, res, next) {
  try {
    const body = req.body;
    if (body.role === "Admin" && req.user?.role !== "Admin") body.role = "Employee";
    if (body.status === "active" && req.user?.role !== "Admin") body.status = "inactive";
    const user = await User.create({
      ...body,
      email: body.email.toLowerCase(),
      password_hash: await bcrypt.hash(body.password, 12),
      role: body.role || "Employee",
      status: body.status || "inactive",
    });
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ");
    await publishBusinessEvent({
      type: "user_account_registered",
      module: "users",
      title: "New user registration",
      body: `${name || "A new user"} created an account.`,
      actorName: "System",
      entityId: user.id,
      actionUrl: "/admin/staff",
      data: { user_id: String(user.id), role: user.role },
      dedupeKey: `user-registration:${user.id}`,
    });
    return success(res, HTTP_STATUS.CREATED, "Registration successful.", publicUser(user));
  } catch (error) { return next(error); }
}

export async function login(req, res, next) {
  try {
    const identifier = req.body.username || req.body.identifier || req.body.email;
    const normalized = String(identifier).trim();
    const where = normalized.includes("@")
      ? { email: normalized.toLowerCase() }
      : { phone_number: normalized };
    const user = await User.findOne({ where });
    if (!user || !(await bcrypt.compare(req.body.password, user.password_hash))) {
      return failure(res, HTTP_STATUS.UNAUTHORIZED, "Incorrect email/phone or password.");
    }
    if (user.status !== "active") {
      return failure(res, HTTP_STATUS.FORBIDDEN, "This account is inactive.");
    }
    await user.update({ last_login_at: new Date() });
    const isSubscribed = await refreshUserSubscriptionFlag(user.id);
    user.setDataValue("is_subscribed", isSubscribed);
    logger.info("Login push subscription status synchronized", {
      eventType: "push_subscription",
      isSubscribed,
    });
    const tokens = createAuthTokens(user);
    return success(res, HTTP_STATUS.OK, "Authentication successful.", { ...tokens, user: publicUser(user) });
  } catch (error) { return next(error); }
}

export async function refresh(req, res, next) {
  let payload;
  try {
    payload = verifyRefreshToken(req.body.refreshToken);
  } catch (error) {
    if (error?.name === "TokenExpiredError" || error?.name === "JsonWebTokenError") {
      return failure(res, HTTP_STATUS.UNAUTHORIZED, "Invalid or expired refresh token.");
    }
    return next(error);
  }
  if (payload.tokenType !== "refresh" || !payload.sub) {
    return failure(res, HTTP_STATUS.UNAUTHORIZED, "Invalid or expired refresh token.");
  }

  try {
    const user = await User.findByPk(payload.sub);
    if (!user || user.status !== "active") {
      return failure(res, HTTP_STATUS.UNAUTHORIZED, "Invalid or inactive account.");
    }
    const tokens = createAuthTokens(user);
    return success(res, HTTP_STATUS.OK, "Access token refreshed.", tokens);
  } catch (error) {
    return next(error);
  }
}

export async function logout(req, res) {
  return success(res, HTTP_STATUS.OK, "Logout successful.", {});
}

export async function forgotPassword(req, res) {
  const generic = "If an account exists for this email, password reset instructions have been sent.";
  const email = req.body?.email?.toLowerCase();
  if (!email) return failure(res, HTTP_STATUS.BAD_REQUEST, "email is required.");
  const user = await User.findOne({ where: { email } });
  const data = process.env.NODE_ENV === "production" || !user
    ? {}
    : { resetToken: jwt.sign({ sub: String(user.id), purpose: "password_reset" }, process.env.JWT_ACCESS_SECRET, { expiresIn: "30m" }) };
  return success(res, HTTP_STATUS.OK, generic, data);
}

export async function getUsers(req, res, next) {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const search = String(req.query.search || "").trim();
    const where = search ? {
      [Op.or]: [
        { first_name: { [Op.iLike]: `%${search}%` } },
        { last_name: { [Op.iLike]: `%${search}%` } },
        { email: { [Op.iLike]: `%${search}%` } },
        { phone_number: { [Op.iLike]: `%${search}%` } },
      ],
    } : {};
    const result = await User.findAndCountAll({
      where,
      offset: (page - 1) * limit,
      limit,
      order: [["created_at", "DESC"]],
      attributes: { exclude: ["password_hash"] },
    });
    return success(res, HTTP_STATUS.OK, "Users retrieved.", {
      users: result.rows,
      pagination: { page, limit, total: result.count, pages: Math.ceil(result.count / limit) },
    });
  } catch (error) { return next(error); }
}

export async function getUser(req, res, next) {
  try {
    const user = await User.findByPk(req.params.id, { attributes: { exclude: ["password_hash"] } });
    if (!user) return failure(res, HTTP_STATUS.NOT_FOUND, "User not found.");
    return success(res, HTTP_STATUS.OK, "User retrieved.", user);
  } catch (error) { return next(error); }
}

export async function updateUser(req, res, next) {
  try {
    const user = await User.findByPk(req.params.id);
    if (!user) return failure(res, HTTP_STATUS.NOT_FOUND, "User not found.");
    const allowed = ["first_name","last_name","email","phone_number","status","role","is_verified","profile_picture_url"];
    const values = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowed.includes(key)));
    if (values.password) values.password_hash = await bcrypt.hash(values.password, 12);
    const previous = user.toJSON();
    await user.update(values);
    const changedFields = Object.keys(values).filter((key) => JSON.stringify(previous[key] ?? null) !== JSON.stringify(values[key] ?? null));
    if (changedFields.length) {
      await publishRecordAction({
        req,
        module: "users",
        moduleLabel: "User",
        entityLabel: "user account",
        action: changedFields.includes("role") ? "role_updated" : "updated",
        record: user,
        actionUrl: "/admin/staff",
        details: { changed_fields: changedFields },
      });
    }
    return success(res, HTTP_STATUS.OK, "User updated.", publicUser(user));
  } catch (error) { return next(error); }
}
