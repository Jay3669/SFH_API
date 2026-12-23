import test from "node:test";
import assert from "node:assert/strict";
import { Notification } from "../src/models/index.js";

test("notification model matches the notifications table timestamp columns", () => {
  assert.equal(Notification.options.timestamps, false);
  assert.ok(Notification.rawAttributes.created_at);
  assert.ok(Notification.rawAttributes.last_hourly_reminder_at);
  assert.equal(Notification.rawAttributes.updatedAt, undefined);
});
