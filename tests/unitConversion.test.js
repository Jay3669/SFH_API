import test from "node:test";
import assert from "node:assert/strict";
import {
  convertQuantityToStockUnit,
  UnitConversionError,
} from "../src/utils/unitConversion.js";

const units = {
  kg: { id: 1, code: "kg", dimension: "mass", base_unit_id: null, factor_to_base: "1.000000" },
  g: { id: 2, code: "g", dimension: "mass", base_unit_id: 1, factor_to_base: "0.001000" },
  l: { id: 3, code: "l", dimension: "volume", base_unit_id: null, factor_to_base: "1.000000" },
  ml: { id: 4, code: "ml", dimension: "volume", base_unit_id: 3, factor_to_base: "0.001000" },
  pc: { id: 5, code: "pc", dimension: "count", base_unit_id: null, factor_to_base: "1.000000" },
  pcs: { id: 6, code: "pcs", dimension: "count", base_unit_id: 5, factor_to_base: "1.000000" },
};

test("converts grams and milliliters into the stock item's base unit", () => {
  assert.equal(convertQuantityToStockUnit(500, units.g, units.kg), 0.5);
  assert.equal(convertQuantityToStockUnit(500, units.ml, units.l), 0.5);
});

test("supports equivalent piece unit names without changing the quantity", () => {
  assert.equal(convertQuantityToStockUnit(3, units.pcs, units.pc), 3);
});

test("rejects incompatible dimensions and quantities below stock precision", () => {
  assert.throws(
    () => convertQuantityToStockUnit(1, units.ml, units.kg),
    UnitConversionError,
  );
  assert.throws(
    () => convertQuantityToStockUnit(0.5, units.g, units.kg),
    UnitConversionError,
  );
});
