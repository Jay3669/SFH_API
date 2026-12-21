import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    INSERT INTO "${databaseSchema}"."units" (code, label, dimension, base_unit_id, factor_to_base, is_active)
    VALUES ('kg', 'Kilogram', 'mass', NULL, 1, true)
    ON CONFLICT (code) DO NOTHING;
  `, { transaction });
}

export async function down() {
  // Keep the shared unit: existing stock items may reference it.
}
