import crypto from "node:crypto";
import * as webpush from "web-push";
import { QueryTypes, Op } from "sequelize";
import { sequelize } from "../config/database.js";
import { Notification } from "../models/index.js";
import { decryptPushSecret, encryptPushSecret, isEncryptedPushSecret } from "../utils/pushCrypto.js";
import { logger, logApplicationError, logDatabaseError } from "../utils/logger.js";

const DEFAULT_RECIPIENT_ROLES = ["Admin", "Manager"];
const MAX_PUSH_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [150, 450];
const HOURLY_REMINDER_POLL_INTERVAL_MS = 60 * 1000;

function logNotificationFailure(context, error) {
  if (error?.name?.startsWith("Sequelize") || error?.original?.code || error?.parent?.code) {
    logDatabaseError(error, { operation: "notification_service", context });
    return;
  }
  logApplicationError(error, { operation: "notification_service", context });
}

function hashKey(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function actorName(actor) {
  const name = [actor?.first_name, actor?.last_name].filter(Boolean).join(" ").trim();
  return name || "A user";
}

function withActionUrl(data, actionUrl) {
  return {
    ...data,
    ...(actionUrl ? { action_url: actionUrl } : {}),
  };
}

async function findRecipients({ branchId, actorUserId, roles }) {
  const branchFilter = branchId
    ? "AND (u.role = 'Admin' OR ura.branch_id = :branchId)"
    : "AND (u.role IN (:roles) OR ura.branch_id IS NULL)";
  const actorFilter = actorUserId ? "AND u.id <> :actorUserId" : "";
  const replacements = { roles };
  if (branchId) replacements.branchId = branchId;
  if (actorUserId) replacements.actorUserId = actorUserId;

  return sequelize.query(
    `SELECT DISTINCT u.id
       FROM users u
       LEFT JOIN user_role_assignments ura
         ON ura.user_id = u.id
        AND ura.is_active = true
        AND ura.effective_from <= CURRENT_DATE
        AND (ura.effective_to IS NULL OR ura.effective_to >= CURRENT_DATE)
       LEFT JOIN roles r ON r.id = ura.role_id AND r.is_active = true
      WHERE u.status = 'active'
        AND (u.role IN (:roles) OR r.name IN (:roles))
        ${branchFilter}
        ${actorFilter}`,
    { replacements, type: QueryTypes.SELECT },
  );
}

function normalizeNotification(notification) {
  const occurredAt = notification.occurredAt || new Date().toISOString();
  return {
    ...notification,
    data: {
      ...withActionUrl(notification.data || {}, notification.actionUrl),
      module: notification.module,
      entity_id: notification.entityId == null ? null : String(notification.entityId),
      actor_user_id: notification.actorUserId == null ? null : String(notification.actorUserId),
      actor_name: notification.actorName || "System",
      occurred_at: occurredAt,
    },
    dedupeKey: notification.dedupeKey || hashKey([
      notification.type,
      notification.branchId || "",
      notification.entityId || "",
      occurredAt,
    ].join(":")),
  };
}

export async function refreshUserSubscriptionFlag(userId, transaction) {
  const [row] = await sequelize.query(
    `WITH expired_subscriptions AS (
       UPDATE push_subscriptions
          SET revoked_at = now(), updated_at = now()
        WHERE user_id = :userId
          AND revoked_at IS NULL
          AND expires_at <= now()
        RETURNING id
     )
     UPDATE users
        SET is_subscribed = EXISTS (
          SELECT 1 FROM push_subscriptions
           WHERE user_id = :userId
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > now())
        )
      WHERE id = :userId
      RETURNING is_subscribed,
                (SELECT COUNT(*)::int FROM expired_subscriptions) AS expired_count`,
    { replacements: { userId }, transaction, type: QueryTypes.SELECT },
  );

  if (Number(row?.expired_count) > 0) {
    logger.warn("Expired push subscriptions were deactivated", {
      eventType: "push_subscription",
      expiredCount: Number(row.expired_count),
    });
  }
  return row?.is_subscribed === true;
}

function getVapidConfiguration() {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;

  try {
    const publicBytes = Buffer.from(publicKey, "base64url");
    const privateBytes = Buffer.from(privateKey, "base64url");
    if (publicBytes.length !== 65 || privateBytes.length !== 32 || publicBytes[0] !== 4) {
      throw new Error("VAPID key pair has an invalid format.");
    }
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(privateBytes);
    if (!ecdh.getPublicKey().equals(publicBytes)) {
      throw new Error("VAPID public and private keys do not match.");
    }
    webpush.setVapidDetails(subject, publicKey, privateKey);
  } catch (error) {
    logApplicationError(error, { operation: "vapid_configuration" });
    return null;
  }

  return { publicKey, privateKey, subject };
}

export function getVapidPublicKey() {
  return getVapidConfiguration()?.publicKey || null;
}

function logPushDelivery(level, message, context) {
  logger.log(level, message, { eventType: "push_delivery", ...context });
}

async function markPushState(notificationId, state, attempts = 0) {
  await Notification.update({
    push_delivery_state: state,
    push_attempts: attempts,
    last_push_attempt_at: attempts ? new Date() : null,
  }, { where: { id: notificationId } });
}

async function decryptSubscription(row) {
  const endpointBuffer = Buffer.isBuffer(row.endpoint_ciphertext)
    ? row.endpoint_ciphertext
    : Buffer.from(row.endpoint_ciphertext);
  const authBuffer = Buffer.isBuffer(row.auth_secret_ciphertext)
    ? row.auth_secret_ciphertext
    : Buffer.from(row.auth_secret_ciphertext);
  const endpoint = decryptPushSecret(endpointBuffer);
  const auth = decryptPushSecret(authBuffer);

  if (!isEncryptedPushSecret(endpointBuffer) || !isEncryptedPushSecret(authBuffer)) {
    await sequelize.query(
      `UPDATE push_subscriptions
          SET endpoint_ciphertext = :endpoint,
              auth_secret_ciphertext = :auth,
              updated_at = now()
        WHERE id = :id`,
      {
        replacements: {
          endpoint: encryptPushSecret(endpoint),
          auth: encryptPushSecret(auth),
          id: row.id,
        },
      },
    );
  }

  return {
    endpoint,
    expirationTime: row.expires_at ? new Date(row.expires_at).getTime() : null,
    keys: { p256dh: row.p256dh_key, auth },
  };
}

async function sendToSubscription(notification, row, isReminder) {
  const subscription = await decryptSubscription(row);
  const payload = JSON.stringify({
    title: notification.title,
    body: notification.body,
    tag: `notification-${notification.id}`,
    icon: "/favicon.svg",
    data: {
      ...notification.data,
      notification_id: String(notification.id),
      ...(isReminder ? { is_reminder: true } : {}),
    },
  });

  for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt += 1) {
    try {
      const response = await webpush.sendNotification(subscription, payload, {
        TTL: 60 * 60 * 24,
        urgency: notification.severity === "critical" ? "high" : "normal",
      });
      await sequelize.query(
        "UPDATE push_subscriptions SET last_success_at = now(), updated_at = now() WHERE id = :id",
        { replacements: { id: row.id } },
      );
      logPushDelivery("info", "Web Push delivery succeeded", {
        notificationId: String(notification.id),
        recipientUserId: String(row.user_id),
        subscriptionId: String(row.id),
        attempt,
        providerStatusCode: Number(response?.statusCode) || 201,
      });
      return { delivered: true, attempts: attempt };
    } catch (error) {
      const statusCode = Number(error?.statusCode);
      if (statusCode === 404 || statusCode === 410) {
        logPushDelivery("warn", "Web Push provider rejected an expired subscription", {
          notificationId: String(notification.id),
          recipientUserId: String(row.user_id),
          subscriptionId: String(row.id),
          providerStatusCode: statusCode,
        });
        await sequelize.query(
          "UPDATE push_subscriptions SET revoked_at = now(), updated_at = now() WHERE id = :id AND revoked_at IS NULL",
          { replacements: { id: row.id } },
        );
        await refreshUserSubscriptionFlag(row.user_id);
        return { delivered: false, attempts: attempt, expired: true };
      }
      const retryable = !Number.isFinite(statusCode) || statusCode === 429 || statusCode >= 500;
      if (retryable && attempt < MAX_PUSH_ATTEMPTS) {
        logPushDelivery("warn", "Web Push delivery will be retried", {
          notificationId: String(notification.id),
          recipientUserId: String(row.user_id),
          subscriptionId: String(row.id),
          attempt,
          providerStatusCode: Number.isFinite(statusCode) ? statusCode : null,
        });
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt - 1]));
      } else {
        logApplicationError(error, {
          operation: "web_push_delivery",
          notificationId: String(notification.id),
          recipientUserId: String(row.user_id),
          subscriptionId: String(row.id),
          attempt,
          providerStatusCode: Number.isFinite(statusCode) ? statusCode : null,
        });
        return { delivered: false, attempts: attempt };
      }
    }
  }
  return { delivered: false, attempts: MAX_PUSH_ATTEMPTS };
}

