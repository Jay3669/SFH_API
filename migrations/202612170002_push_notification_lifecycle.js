import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  const notificationsTable = `"${databaseSchema}"."notifications"`;
  await queryInterface.sequelize.query(`
    ALTER TABLE ${notificationsTable}
      ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS push_delivery_state VARCHAR(24) NOT NULL DEFAULT 'not_configured',
      ADD COLUMN IF NOT EXISTS push_attempts INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS last_push_attempt_at TIMESTAMPTZ;
  `, { transaction });
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."notifications"
      DROP CONSTRAINT IF EXISTS notifications_push_delivery_state_check;
    ALTER TABLE "${databaseSchema}"."notifications"
      ADD CONSTRAINT notifications_push_delivery_state_check
      CHECK (push_delivery_state IN ('pending', 'delivered', 'failed', 'no_subscription', 'not_configured'));
  `, { transaction });
  await queryInterface.sequelize.query(`
    WITH duplicate_open_notifications AS (
      SELECT id, ROW_NUMBER() OVER (
        PARTITION BY recipient_user_id, dedupe_key
        ORDER BY created_at DESC, id DESC
      ) AS duplicate_number
      FROM "${databaseSchema}"."notifications"
      WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL
    )
    UPDATE "${databaseSchema}"."notifications" AS notification
       SET resolved_at = notification.created_at
      FROM duplicate_open_notifications AS duplicate
     WHERE duplicate.id = notification.id
       AND duplicate.duplicate_number > 1;
  `, { transaction });
  await queryInterface.sequelize.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_recipient_dedupe_open
      ON "${databaseSchema}"."notifications"(recipient_user_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_notifications_push_delivery
      ON "${databaseSchema}"."notifications"(push_delivery_state, created_at)
      WHERE push_delivery_state IN ('pending', 'failed');
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DROP INDEX IF EXISTS "${databaseSchema}".idx_notifications_push_delivery;
    DROP INDEX IF EXISTS "${databaseSchema}".uq_notifications_recipient_dedupe_open;
    ALTER TABLE "${databaseSchema}"."notifications"
      DROP CONSTRAINT IF EXISTS notifications_push_delivery_state_check;
    ALTER TABLE "${databaseSchema}"."notifications"
      DROP COLUMN IF EXISTS last_push_attempt_at,
      DROP COLUMN IF EXISTS push_attempts,
      DROP COLUMN IF EXISTS push_delivery_state,
      DROP COLUMN IF EXISTS resolved_at;
  `, { transaction });
}
