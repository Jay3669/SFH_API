import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."notifications"
      ADD COLUMN IF NOT EXISTS last_hourly_reminder_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_notifications_hourly_reminder_due
      ON "${databaseSchema}"."notifications"(created_at, last_hourly_reminder_at)
      WHERE resolved_at IS NULL
        AND type IN (
          'stock_low_stock',
          'stock_out_of_stock',
          'production_plates_low',
          'production_plates_critical',
          'production_insufficient_for_demand'
        );
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DROP INDEX IF EXISTS "${databaseSchema}".idx_notifications_hourly_reminder_due;
    ALTER TABLE "${databaseSchema}"."notifications"
      DROP COLUMN IF EXISTS last_hourly_reminder_at;
  `, { transaction });
}
