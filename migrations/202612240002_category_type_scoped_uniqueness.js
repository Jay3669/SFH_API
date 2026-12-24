import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DO $migration$
    DECLARE
      legacy_index RECORD;
    BEGIN
      FOR legacy_index IN
        SELECT namespace.nspname AS schema_name,
               table_class.relname AS table_name,
               index_class.relname AS index_name,
               constraint_row.conname AS constraint_name
          FROM pg_index index_row
          JOIN pg_class table_class ON table_class.oid = index_row.indrelid
          JOIN pg_namespace namespace ON namespace.oid = table_class.relnamespace
          JOIN pg_class index_class ON index_class.oid = index_row.indexrelid
          LEFT JOIN pg_constraint constraint_row
            ON constraint_row.conindid = index_row.indexrelid
           AND constraint_row.contype = 'u'
         WHERE namespace.nspname = '${databaseSchema}'
           AND table_class.relname = 'categories'
           AND index_row.indisunique
           AND NOT index_row.indisprimary
           AND pg_get_indexdef(index_row.indexrelid) ~* '(^|[^a-z_])name([^a-z_]|$)'
           AND pg_get_indexdef(index_row.indexrelid) !~* '(^|[^a-z_])category_type([^a-z_]|$)'
      LOOP
        IF legacy_index.constraint_name IS NOT NULL THEN
          EXECUTE format(
            'ALTER TABLE %I.%I DROP CONSTRAINT %I',
            legacy_index.schema_name,
            legacy_index.table_name,
            legacy_index.constraint_name
          );
        ELSE
          EXECUTE format(
            'DROP INDEX %I.%I',
            legacy_index.schema_name,
            legacy_index.index_name
          );
        END IF;
      END LOOP;
    END;
    $migration$;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_global_type_name_ci
      ON "${databaseSchema}"."categories"(category_type, lower(name))
      WHERE branch_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_branch_type_name_ci
      ON "${databaseSchema}"."categories"(branch_id, category_type, lower(name))
      WHERE branch_id IS NOT NULL;
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DROP INDEX IF EXISTS "${databaseSchema}".uq_categories_global_type_name_ci;
    DROP INDEX IF EXISTS "${databaseSchema}".uq_categories_branch_type_name_ci;
  `, { transaction });
}
