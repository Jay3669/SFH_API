import test from "node:test";
import assert from "node:assert/strict";
import { up as migrateCategoryUniqueness } from "../migrations/202612240002_category_type_scoped_uniqueness.js";

test("category uniqueness is scoped by branch and category type", async () => {
  let migrationSql = "";
  await migrateCategoryUniqueness({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /DROP CONSTRAINT/);
  assert.match(migrationSql, /category_type, lower\(name\)/);
  assert.match(migrationSql, /branch_id, category_type, lower\(name\)/);
  assert.match(migrationSql, /WHERE branch_id IS NULL/);
  assert.match(migrationSql, /WHERE branch_id IS NOT NULL/);
});