async function deliverPush(notification, { isReminder = false } = {}) {
  const configuration = getVapidConfiguration();
  if (!configuration) {
    await markPushState(notification.id, "not_configured");
    logPushDelivery("warn", "Push delivery skipped because VAPID is not configured", {
      notificationId: String(notification.id),
    });
    return;
  }

  const subscriptions = await sequelize.query(
    `SELECT id, user_id, endpoint_ciphertext, p256dh_key, auth_secret_ciphertext, expires_at
       FROM push_subscriptions
      WHERE user_id = :userId
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())`,
    { replacements: { userId: notification.recipient_user_id }, type: QueryTypes.SELECT },
  );
  if (!subscriptions.length) {
    await markPushState(notification.id, "no_subscription");
    logPushDelivery("info", "Push delivery skipped because the recipient has no active subscription", {
      notificationId: String(notification.id),
      recipientUserId: String(notification.recipient_user_id),
    });
    return;
  }

  const results = await Promise.all(subscriptions.map((row) => sendToSubscription(notification, row, isReminder)));
  const delivered = results.some((result) => result.delivered);
  const attempts = results.reduce((maximum, result) => Math.max(maximum, result.attempts), 0);
  await markPushState(notification.id, delivered ? "delivered" : "failed", attempts);
}

export async function runHourlyNotificationReminders() {
  const notifications = await sequelize.query(
    `WITH due_notifications AS (
       SELECT n.id
         FROM notifications n
        WHERE n.resolved_at IS NULL
          AND n.type IN (
            'stock_low_stock',
            'stock_out_of_stock',
            'production_plates_low',
            'production_plates_critical',
            'production_insufficient_for_demand'
          )
          AND n.created_at <= now() - INTERVAL '1 hour'
          AND (
            n.last_hourly_reminder_at IS NULL
            OR n.last_hourly_reminder_at <= now() - INTERVAL '1 hour'
          )
          AND EXISTS (
            SELECT 1
              FROM push_subscriptions ps
             WHERE ps.user_id = n.recipient_user_id
               AND ps.revoked_at IS NULL
               AND (ps.expires_at IS NULL OR ps.expires_at > now())
          )
        ORDER BY n.created_at
        LIMIT 100
        FOR UPDATE SKIP LOCKED
     )
     UPDATE notifications n
        SET last_hourly_reminder_at = now(),
            is_read = false,
            read_at = NULL
       FROM due_notifications due
      WHERE n.id = due.id
      RETURNING n.*`,
    { type: QueryTypes.SELECT },
  );

  await Promise.all(notifications.map((notification) => deliverPush(notification, { isReminder: true })));
  return notifications.length;
}

