import test from "node:test";
import assert from "node:assert/strict";
import { up as migrateGlobalRestaurantSettings } from "../migrations/202612260002_unique_global_restaurant_settings.js";

test("global restaurant settings migration keeps the newest value and prevents duplicates", async () => {
  let migrationSql = "";
  await migrateGlobalRestaurantSettings({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /PARTITION BY branch_id, key/);
  assert.match(migrationSql, /ORDER BY updated_at DESC, id DESC/);
  assert.match(migrationSql, /ranked\.row_number > 1/);
  assert.match(migrationSql, /CREATE UNIQUE INDEX IF NOT EXISTS restaurant_settings_global_key_unique/);
  assert.match(migrationSql, /WHERE branch_id IS NULL/);
});
