import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."branches"
      ADD COLUMN IF NOT EXISTS phone VARCHAR(32),
      ADD COLUMN IF NOT EXISTS email VARCHAR(255);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."branches"
      DROP COLUMN IF EXISTS email,
      DROP COLUMN IF EXISTS phone;
  `, { transaction });
}
