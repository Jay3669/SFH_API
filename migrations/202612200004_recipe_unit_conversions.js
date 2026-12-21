import { databaseSchema } from "../src/config/database.js";

const units = [
  { code: "kg", label: "Kilogram", dimension: "mass", baseCode: null, factor: 1 },
  { code: "l", label: "Liter", dimension: "volume", baseCode: null, factor: 1 },
  { code: "pc", label: "Piece", dimension: "count", baseCode: null, factor: 1 },
  { code: "g", label: "Gram", dimension: "mass", baseCode: "kg", factor: 0.001 },
  { code: "mg", label: "Milligram", dimension: "mass", baseCode: "kg", factor: 0.000001 },
  { code: "lb", label: "Pound", dimension: "mass", baseCode: "kg", factor: 0.453592 },
  { code: "oz", label: "Ounce", dimension: "mass", baseCode: "kg", factor: 0.0283495 },
  { code: "ml", label: "Milliliter", dimension: "volume", baseCode: "l", factor: 0.001 },
  { code: "cl", label: "Centiliter", dimension: "volume", baseCode: "l", factor: 0.01 },
  { code: "cup", label: "Metric cup", dimension: "volume", baseCode: "l", factor: 0.25 },
  { code: "tbsp", label: "Tablespoon", dimension: "volume", baseCode: "l", factor: 0.015 },
  { code: "tsp", label: "Teaspoon", dimension: "volume", baseCode: "l", factor: 0.005 },
  { code: "pcs", label: "Pieces", dimension: "count", baseCode: "pc", factor: 1 },
  { code: "piece", label: "Piece", dimension: "count", baseCode: "pc", factor: 1 },
  { code: "pieces", label: "Pieces", dimension: "count", baseCode: "pc", factor: 1 },
  { code: "each", label: "Each", dimension: "count", baseCode: "pc", factor: 1 },
  { code: "no", label: "Number", dimension: "count", baseCode: "pc", factor: 1 },
  { code: "nos", label: "Numbers", dimension: "count", baseCode: "pc", factor: 1 },
  { code: "plate", label: "Plate", dimension: "other", baseCode: null, factor: 1 },
  { code: "portion", label: "Portion", dimension: "other", baseCode: null, factor: 1 },
  { code: "packet", label: "Packet", dimension: "other", baseCode: null, factor: 1 },
];

export async function up(queryInterface, { transaction }) {
  for (const unit of units) {
    const baseUnitId = unit.baseCode
      ? `(SELECT id FROM "${databaseSchema}"."units" WHERE code = :baseCode)`
      : "NULL";
    await queryInterface.sequelize.query(`
      INSERT INTO "${databaseSchema}"."units"
        (code, label, dimension, base_unit_id, factor_to_base, is_active)
      VALUES
        (:code, :label, :dimension, ${baseUnitId}, :factor, true)
      ON CONFLICT (code) DO UPDATE SET
        label = EXCLUDED.label,
        dimension = EXCLUDED.dimension,
        base_unit_id = EXCLUDED.base_unit_id,
        factor_to_base = EXCLUDED.factor_to_base,
        is_active = true;
    `, {
      replacements: {
        code: unit.code,
        label: unit.label,
        dimension: unit.dimension,
        ...(unit.baseCode ? { baseCode: unit.baseCode } : {}),
        factor: unit.factor,
      },
      transaction,
    });
  }
}

export async function down() {
  // Keep the shared units because stock items and recipes may reference them.
}
