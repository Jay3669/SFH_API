import test from "node:test";
import assert from "node:assert/strict";
import { sequelize } from "../src/config/database.js";
import { stockItemBodySchema } from "../src/validators/stockItems.js";
import { up as migrateStockItemBranches } from "../migrations/202612240001_stock_item_branches.js";
import {
  getAuthorizedBranchIds,
  getStockItemBranchState,
  normalizeStockItemBranchIds,
  requireAuthorizedBranch,
  requireAuthorizedStockItemBranches,
  syncStockItemBranches,
  updateStockItemBranchState,
} from "../src/services/stockItemBranches.js";

test("stock item assignment accepts unique branch_ids and legacy branch_id", () => {
  assert.equal(stockItemBodySchema.safeParse({ branch_ids: ["2", "7"] }).success, true);
  assert.deepEqual(normalizeStockItemBranchIds(["2", 7]), ["2", "7"]);
  assert.deepEqual(normalizeStockItemBranchIds(undefined, 2), ["2"]);
});

test("stock item assignment rejects duplicates, empty sets, and invalid branch IDs", () => {
  assert.equal(stockItemBodySchema.safeParse({ branch_ids: ["2", "2"] }).success, false);
  assert.equal(stockItemBodySchema.safeParse({ branch_ids: [] }).success, false);
  assert.throws(() => normalizeStockItemBranchIds(["2", "2"]), /only be assigned/);
  assert.throws(() => normalizeStockItemBranchIds(["0"]), /valid branch ID/);
});

test("branch-specific stock quantities and costs must be non-negative numbers", () => {
  assert.equal(stockItemBodySchema.safeParse({
    branch_id: "2",
    available_balance: "3.125",
    average_unit_cost: 4.5,
    reorder_level: 5,
  }).success, true);
  assert.equal(stockItemBodySchema.safeParse({ available_balance: -1 }).success, false);
  assert.equal(stockItemBodySchema.safeParse({ average_unit_cost: "nope" }).success, false);
});

test("branch authorization includes only active branches assigned to the caller", async () => {
  const originalQuery = sequelize.query;
  let queryText = "";
  let replacements;
  sequelize.query = async (sql, options) => {
    queryText = sql;
    replacements = options.replacements;
    return [{ id: "2" }];
  };
  try {
    const user = { id: "17", role: "Manager" };
    assert.deepEqual(await getAuthorizedBranchIds(user), ["2"]);
    assert.match(queryText, /b\.status = 'active'/);
    assert.match(queryText, /user_role_assignments/);
    assert.equal(replacements.userId, "17");
    assert.equal(await requireAuthorizedBranch(user, "2"), "2");
    await assert.rejects(requireAuthorizedBranch(user, "3"), (error) => error.status === 403);
    assert.throws(
      () => requireAuthorizedStockItemBranches(["2", "3"], ["2"]),
      (error) => error.status === 403,
    );
  } finally {
    sequelize.query = originalQuery;
  }
});

test("assignment synchronization deactivates removed branches and restores selected branches", async () => {
  const originalQuery = sequelize.query;
  const calls = [];
  sequelize.query = async (sql, options) => {
    calls.push({ sql, replacements: options.replacements });
    return [];
  };
  try {
    await syncStockItemBranches("11", ["2", "5"]);
    assert.equal(calls.length, 3);
    assert.match(calls[0].sql, /SET is_active = false/);
    assert.deepEqual(calls.slice(1).map((call) => call.replacements.branchId), ["2", "5"]);
    assert.match(calls[1].sql, /ON CONFLICT\(stock_item_id, branch_id\)/);
    assert.match(calls[1].sql, /DO UPDATE SET is_active = true/);
    assert.match(calls[1].sql, /VALUES\(:itemId, :branchId, true, 0, 0\)/);
  } finally {
    sequelize.query = originalQuery;
  }
});

test("branch state updates only the selected association and mirrors legacy primary state", async () => {
  const originalQuery = sequelize.query;
  const calls = [];
  sequelize.query = async (sql, options) => {
    calls.push({ sql, replacements: options.replacements });
    return sql.includes("SELECT available_balance")
      ? [{ available_balance: "4.000", average_unit_cost: "2.500" }]
      : [];
  };
  try {
    const state = await updateStockItemBranchState("11", "5", {
      available_balance: 4,
      average_unit_cost: 2.5,
    });
    assert.equal(state.available_balance, "4.000");
    assert.match(calls[0].sql, /UPDATE stock_item_branches/);
    assert.match(calls[1].sql, /si\.branch_id = :branchId/);
    assert.equal(calls[1].replacements.branchId, "5");
  } finally {
    sequelize.query = originalQuery;
  }
});

test("stock branch migration copies legacy quantity and cost into the legacy assignment", async () => {
  const statements = [];
  await migrateStockItemBranches({
    sequelize: { query: async (sql) => { statements.push(sql); } },
  }, { transaction: {} });

  assert.match(statements[0], /available_balance, average_unit_cost/);
  assert.match(statements[0], /SELECT id, branch_id, available_balance, average_unit_cost\s+FROM/);
  assert.match(statements[0], /PRIMARY KEY \(stock_item_id, branch_id\)/);
});
