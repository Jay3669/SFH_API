import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    UPDATE "${databaseSchema}"."menu_items"
       SET is_active = false,
           updated_at = now()
     WHERE parent_id IS NOT NULL
        OR metadata->>'recordType' IN ('group', 'variant');
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  // Variant records are intentionally preserved as inactive rows for data safety.
  // This migration cannot reliably restore them as active catalog items.
  await queryInterface.sequelize.query(`
    SELECT 1;
  `, { transaction });
}
