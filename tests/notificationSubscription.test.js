import test, { mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sequelize } from "../src/config/database.js";
import { Notification } from "../src/models/index.js";
import { logger } from "../src/utils/logger.js";
import {
  getVapidPublicKey,
  publishBusinessEvent,
  refreshUserSubscriptionFlag,
  runHourlyNotificationReminders,
} from "../src/services/notificationService.js";

test("login subscription refresh derives the flag from active subscriptions", async () => {
  const query = mock.method(sequelize, "query", async (statement, options) => {
    assert.match(statement, /expired_subscriptions/);
    assert.match(statement, /expires_at > now\(\)/);
    assert.deepEqual(options.replacements, { userId: "7" });
    return [{ is_subscribed: true, expired_count: 0 }];
  });

  try {
    assert.equal(await refreshUserSubscriptionFlag("7"), true);
    assert.equal(query.mock.callCount(), 1);
  } finally {
    query.mock.restore();
  }
});

test("business notifications include the required creation timestamp", async () => {
  let createdValues;
  const query = mock.method(sequelize, "query", async (statement) => {
    if (statement.includes("SELECT DISTINCT u.id")) return [{ id: "7" }];
    if (statement.includes("FROM push_subscriptions")) return [];
    throw new Error("Unexpected notification test query.");
  });
  const create = mock.method(Notification, "create", async (values) => {
    createdValues = values;
    return { ...values, id: "test-notification", recipient_user_id: "7" };
  });
  const update = mock.method(Notification, "update", async () => [1]);

  try {
    const created = await publishBusinessEvent({
      type: "push_delivery_test",
      module: "test",
      title: "Test notification",
      body: "Test notification body.",
      recipientRoles: ["Admin"],
      excludeActor: false,
      dedupeKey: `push-test:${crypto.randomUUID()}`,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(created.length, 1);
    assert.ok(createdValues.created_at instanceof Date);
    assert.equal(query.mock.callCount(), 2);
    assert.equal(create.mock.callCount(), 1);
    assert.equal(update.mock.callCount(), 1);
  } finally {
    update.mock.restore();
    create.mock.restore();
    query.mock.restore();
  }
});

test("hourly reminders claim unresolved alerts once due and retain one inbox notification", async () => {
  const keyNames = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];
  const previousKeys = Object.fromEntries(keyNames.map((key) => [key, process.env[key]]));
  keyNames.forEach((key) => delete process.env[key]);

  const query = mock.method(sequelize, "query", async (statement, options) => {
    assert.match(statement, /resolved_at IS NULL/);
    assert.match(statement, /stock_low_stock/);
    assert.match(statement, /production_insufficient_for_demand/);
    assert.match(statement, /last_hourly_reminder_at <= now\(\) - INTERVAL '1 hour'/);
    assert.match(statement, /push_subscriptions/);
    assert.match(statement, /FOR UPDATE SKIP LOCKED/);
    assert.match(statement, /is_read = false/);
    assert.match(statement, /RETURNING n\.\*/);
    assert.equal(options.type, "SELECT");
    return [{
      id: "notification-1",
      recipient_user_id: "7",
      title: "Stock is running low",
      body: "Item has 2 remaining.",
      data: {},
      severity: "warning",
    }];
  });
  const update = mock.method(Notification, "update", async () => [1]);

  try {
    assert.equal(await runHourlyNotificationReminders(), 1);
    assert.equal(query.mock.callCount(), 1);
    assert.deepEqual(update.mock.calls[0].arguments[0], {
      push_delivery_state: "not_configured",
      push_attempts: 0,
      last_push_attempt_at: null,
    });
  } finally {
    update.mock.restore();
    query.mock.restore();
    keyNames.forEach((key) => {
      if (previousKeys[key] === undefined) delete process.env[key];
      else process.env[key] = previousKeys[key];
    });
  }
});

test("VAPID public key is exposed only when it matches the configured private key", () => {
  const keys = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const previousLoggerSilence = logger.silent;
  const pair = crypto.createECDH("prime256v1");
  pair.generateKeys();
  process.env.VAPID_PUBLIC_KEY = pair.getPublicKey("base64url", "uncompressed");
  process.env.VAPID_PRIVATE_KEY = pair.getPrivateKey("base64url");
  process.env.VAPID_SUBJECT = "mailto:push@example.test";

  try {
    assert.equal(getVapidPublicKey(), process.env.VAPID_PUBLIC_KEY);

    const mismatchedPair = crypto.createECDH("prime256v1");
    mismatchedPair.generateKeys();
    process.env.VAPID_PRIVATE_KEY = mismatchedPair.getPrivateKey("base64url");
    logger.silent = true;
    assert.equal(getVapidPublicKey(), null);
  } finally {
    logger.silent = previousLoggerSilence;
    keys.forEach((key) => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
});
