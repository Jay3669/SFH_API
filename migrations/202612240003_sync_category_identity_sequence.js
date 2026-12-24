import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DO $migration$
    DECLARE
      sequence_name TEXT;
      sequence_last_value BIGINT;
      sequence_is_called BOOLEAN;
      maximum_category_id BIGINT;
    BEGIN
      sequence_name := pg_get_serial_sequence(
        '"${databaseSchema}"."categories"',
        'id'
      );
      IF sequence_name IS NULL THEN
        RAISE EXCEPTION 'The categories.id identity sequence was not found.';
      END IF;

      EXECUTE format('SELECT last_value, is_called FROM %s', sequence_name::regclass)
        INTO sequence_last_value, sequence_is_called;
      SELECT COALESCE(MAX(id), 0)
        INTO maximum_category_id
        FROM "${databaseSchema}"."categories";

      IF maximum_category_id > sequence_last_value
         OR (maximum_category_id = sequence_last_value AND NOT sequence_is_called) THEN
        PERFORM setval(sequence_name::regclass, maximum_category_id, true);
      END IF;
    END;
    $migration$;
  `, { transaction });
}