export function startHourlyNotificationReminderScheduler() {
  let running = false;
  const runReminders = async () => {
    if (running) return;
    running = true;
    try {
      const count = await runHourlyNotificationReminders();
      if (count > 0) {
        logger.info("Hourly reminders processed for unresolved alerts", {
          eventType: "push_delivery",
          count,
        });
      }
    } catch (error) {
      logNotificationFailure("hourly notification reminder scan failed", error);
    } finally {
      running = false;
    }
  };

  void runReminders();
  return setInterval(runReminders, HOURLY_REMINDER_POLL_INTERVAL_MS);
}

export async function publishBusinessEvent(event) {
  try {
    const notification = normalizeNotification(event);
    const recipientRoles = event.recipientRoles || DEFAULT_RECIPIENT_ROLES;
    const recipients = await findRecipients({
      branchId: event.branchId,
      actorUserId: event.excludeActor === false ? null : event.actorUserId,
      roles: recipientRoles,
    });
    const created = [];

    for (const recipient of recipients) {
      try {
        const row = await Notification.create({
          branch_id: event.branchId || null,
          recipient_user_id: recipient.id,
          created_at: new Date(),
          type: notification.type,
          title: notification.title,
          body: notification.body,
          data: notification.data,
          severity: notification.severity || "info",
          dedupe_key: notification.dedupeKey,
          push_delivery_state: "pending",
        });
        created.push(row);
      } catch (error) {
        if (error?.original?.constraint === "uq_notifications_recipient_dedupe_open") continue;
        throw error;
      }
    }

    for (const row of created) {
      void deliverPush(row).catch((error) => {
        logNotificationFailure(`delivery setup failed for notification ${row.id}`, error);
        void markPushState(row.id, "failed").catch((updateError) => {
          logNotificationFailure(`could not record delivery failure for notification ${row.id}`, updateError);
        });
      });
    }
    return created;
  } catch (error) {
    logNotificationFailure(`could not publish ${event?.type || "business"} event`, error);
    return [];
  }
}

