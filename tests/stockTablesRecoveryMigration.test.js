import test from "node:test";
import assert from "node:assert/strict";
import { up as recreateStockTables } from "../migrations/202612250003_recreate_stock_tables.js";

test("stock table recovery recreates empty tables only when dependent rows are absent", async () => {
  let migrationSql = "";
  await recreateStockTables({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS .*"stock_items"/);
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS .*"stock_item_branches"/);
  assert.match(migrationSql, /image_url VARCHAR\(2048\)/);
  assert.match(migrationSql, /dependent records remain; restore stock data from backup first/);
  assert.match(migrationSql, /REFERENCES .*"stock_item_branches"\(stock_item_id, branch_id\)/);
});
