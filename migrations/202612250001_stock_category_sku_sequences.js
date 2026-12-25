import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."categories"
      ADD COLUMN IF NOT EXISTS stock_sku_prefix VARCHAR(80),
      ADD COLUMN IF NOT EXISTS stock_sku_next_number NUMERIC,
      ADD COLUMN IF NOT EXISTS stock_sku_padding SMALLINT;

    WITH parsed_skus AS (
      SELECT si.category_id,
             upper(regexp_replace(si.sku, '[0-9]+$', '')) AS prefix,
             substring(si.sku FROM '([0-9]+)$') AS digits
        FROM "${databaseSchema}"."stock_items" si
       WHERE si.category_id IS NOT NULL
         AND si.sku IS NOT NULL
         AND si.sku ~ '[0-9]+$'
         AND length(si.sku) <= 64
    ),
    sku_patterns AS (
      SELECT category_id,
             prefix,
             max(digits::numeric) AS max_number,
             max(length(digits)) AS padding,
             count(*) AS pattern_count
        FROM parsed_skus
       GROUP BY category_id, prefix
    ),
    preferred_patterns AS (
      SELECT category_id, prefix, max_number, padding,
             row_number() OVER (
               PARTITION BY category_id
               ORDER BY pattern_count DESC, max_number DESC, prefix
             ) AS pattern_rank
        FROM sku_patterns
    )
    UPDATE "${databaseSchema}"."categories" category
       SET stock_sku_prefix = pattern.prefix,
           stock_sku_next_number = pattern.max_number + 1,
           stock_sku_padding = pattern.padding,
           updated_at = now()
      FROM preferred_patterns pattern
     WHERE category.id = pattern.category_id
       AND category.category_type = 'stock'
       AND pattern.pattern_rank = 1
       AND category.stock_sku_next_number IS NULL;
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."categories"
      DROP COLUMN IF EXISTS stock_sku_prefix,
      DROP COLUMN IF EXISTS stock_sku_next_number,
      DROP COLUMN IF EXISTS stock_sku_padding;
  `, { transaction });
}
