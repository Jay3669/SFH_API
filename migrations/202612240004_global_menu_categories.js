import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    CREATE TEMP TABLE menu_category_merge ON COMMIT DROP AS
    SELECT id AS duplicate_id,
           keeper_id
      FROM (
        SELECT id,
               FIRST_VALUE(id) OVER (
                 PARTITION BY lower(name)
                 ORDER BY is_active DESC, (branch_id IS NULL) DESC, id
               ) AS keeper_id,
               ROW_NUMBER() OVER (
                 PARTITION BY lower(name)
                 ORDER BY is_active DESC, (branch_id IS NULL) DESC, id
               ) AS category_rank
          FROM "${databaseSchema}"."categories"
         WHERE category_type = 'menu'
      ) ranked
     WHERE category_rank > 1;

    UPDATE "${databaseSchema}"."menu_items" item
       SET category_id = merge.keeper_id
      FROM menu_category_merge merge
     WHERE item.category_id = merge.duplicate_id;

    UPDATE "${databaseSchema}"."stock_items" item
       SET category_id = merge.keeper_id
      FROM menu_category_merge merge
     WHERE item.category_id = merge.duplicate_id;

    UPDATE "${databaseSchema}"."expenses" item
       SET category_id = merge.keeper_id
      FROM menu_category_merge merge
     WHERE item.category_id = merge.duplicate_id;

    UPDATE "${databaseSchema}"."categories" child
       SET parent_id = CASE
         WHEN child.id = merge.keeper_id THEN NULL
         ELSE merge.keeper_id
       END,
           updated_at = now()
      FROM menu_category_merge merge
     WHERE child.parent_id = merge.duplicate_id;

    DELETE FROM "${databaseSchema}"."categories" duplicate
     USING menu_category_merge merge
     WHERE duplicate.id = merge.duplicate_id;

    UPDATE "${databaseSchema}"."categories"
       SET branch_id = NULL,
           updated_at = now()
     WHERE category_type = 'menu'
       AND branch_id IS NOT NULL;
  `, { transaction });
}
