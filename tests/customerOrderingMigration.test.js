import test from "node:test";
import assert from "node:assert/strict";
import { up as addCustomerOrdering } from "../migrations/202612250004_customer_ordering.js";

test("customer ordering migration adds private order links, addresses, and manual payment proofs", async () => {
  let migrationSql = "";
  await addCustomerOrdering({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS customer_user_id BIGINT REFERENCES/);
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS .*"customer_addresses"/);
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS .*"customer_payment_proofs"/);
  assert.match(migrationSql, /PENDING_VERIFICATION/);
  assert.match(migrationSql, /customer_user_id, idempotency_key/);
});

test("customer cart migration isolates items by user and constrains quantities", async () => {
  let migrationSql = "";
  const { up } = await import("../migrations/202612250005_customer_cart.js");
  await up({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS .*"customer_cart_items"/);
  assert.match(migrationSql, /PRIMARY KEY \(user_id, menu_item_id\)/);
  assert.match(migrationSql, /quantity BETWEEN 1 AND 50/);
});
