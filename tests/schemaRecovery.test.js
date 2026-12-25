import test from "node:test";
import assert from "node:assert/strict";
import { APPLICATION_TABLE_SET } from "../src/config/applicationTables.js";
import { sequelize } from "../src/config/database.js";
import { recoverMissingApplicationTables } from "../src/services/schemaRecovery.js";

test("schema recovery refuses to recreate missing stock tables", async () => {
  const originalQuery = sequelize.query;
  const tables = [...APPLICATION_TABLE_SET]
    .filter((name) => name !== "stock_items" && name !== "stock_item_branches")
    .map((tablename) => ({ tablename }));
  sequelize.query = async () => tables;

  try {
    await assert.rejects(
      recoverMissingApplicationTables(),
      /Cannot automatically recreate stock table\(s\).*Restore them from a database backup/,
    );
  } finally {
    sequelize.query = originalQuery;
  }
});
