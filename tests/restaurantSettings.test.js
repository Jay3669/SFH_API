import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { sequelize } from "../src/config/database.js";
import {
  DEFAULT_CUSTOMER_ORDERING_SETTINGS,
  getCustomerOrderingSettings,
} from "../src/services/customerOrdering.js";
import { upsertRestaurantSetting } from "../src/services/restaurantSettings.js";

test("global restaurant settings upsert against their partial unique index", async () => {
  let statement;
  let replacements;
  const query = mock.method(sequelize, "query", async (sql, options) => {
    statement = sql;
    replacements = options.replacements;
    return [];
  });

  try {
    await upsertRestaurantSetting({
      branchId: null,
      key: "customerOrdering",
      value: { minimumOrder: 0 },
      userId: 7,
    });

    assert.match(statement, /ON CONFLICT \(key\) WHERE branch_id IS NULL/);
    assert.equal(replacements.branch, null);
    assert.equal(replacements.key, "customerOrdering");
    assert.equal(replacements.value, JSON.stringify({ minimumOrder: 0 }));
    assert.equal(replacements.user, 7);
  } finally {
    query.mock.restore();
  }
});

test("branch restaurant settings retain branch-scoped upsert behavior", async () => {
  let statement;
  const query = mock.method(sequelize, "query", async (sql) => {
    statement = sql;
    return [];
  });

  try {
    await upsertRestaurantSetting({
      branchId: 3,
      key: "billing",
      value: { invoicePrefix: "SFH" },
      userId: 7,
    });

    assert.match(statement, /ON CONFLICT\(branch_id, key\)/);
  } finally {
    query.mock.restore();
  }
});

test("customer ordering reads the latest global settings row", async () => {
  let statement;
  const query = mock.method(sequelize, "query", async (sql) => {
    statement = sql;
    return [{ value: DEFAULT_CUSTOMER_ORDERING_SETTINGS }];
  });

  try {
    await getCustomerOrderingSettings();
    assert.match(statement, /ORDER BY updated_at DESC, id DESC\s+LIMIT 1/);
  } finally {
    query.mock.restore();
  }
});
