import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { sequelize } from "../src/config/database.js";
import { createInvoiceReference } from "../src/services/invoiceNumberService.js";

test("invoice references use the configured prefix and advance the shared sequence", async () => {
  const statements = [];
  const query = mock.method(sequelize, "query", async (statement, options) => {
    statements.push({ statement, options });
    if (statement.includes("SELECT id, value")) {
      return [{ id: "4", value: "9" }];
    }
    return [];
  });

  try {
    assert.equal(await createInvoiceReference({
      invoicePrefix: "sfh",
      userId: "7",
      transaction: {},
    }), "SFH-000009");
    assert.equal(query.mock.callCount(), 3);
    assert.match(statements[0].statement, /pg_advisory_xact_lock/);
    assert.equal(statements[1].options.type, "SELECT");
    assert.equal(statements[2].options.replacements.value, '"10"');
    assert.deepEqual(statements[2].options.replacements.ids, ["4"]);
  } finally {
    query.mock.restore();
  }
});

test("invoice numbering starts at one and persists the next number for Settings", async () => {
  const statements = [];
  const query = mock.method(sequelize, "query", async (statement, options) => {
    statements.push({ statement, options });
    return statement.includes("SELECT id, value") ? [] : [];
  });

  try {
    assert.equal(await createInvoiceReference({
      invoicePrefix: "POS",
      userId: "7",
      transaction: {},
    }), "POS-000001");
    assert.match(statements[2].statement, /INSERT INTO restaurant_settings/);
    assert.equal(statements[2].options.replacements.value, '"2"');
  } finally {
    query.mock.restore();
  }
});

test("invoice numbering rejects invalid prefixes or stored sequences", async () => {
  const query = mock.method(sequelize, "query", async () => [{ id: "4", value: "0" }]);
  try {
    await assert.rejects(
      createInvoiceReference({ invoicePrefix: "bad prefix", userId: "7", transaction: {} }),
      /invoice prefix setting is invalid/,
    );
    await assert.rejects(
      createInvoiceReference({ invoicePrefix: "POS", userId: "7", transaction: {} }),
      /next invoice number setting is invalid/,
    );
  } finally {
    query.mock.restore();
  }
});
