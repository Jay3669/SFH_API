import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { Notification } from "../models/index.js";
import {
  getVapidPublicKey,
  getPushSubscriptionStatus,
  revokePushSubscription,
  savePushSubscription,
} from "../services/notificationService.js";

export function vapidPublicKey(req, res) {
  const publicKey = getVapidPublicKey();
  if (!publicKey) {
    return failure(res, HTTP_STATUS.SERVICE_UNAVAILABLE, "Browser push notifications are not configured.");
  }
  return success(res, HTTP_STATUS.OK, "VAPID public key retrieved.", { publicKey });
}

export async function subscribe(req, res, next) {
  try {
    await savePushSubscription(req.user.id, req.body);
    return success(res, HTTP_STATUS.CREATED, "Push subscription saved.", {});
  } catch (error) { return next(error); }
}

export async function subscriptionStatus(req, res, next) {
  try {
    const data = await getPushSubscriptionStatus(req.user.id, req.body?.endpoint);
    return success(res, HTTP_STATUS.OK, "Push subscription status retrieved.", data);
  } catch (error) { return next(error); }
}

export async function unsubscribe(req, res, next) {
  try {
    await revokePushSubscription(req.user.id, req.body?.endpoint);
    return success(res, HTTP_STATUS.OK, "Push subscription revoked.", {});
  } catch (error) { return next(error); }
}

export async function listNotifications(req, res, next) {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const where = { recipient_user_id: req.user.id };
    const [result, unreadCount] = await Promise.all([
      Notification.findAndCountAll({
        where,
        ...(req.user.role === "Customer" ? {
          attributes: ["id", "type", "title", "body", "data", "severity", "is_read", "read_at", "created_at"],
        } : {}),
        order: [["created_at","DESC"]],
        limit,
        offset: (page - 1) * limit,
      }),
      Notification.count({ where: { ...where, is_read: false } }),
    ]);
    return success(res, HTTP_STATUS.OK, "Notifications retrieved.", {
      notifications: result.rows,
      unreadCount,
      pagination: { page, limit, total: result.count, pages: Math.ceil(result.count / limit) },
    });
  } catch (error) { return next(error); }
}
