import test from "node:test";
import assert from "node:assert/strict";
import { APPLICATION_TABLES, APPLICATION_TABLE_SET } from "../src/config/applicationTables.js";

test("the approved application schema includes customer ordering, banners, and promotions", () => {
  assert.equal(APPLICATION_TABLES.length, 42);
  assert.equal(APPLICATION_TABLE_SET.size, APPLICATION_TABLES.length);
  assert.ok(APPLICATION_TABLE_SET.has("staff_onboarding_drafts"));
  assert.ok(APPLICATION_TABLE_SET.has("stock_item_branches"));
  assert.ok(APPLICATION_TABLE_SET.has("home_banners"));
  assert.ok(APPLICATION_TABLE_SET.has("promotional_campaigns"));
  assert.ok(APPLICATION_TABLE_SET.has("campaign_redemptions"));
  assert.ok(APPLICATION_TABLE_SET.has("customer_membership_history"));
});