export async function publishCustomerOrderNotification({
  userId,
  branchId,
  orderId,
  orderNumber,
  orderStatus,
  paymentStatus,
}) {
  try {
    const notification = await Notification.create({
      branch_id: branchId,
      recipient_user_id: userId,
      created_at: new Date(),
      type: "customer_order_status",
      title: `Order ${orderNumber} updated`,
      body: `Your order is ${String(orderStatus).toLowerCase().replaceAll("_", " ")}.`,
      data: {
        order_id: String(orderId),
        order_status: orderStatus,
        payment_status: paymentStatus,
        action_url: `/customer/orders/${encodeURIComponent(String(orderId))}`,
      },
      severity: "info",
      dedupe_key: hashKey(`customer-order:${orderId}:${orderStatus}:${paymentStatus}:${Date.now()}`),
      push_delivery_state: "pending",
    });
    void deliverPush(notification).catch((error) => {
      logNotificationFailure(`customer order notification delivery failed for ${notification.id}`, error);
      void markPushState(notification.id, "failed").catch((updateError) => {
        logNotificationFailure(`could not record customer notification failure for ${notification.id}`, updateError);
      });
    });
    return notification;
  } catch (error) {
    logNotificationFailure(`could not publish customer order update for ${orderId}`, error);
    return null;
  }
}

export async function publishRecordAction({
  req,
  module,
  moduleLabel,
  entityLabel,
  action,
  record,
  branchId = record?.branch_id,
  actionUrl,
  details = {},
  description,
  severity = "info",
  dedupeKey,
}) {
  const actor = req?.user;
  const actorLabel = actorName(actor);
  const recordLabel = record?.name || record?.reference || record?.order_number || record?.id || entityLabel;
  const timestamp = record?.updated_at || record?.created_at || new Date().toISOString();
  const identity = record?.idempotency_key || record?.id || recordLabel;
  const actionText = String(action).replaceAll("_", " ");
  const entityKey = String(entityLabel).toLowerCase().replace(/[^a-z0-9]+/g, "_");

  return publishBusinessEvent({
    type: `${module}_${entityKey}_${action}`.slice(0, 64),
    module,
    title: `${moduleLabel} ${actionText}`,
    body: `${actorLabel} ${actionText} ${entityLabel} "${recordLabel}".${description ? ` ${description}` : ""}`,
    branchId,
    actorUserId: actor?.id,
    actorName: actorLabel,
    entityId: record?.id,
    actionUrl,
    data: details,
    occurredAt: timestamp,
    dedupeKey: dedupeKey ? hashKey(dedupeKey) : hashKey(`${module}:${action}:${identity}:${timestamp}`),
    severity,
  });
}

