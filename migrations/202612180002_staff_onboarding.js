import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."users"
      ALTER COLUMN email DROP NOT NULL,
      ADD COLUMN IF NOT EXISTS employee_id VARCHAR(40),
      ADD COLUMN IF NOT EXISTS employee_profile JSONB NOT NULL DEFAULT '{}';

    CREATE UNIQUE INDEX IF NOT EXISTS uq_users_employee_id
      ON "${databaseSchema}"."users"(employee_id)
      WHERE employee_id IS NOT NULL;

    INSERT INTO "${databaseSchema}"."roles"(name, description, scope, permissions, is_system, is_active)
    VALUES
      ('Admin', 'Application administrator', 'global', '[]'::jsonb, true, true),
      ('Manager', 'Branch manager', 'branch', '[]'::jsonb, true, true),
      ('Cashier', 'Branch cashier', 'branch', '[]'::jsonb, true, true),
      ('Employee', 'Branch employee', 'branch', '[]'::jsonb, true, true)
    ON CONFLICT (name) DO NOTHING;
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DELETE FROM "${databaseSchema}"."roles" r
     WHERE r.name IN ('Admin', 'Manager', 'Cashier', 'Employee')
       AND NOT EXISTS (
         SELECT 1 FROM "${databaseSchema}"."user_role_assignments" ura
          WHERE ura.role_id = r.id
       );

    DROP INDEX IF EXISTS "${databaseSchema}".uq_users_employee_id;
    ALTER TABLE "${databaseSchema}"."users"
      DROP COLUMN IF EXISTS employee_profile,
      DROP COLUMN IF EXISTS employee_id;
    ALTER TABLE "${databaseSchema}"."users" ALTER COLUMN email SET NOT NULL;
  `, { transaction });
}
