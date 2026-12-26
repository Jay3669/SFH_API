import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    WITH ranked_settings AS (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY branch_id, key
               ORDER BY updated_at DESC, id DESC
             ) AS row_number
        FROM "${databaseSchema}"."restaurant_settings"
    )
    DELETE FROM "${databaseSchema}"."restaurant_settings" setting
    USING ranked_settings ranked
    WHERE setting.id = ranked.id
      AND ranked.row_number > 1;

    CREATE UNIQUE INDEX IF NOT EXISTS restaurant_settings_global_key_unique
      ON "${databaseSchema}"."restaurant_settings" (key)
      WHERE branch_id IS NULL;
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DROP INDEX IF EXISTS "${databaseSchema}".restaurant_settings_global_key_unique;
  `, { transaction });
}