export async function evaluateStockAlert(item, actor) {
  try {
    const id = String(item.id);
    const branchId = item.branch_id == null ? null : String(item.branch_id);
    if (!branchId) return;
    const lowKey = hashKey(`stock-alert:low:${id}:${branchId}`);
    const outKey = hashKey(`stock-alert:out:${id}:${branchId}`);
    const legacyLowKey = hashKey(`stock-alert:low:${id}`);
    const legacyOutKey = hashKey(`stock-alert:out:${id}`);
    const available = Number(item.available_balance || 0);
    const threshold = Number(item.reorder_level || 0);
    const condition = !item.is_active
      ? null
      : available <= 0
        ? "out"
        : threshold > 0 && available <= threshold
          ? "low"
          : null;

    if (!condition) {
      await Notification.update({ resolved_at: new Date() }, {
        where: {
          branch_id: branchId,
          dedupe_key: { [Op.in]: [lowKey, outKey, legacyLowKey, legacyOutKey] },
          resolved_at: null,
        },
      });
      return;
    }

    const resolvedKey = condition === "out" ? lowKey : outKey;
    await Notification.update({ resolved_at: new Date() }, {
      where: {
        branch_id: branchId,
        dedupe_key: { [Op.in]: [resolvedKey, condition === "out" ? legacyLowKey : legacyOutKey] },
        resolved_at: null,
      },
    });
    const isOut = condition === "out";
    const itemName = item.name || `Stock item ${id}`;
    await publishBusinessEvent({
      type: isOut ? "stock_out_of_stock" : "stock_low_stock",
      module: "inventory",
      title: isOut ? "Stock item is out of stock" : "Stock is running low",
      body: `${itemName} has ${available} remaining; the reorder level is ${threshold}.`,
      branchId,
      actorUserId: actor?.id,
      actorName: actorName(actor),
      entityId: item.id,
      actionUrl: `/admin/stock?branchId=${encodeURIComponent(branchId)}&stockItemId=${encodeURIComponent(item.id)}`,
      data: { available_balance: available, reorder_level: threshold, condition },
      dedupeKey: isOut ? outKey : lowKey,
      severity: isOut ? "critical" : "warning",
      excludeActor: false,
    });
  } catch (error) {
    logNotificationFailure(`could not evaluate stock alert for item ${item?.id || "unknown"}`, error);
  }
}

export async function resolveStockAlertsForBranches(stockItemId, branchIds) {
  const id = String(stockItemId);
  for (const branchId of branchIds) {
    const branch = String(branchId);
    await Notification.update({ resolved_at: new Date() }, {
      where: {
        branch_id: branch,
        dedupe_key: {
          [Op.in]: [
            hashKey(`stock-alert:low:${id}:${branch}`),
            hashKey(`stock-alert:out:${id}:${branch}`),
            hashKey(`stock-alert:low:${id}`),
            hashKey(`stock-alert:out:${id}`),
          ],
        },
        resolved_at: null,
      },
    });
  }
}

