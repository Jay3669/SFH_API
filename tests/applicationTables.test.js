import test from "node:test";
import assert from "node:assert/strict";
import { APPLICATION_TABLES, APPLICATION_TABLE_SET } from "../src/config/applicationTables.js";

test("the approved application schema includes stock branch assignments within its 32-table cap", () => {
  assert.equal(APPLICATION_TABLES.length, 32);
  assert.equal(APPLICATION_TABLE_SET.size, APPLICATION_TABLES.length);
  assert.ok(APPLICATION_TABLE_SET.has("staff_onboarding_drafts"));
  assert.ok(APPLICATION_TABLE_SET.has("stock_item_branches"));
});
