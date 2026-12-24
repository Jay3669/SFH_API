import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE "${databaseSchema}"."stock_item_branches" (
      stock_item_id BIGINT NOT NULL REFERENCES "${databaseSchema}"."stock_items"(id) ON DELETE CASCADE,
      branch_id BIGINT NOT NULL REFERENCES "${databaseSchema}"."branches"(id) ON DELETE RESTRICT,
      is_active BOOLEAN NOT NULL DEFAULT true,
      available_balance NUMERIC(14,3) NOT NULL DEFAULT 0,
      average_unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (stock_item_id, branch_id)
    );

    INSERT INTO "${databaseSchema}"."stock_item_branches"(
      stock_item_id, branch_id, available_balance, average_unit_cost
    )
    SELECT id, branch_id, available_balance, average_unit_cost
      FROM "${databaseSchema}"."stock_items";

    INSERT INTO "${databaseSchema}"."stock_item_branches"(
      stock_item_id, branch_id, is_active, available_balance, average_unit_cost
    )
    SELECT DISTINCT pi.stock_item_id, pi.branch_id, false, 0, 0
      FROM "${databaseSchema}"."purchase_items" pi
    ON CONFLICT (stock_item_id, branch_id) DO NOTHING;

    ALTER TABLE "${databaseSchema}"."purchase_items"
      ADD CONSTRAINT purchase_items_stock_branch_fk
      FOREIGN KEY (stock_item_id, branch_id)
      REFERENCES "${databaseSchema}"."stock_item_branches"(stock_item_id, branch_id)
      ON DELETE RESTRICT;
    ALTER TABLE "${databaseSchema}"."stock_movements"
      DROP CONSTRAINT IF EXISTS stock_movements_stock_fk;
    ALTER TABLE "${databaseSchema}"."stock_movements"
      ADD CONSTRAINT stock_movements_stock_branch_fk
      FOREIGN KEY (stock_item_id, branch_id)
      REFERENCES "${databaseSchema}"."stock_item_branches"(stock_item_id, branch_id)
      ON DELETE RESTRICT;
    CREATE INDEX idx_stock_item_branches_branch_active
      ON "${databaseSchema}"."stock_item_branches"(branch_id, is_active, stock_item_id);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."purchase_items"
      DROP CONSTRAINT IF EXISTS purchase_items_stock_branch_fk;
    ALTER TABLE "${databaseSchema}"."stock_movements"
      DROP CONSTRAINT IF EXISTS stock_movements_stock_branch_fk;
    ALTER TABLE "${databaseSchema}"."stock_movements"
      ADD CONSTRAINT stock_movements_stock_fk
      FOREIGN KEY (stock_item_id, branch_id)
      REFERENCES "${databaseSchema}"."stock_items"(id, branch_id)
      ON DELETE RESTRICT;
    DROP TABLE IF EXISTS "${databaseSchema}"."stock_item_branches";
  `, { transaction });
}