export async function evaluatePlateAvailability({ branchId, menuItemId, actor }) {
  if (!branchId || !menuItemId) return;
  try {
    const [branch] = await sequelize.query(
      "SELECT timezone FROM branches WHERE id = :branchId",
      { replacements: { branchId }, type: QueryTypes.SELECT },
    );
    if (!branch) return;

    const settings = await sequelize.query(
      `SELECT key, value
         FROM restaurant_settings
        WHERE key IN ('minimum_plate_count', 'critical_plate_count')
          AND (branch_id = :branchId OR branch_id IS NULL)
        ORDER BY branch_id NULLS LAST`,
      { replacements: { branchId }, type: QueryTypes.SELECT },
    );
    const settingNumber = (key) => {
      const value = settings.find((setting) => setting.key === key)?.value;
      const candidate = value && typeof value === "object" && !Array.isArray(value) ? value.value : value;
      const number = Number(candidate);
      return Number.isFinite(number) && number >= 0 ? number : null;
    };
    const minimum = settingNumber("minimum_plate_count");
    const critical = settingNumber("critical_plate_count");

    const [availability] = await sequelize.query(
      `SELECT
         (SELECT COALESCE(SUM(pr.actual_yield), 0)
            FROM production_records pr
            JOIN production_days pd ON pd.id = pr.production_day_id
           WHERE pr.branch_id = :branchId
             AND pr.menu_item_id = :menuItemId
             AND pd.business_date = (now() AT TIME ZONE :timezone)::date
             AND pr.status <> 'cancelled') AS produced,
         (SELECT COUNT(*)::int
            FROM production_records pr
            JOIN production_days pd ON pd.id = pr.production_day_id
           WHERE pr.branch_id = :branchId
             AND pr.menu_item_id = :menuItemId
             AND pd.business_date = (now() AT TIME ZONE :timezone)::date
             AND pr.status <> 'cancelled'
             AND pr.actual_yield IS NULL) AS incomplete_records,
         (SELECT COALESCE(SUM(oi.quantity), 0)
            FROM order_items oi
            JOIN orders o ON o.id = oi.order_id
           WHERE oi.branch_id = :branchId
             AND oi.menu_item_id = :menuItemId
             AND o.status NOT IN ('cancelled', 'void')
             AND (o.created_at AT TIME ZONE :timezone)::date = (now() AT TIME ZONE :timezone)::date) AS ordered`,
      { replacements: { branchId, menuItemId, timezone: branch.timezone }, type: QueryTypes.SELECT },
    );
    if (Number(availability?.incomplete_records || 0) > 0) return;
    const produced = Number(availability?.produced || 0);
    const ordered = Number(availability?.ordered || 0);
    const available = Math.max(0, produced - ordered);
    const shortage = Math.max(0, ordered - produced);
    const dateResult = await sequelize.query(
      "SELECT (now() AT TIME ZONE :timezone)::date::text AS business_date",
      { replacements: { timezone: branch.timezone }, type: QueryTypes.SELECT },
    );
    const businessDate = dateResult[0]?.business_date;
    const menuItems = await sequelize.query(
      "SELECT name FROM menu_items WHERE id = :menuItemId",
      { replacements: { menuItemId }, type: QueryTypes.SELECT },
    );
    const menuName = menuItems[0]?.name || `Menu item ${menuItemId}`;
    const condition = critical !== null && available <= critical
      ? "critical"
      : minimum !== null && available <= minimum
        ? "low"
        : null;
    const alertKeys = [
      hashKey(`plates:${branchId}:${menuItemId}:${businessDate}:low`),
      hashKey(`plates:${branchId}:${menuItemId}:${businessDate}:critical`),
      hashKey(`plates:${branchId}:${menuItemId}:${businessDate}:shortage`),
    ];
    const dedupeFor = (kind) => hashKey(`plates:${branchId}:${menuItemId}:${businessDate}:${kind}`);

    if (!condition) {
      await Notification.update({ resolved_at: new Date() }, {
        where: { dedupe_key: { [Op.in]: alertKeys.slice(0, 2) }, resolved_at: null },
      });
    } else {
      const oppositeKey = condition === "critical" ? alertKeys[0] : alertKeys[1];
      await Notification.update({ resolved_at: new Date() }, {
        where: { dedupe_key: oppositeKey, resolved_at: null },
      });
      await publishBusinessEvent({
        type: condition === "critical" ? "production_plates_critical" : "production_plates_low",
        module: "production",
        title: condition === "critical" ? "Critical plate count" : "Plate count is low",
        body: `${menuName} has ${available} available plates; the configured minimum is ${minimum ?? "not set"}.`,
        branchId,
        actorUserId: actor?.id,
        actorName: actorName(actor),
        entityId: menuItemId,
        actionUrl: `/admin/production?branchId=${encodeURIComponent(branchId)}&menuItemId=${encodeURIComponent(menuItemId)}`,
        data: { available_plates: available, produced, ordered, minimum, critical, business_date: businessDate },
        dedupeKey: dedupeFor(condition),
        severity: condition === "critical" ? "critical" : "warning",
        excludeActor: false,
      });
    }

    if (shortage > 0) {
      await publishBusinessEvent({
        type: "production_insufficient_for_demand",
        module: "production",
        title: "Production is below demand",
        body: `${menuName} has an estimated shortfall of ${shortage} plates for today's orders.`,
        branchId,
        actorUserId: actor?.id,
        actorName: actorName(actor),
        entityId: menuItemId,
        actionUrl: `/admin/production?branchId=${encodeURIComponent(branchId)}&menuItemId=${encodeURIComponent(menuItemId)}`,
        data: { available_plates: available, produced, ordered, shortage, business_date: businessDate },
        dedupeKey: dedupeFor("shortage"),
        severity: "critical",
        excludeActor: false,
      });
    } else {
      await Notification.update({ resolved_at: new Date() }, {
        where: { dedupe_key: alertKeys[2], resolved_at: null },
      });
    }
  } catch (error) {
    logNotificationFailure(`could not evaluate plates for branch ${branchId}, menu item ${menuItemId}`, error);
  }
}

