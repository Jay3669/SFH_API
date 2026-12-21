import test from "node:test";
import assert from "node:assert/strict";
import { stockUnitBodySchema } from "../src/validators/stockUnits.js";

test("stock unit codes accept common abbreviations and custom codes", () => {
  for (const code of ["l", "pcs", "box", "nos", "Bag-2", "box of 12"]) {
    assert.equal(stockUnitBodySchema.safeParse({ code }).success, true);
  }
});

test("stock unit codes reject blank, overlong, or unsupported characters", () => {
  assert.equal(stockUnitBodySchema.safeParse({ code: "  " }).success, false);
  assert.equal(stockUnitBodySchema.safeParse({ code: "a".repeat(25) }).success, false);
  assert.equal(stockUnitBodySchema.safeParse({ code: "box\nof" }).success, false);
});
