import test from "node:test";
import assert from "node:assert/strict";
import { up as migrateGlobalMenuCategories } from "../migrations/202612240004_global_menu_categories.js";

test("menu category migration merges branch duplicates and makes menu categories global", async () => {
  let migrationSql = "";
  await migrateGlobalMenuCategories({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /PARTITION BY lower\(name\)/);
  assert.match(migrationSql, /branch_id IS NULL/);
  assert.match(migrationSql, /UPDATE .*menu_items/s);
  assert.match(migrationSql, /UPDATE .*stock_items/s);
  assert.match(migrationSql, /UPDATE .*expenses/s);
  assert.match(migrationSql, /SET branch_id = NULL/);
  assert.match(migrationSql, /DELETE FROM .*categories/s);
});
