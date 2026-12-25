import test from "node:test";
import assert from "node:assert/strict";
import { up as repairStockItemImageUrl } from "../migrations/202612250002_repair_stock_item_image_url.js";

test("stock item image URL repair adds the missing column idempotently", async () => {
  let migrationSql = "";
  await repairStockItemImageUrl({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /ALTER TABLE .+"stock_items"/);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS image_url VARCHAR\(2048\)/);
});
