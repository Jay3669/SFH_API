import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."orders"
      ADD COLUMN IF NOT EXISTS business_date DATE,
      ADD COLUMN IF NOT EXISTS payment_details JSONB NOT NULL DEFAULT '{}';

    UPDATE "${databaseSchema}"."orders"
       SET business_date = (created_at AT TIME ZONE 'Asia/Kolkata')::date
     WHERE business_date IS NULL;

    ALTER TABLE "${databaseSchema}"."orders"
      ALTER COLUMN business_date SET NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_orders_branch_business_date
      ON "${databaseSchema}"."orders"(branch_id, business_date, status);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DROP INDEX IF EXISTS "${databaseSchema}".idx_orders_branch_business_date;
    ALTER TABLE "${databaseSchema}"."orders"
      DROP COLUMN IF EXISTS business_date,
      DROP COLUMN IF EXISTS payment_details;
  `, { transaction });
}
