import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE IF NOT EXISTS "${databaseSchema}"."customer_cart_items" (
      user_id BIGINT NOT NULL REFERENCES "${databaseSchema}"."users"(id) ON DELETE CASCADE,
      menu_item_id BIGINT NOT NULL REFERENCES "${databaseSchema}"."menu_items"(id) ON DELETE RESTRICT,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, menu_item_id)
    );
    CREATE INDEX IF NOT EXISTS idx_customer_cart_items_updated
      ON "${databaseSchema}"."customer_cart_items"(user_id, updated_at DESC);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(
    `DROP TABLE IF EXISTS "${databaseSchema}"."customer_cart_items"`,
    { transaction },
  );
}
