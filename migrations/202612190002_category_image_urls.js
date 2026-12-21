import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."categories"
      ADD COLUMN IF NOT EXISTS image_url VARCHAR(2048);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."categories"
      DROP COLUMN IF EXISTS image_url;
  `, { transaction });
}
