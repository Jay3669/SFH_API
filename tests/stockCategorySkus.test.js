import test from "node:test";
import assert from "node:assert/strict";
import { sequelize } from "../src/config/database.js";
import {
  formatStockSku,
  parseInitialStockSku,
  previewStockCategorySku,
  reserveStockCategorySku,
} from "../src/services/stockCategorySkus.js";
import { up as migrateStockCategorySkuSequences } from "../migrations/202612250001_stock_category_sku_sequences.js";

function mockSkuQueries({ category, existingSkus = [] }) {
  const originalQuery = sequelize.query;
  const calls = [];
  let existenceCheck = 0;
  sequelize.query = async (sql, options = {}) => {
    calls.push({ sql, replacements: options.replacements });
    if (sql.includes("FROM categories") && !sql.trimStart().startsWith("UPDATE")) {
      return [category];
    }
    if (sql.includes("pg_advisory_xact_lock")) return [];
    if (sql.includes("FROM stock_items")) {
      const result = existingSkus[existenceCheck] || [];
      existenceCheck += 1;
      return result;
    }
    return [];
  };
  return {
    calls,
    restore: () => { sequelize.query = originalQuery; },
  };
}

test("initial stock SKU parsing preserves its prefix and zero-padding", () => {
  assert.deepEqual(parseInitialStockSku("veg-009"), {
    sku: "VEG-009",
    prefix: "VEG-",
    number: 9n,
    padding: 3,
  });
  assert.equal(formatStockSku("VEG-", 10n, 3), "VEG-010");
  assert.equal(formatStockSku("", 1000n, 3), "1000");
  assert.throws(() => parseInitialStockSku("VEG"), /ends in a number/);
});

test("SKU preview returns the next globally unused value for a category", async () => {
  const mock = mockSkuQueries({
    category: {
      id: "4",
      stock_sku_prefix: "VEG-",
      stock_sku_next_number: "9",
      stock_sku_padding: 3,
    },
    existingSkus: [[{ id: "1" }], []],
  });
  try {
    assert.deepEqual(await previewStockCategorySku("4"), {
      category_id: "4",
      next_sku: "VEG-010",
      requires_initial_sku: false,
    });
  } finally {
    mock.restore();
  }
});

test("the first SKU configures and persists a category's sequence under its row lock", async () => {
  const mock = mockSkuQueries({
    category: {
      id: "4",
      stock_sku_prefix: null,
      stock_sku_next_number: null,
      stock_sku_padding: null,
    },
  });
  try {
    assert.equal(await reserveStockCategorySku("4", "VEG-009", {}), "VEG-009");
    const lockCall = mock.calls.find((call) => call.sql.includes("FROM categories"));
    assert.match(lockCall.sql, /FOR UPDATE/);
    const sequenceUpdate = mock.calls.find((call) => call.sql.trimStart().startsWith("UPDATE categories"));
    assert.equal(sequenceUpdate.replacements.prefix, "VEG-");
    assert.equal(sequenceUpdate.replacements.nextNumber, "10");
    assert.equal(sequenceUpdate.replacements.padding, 3);
  } finally {
    mock.restore();
  }
});

test("automatic allocation skips collisions and persists the next category number", async () => {
  const mock = mockSkuQueries({
    category: {
      id: "4",
      stock_sku_prefix: "VEG-",
      stock_sku_next_number: "9",
      stock_sku_padding: 3,
    },
    existingSkus: [[{ id: "1" }], []],
  });
  try {
    assert.equal(await reserveStockCategorySku("4", undefined, {}), "VEG-010");
    const advisoryLocks = mock.calls.filter((call) => call.sql.includes("pg_advisory_xact_lock"));
    assert.deepEqual(advisoryLocks.map((call) => call.replacements.sku), ["VEG-009", "VEG-010"]);
    const sequenceUpdate = mock.calls.find((call) => call.sql.trimStart().startsWith("UPDATE categories"));
    assert.equal(sequenceUpdate.replacements.nextNumber, "11");
  } finally {
    mock.restore();
  }
});

test("initial SKU conflicts are rejected and do not configure the category", async () => {
  const mock = mockSkuQueries({
    category: {
      id: "4",
      stock_sku_prefix: null,
      stock_sku_next_number: null,
      stock_sku_padding: null,
    },
    existingSkus: [[{ id: "2" }]],
  });
  try {
    await assert.rejects(
      reserveStockCategorySku("4", "VEG-009", {}),
      (error) => error.status === 409,
    );
    assert.equal(mock.calls.some((call) => call.sql.trimStart().startsWith("UPDATE categories")), false);
  } finally {
    mock.restore();
  }
});

test("stock SKU migration adds category sequence fields and backfills from existing SKUs", async () => {
  let sql = "";
  await migrateStockCategorySkuSequences({
    sequelize: { query: async (statement) => { sql = statement; } },
  }, { transaction: {} });

  assert.match(sql, /ADD COLUMN IF NOT EXISTS stock_sku_next_number NUMERIC/);
  assert.match(sql, /regexp_replace\(si\.sku, '\[0-9\]\+\$'/);
  assert.match(sql, /max\(digits::numeric\)/);
  assert.match(sql, /category\.category_type = 'stock'/);
  assert.doesNotMatch(sql, /UPDATE .*stock_items/s);
});
