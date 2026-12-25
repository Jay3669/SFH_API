import { Router } from "express";
import { authenticate } from "../middlewares/auth.js";
import {
  vapidPublicKey,
  subscribe,
  subscriptionStatus,
  unsubscribe,
  listNotifications,
} from "../controllers/notifications.js";
import { Notification } from "../models/index.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";

const router = Router();
router.get("/vapid-public-key", vapidPublicKey);
router.post("/subscribe", authenticate, subscribe);
router.post("/subscription-status", authenticate, subscriptionStatus);
router.post("/unsubscribe", authenticate, unsubscribe);
router.get("/", authenticate, listNotifications);
router.patch("/:id/read", authenticate, async (req, res, next) => {
  try {
    const notification = await Notification.findOne({ where: { id: req.params.id, recipient_user_id: req.user.id } });
    if (!notification) return failure(res, HTTP_STATUS.NOT_FOUND, "Notification not found.");
    await notification.update({ is_read: true, read_at: new Date() });
    if (req.user.role === "Customer") {
      return success(res, HTTP_STATUS.OK, "Notification marked as read.", {
        id: String(notification.id),
        type: notification.type,
        title: notification.title,
        body: notification.body,
        data: notification.data,
        severity: notification.severity,
        is_read: notification.is_read,
        read_at: notification.read_at,
        created_at: notification.created_at,
      });
    }
    return success(res, HTTP_STATUS.OK, "Notification marked as read.", notification);
  } catch (error) { return next(error); }
});
export default router;
