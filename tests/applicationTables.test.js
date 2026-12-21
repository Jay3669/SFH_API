import test from "node:test";
import assert from "node:assert/strict";
import { APPLICATION_TABLES, APPLICATION_TABLE_SET } from "../src/config/applicationTables.js";

test("the approved application schema includes the draft table within its 31-table cap", () => {
  assert.equal(APPLICATION_TABLES.length, 31);
  assert.equal(APPLICATION_TABLE_SET.size, APPLICATION_TABLES.length);
  assert.ok(APPLICATION_TABLE_SET.has("staff_onboarding_drafts"));
});