export async function savePushSubscription(userId, subscription) {
  const endpoint = subscription?.endpoint;
  const keys = subscription?.keys;
  const expiry = subscription?.expirationTime;
  let endpointUrl;
  try {
    endpointUrl = new URL(endpoint);
  } catch {
    endpointUrl = null;
  }
  const validKeyEncoding = (value) => typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value);
  const p256dh = validKeyEncoding(keys?.p256dh) ? Buffer.from(keys.p256dh, "base64url") : null;
  const auth = validKeyEncoding(keys?.auth) ? Buffer.from(keys.auth, "base64url") : null;
  if (
    !endpointUrl ||
    endpointUrl.protocol !== "https:" ||
    endpointUrl.username ||
    endpointUrl.password ||
    !p256dh ||
    p256dh.length !== 65 ||
    p256dh[0] !== 4 ||
    !auth ||
    auth.length !== 16 ||
    (expiry !== null && expiry !== undefined && (!Number.isFinite(expiry) || expiry <= Date.now()))
  ) {
    throw Object.assign(new Error("A valid push subscription is required."), { status: 400 });
  }

  const endpointHash = crypto.createHash("sha256").update(endpoint).digest("hex");
  const endpointCiphertext = encryptPushSecret(endpoint);
  const authSecretCiphertext = encryptPushSecret(keys.auth);
  const transaction = await sequelize.transaction();
  try {
    const previous = await sequelize.query(
      "SELECT user_id FROM push_subscriptions WHERE endpoint_hash = :endpointHash FOR UPDATE",
      { replacements: { endpointHash }, type: QueryTypes.SELECT, transaction },
    );
    await sequelize.query(
      `INSERT INTO push_subscriptions(user_id, endpoint_hash, endpoint_ciphertext, p256dh_key, auth_secret_ciphertext, expires_at, revoked_at)
       VALUES (:userId, :endpointHash, :endpointCiphertext, :p256dh, :authSecretCiphertext, :expiresAt, NULL)
       ON CONFLICT (endpoint_hash) DO UPDATE
         SET user_id = EXCLUDED.user_id,
             endpoint_ciphertext = EXCLUDED.endpoint_ciphertext,
             p256dh_key = EXCLUDED.p256dh_key,
             auth_secret_ciphertext = EXCLUDED.auth_secret_ciphertext,
             expires_at = EXCLUDED.expires_at,
             revoked_at = NULL,
             updated_at = now()`,
      {
        replacements: {
          userId,
          endpointHash,
          endpointCiphertext,
          p256dh: keys.p256dh,
          authSecretCiphertext,
          expiresAt: subscription.expirationTime ? new Date(subscription.expirationTime) : null,
        },
        transaction,
      },
    );
    await refreshUserSubscriptionFlag(userId, transaction);
    const previousUserIds = new Set(previous.map((row) => String(row.user_id)));
    previousUserIds.delete(String(userId));
    for (const previousUserId of previousUserIds) {
      await refreshUserSubscriptionFlag(previousUserId, transaction);
    }
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function getPushSubscriptionStatus(userId, endpoint) {
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    throw Object.assign(new Error("A valid push subscription endpoint is required."), { status: 400 });
  }
  const endpointHash = crypto.createHash("sha256").update(endpoint).digest("hex");
  const [subscription] = await sequelize.query(
    `SELECT id
       FROM push_subscriptions
      WHERE user_id = :userId
        AND endpoint_hash = :endpointHash
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())
      LIMIT 1`,
    { replacements: { userId, endpointHash }, type: QueryTypes.SELECT },
  );
  const [count] = await sequelize.query(
    `SELECT COUNT(*)::int AS active_count
       FROM push_subscriptions
      WHERE user_id = :userId
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  const isSubscribed = await refreshUserSubscriptionFlag(userId);
  return {
    active: Boolean(subscription),
    activeCount: count?.active_count || 0,
    isSubscribed,
  };
}

export async function revokePushSubscription(userId, endpoint) {
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    throw Object.assign(new Error("A valid push subscription endpoint is required."), { status: 400 });
  }
  const endpointHash = crypto.createHash("sha256").update(endpoint).digest("hex");
  const transaction = await sequelize.transaction();
  try {
    await sequelize.query(
      `UPDATE push_subscriptions
          SET revoked_at = now(), updated_at = now()
        WHERE user_id = :userId
          AND endpoint_hash = :endpointHash
          AND revoked_at IS NULL`,
      { replacements: { userId, endpointHash }, transaction },
    );
    await refreshUserSubscriptionFlag(userId, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}
