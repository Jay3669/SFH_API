import test from "node:test";
import assert from "node:assert/strict";
import { up as syncCategoryIdentitySequence } from "../migrations/202612240003_sync_category_identity_sequence.js";

test("category identity sequence advances past manually seeded IDs", async () => {
  let migrationSql = "";
  await syncCategoryIdentitySequence({
    sequelize: {
      query: async (sql) => {
        migrationSql = sql;
      },
    },
  }, { transaction: {} });

  assert.match(migrationSql, /pg_get_serial_sequence/);
  assert.match(migrationSql, /MAX\(id\)/);
  assert.match(migrationSql, /setval\(sequence_name::regclass, maximum_category_id, true\)/);
  assert.match(migrationSql, /NOT sequence_is_called/);
});
