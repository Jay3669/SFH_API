import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."recipe_versions"
      ADD COLUMN IF NOT EXISTS cooking_time_minutes INTEGER
      CHECK (cooking_time_minutes IS NULL OR cooking_time_minutes >= 0);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."recipe_versions"
      DROP COLUMN IF EXISTS cooking_time_minutes;
  `, { transaction });
}
