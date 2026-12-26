import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { sequelize } from "../src/config/database.js";
import { deleteExpiredCustomerCartItems } from "../src/services/customerCartCleanup.js";

test("customer cart cleanup removes only expired items for the requested user", async () => {
  let statement;
  let replacements;
  const query = mock.method(sequelize, "query", async (sql, options) => {
    statement = sql;
    replacements = options.replacements;
    return [{ user_id: "7" }];
  });

  try {
    assert.equal(await deleteExpiredCustomerCartItems("7"), 1);
    assert.match(statement, /date_trunc\('day', now\(\) AT TIME ZONE 'Asia\/Kolkata'\)/);
    assert.match(statement, /AND user_id = :userId/);
    assert.deepEqual(replacements, { userId: "7" });
  } finally {
    query.mock.restore();
  }
});

test("scheduled cart cleanup removes expired items for all users", async () => {
  let statement;
  let replacements;
  const query = mock.method(sequelize, "query", async (sql, options) => {
    statement = sql;
    replacements = options.replacements;
    return [];
  });

  try {
    assert.equal(await deleteExpiredCustomerCartItems(), 0);
    assert.doesNotMatch(statement, /user_id = :userId/);
    assert.deepEqual(replacements, {});
  } finally {
    query.mock.restore();
  }
});
