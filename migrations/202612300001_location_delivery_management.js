import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}"."branches"
      ADD COLUMN IF NOT EXISTS latitude NUMERIC(10,7),
      ADD COLUMN IF NOT EXISTS longitude NUMERIC(10,7),
      ADD COLUMN IF NOT EXISTS delivery_enabled BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS delivery_radius_km NUMERIC(8,3) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS delivery_polygon JSONB,
      ADD COLUMN IF NOT EXISTS operating_hours JSONB NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS temporarily_unavailable BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS temporary_unavailable_reason TEXT,
      ADD COLUMN IF NOT EXISTS delivery_charge NUMERIC(14,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS free_delivery_minimum NUMERIC(14,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS estimated_delivery_min INTEGER NOT NULL DEFAULT 30,
      ADD COLUMN IF NOT EXISTS estimated_delivery_max INTEGER NOT NULL DEFAULT 45,
      ADD CONSTRAINT branches_coordinates_check CHECK (
        (latitude IS NULL AND longitude IS NULL) OR
        (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
      );

    ALTER TABLE "${databaseSchema}"."customer_addresses"
      ADD COLUMN IF NOT EXISTS address_type VARCHAR(16) NOT NULL DEFAULT 'home',
      ADD COLUMN IF NOT EXISTS building_name VARCHAR(255),
      ADD COLUMN IF NOT EXISTS landmark VARCHAR(255),
      ADD COLUMN IF NOT EXISTS area VARCHAR(255),
      ADD COLUMN IF NOT EXISTS district VARCHAR(255),
      ADD COLUMN IF NOT EXISTS country VARCHAR(120) NOT NULL DEFAULT 'India',
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS location_accuracy NUMERIC(10,3),
      ADD COLUMN IF NOT EXISTS location_timestamp TIMESTAMPTZ,
      ADD CONSTRAINT customer_addresses_address_type_check
        CHECK (address_type IN ('home','work','other'));

    CREATE INDEX IF NOT EXISTS idx_branches_active_delivery
      ON "${databaseSchema}"."branches"(status, delivery_enabled, delivery_radius_km)
      WHERE status = 'active' AND delivery_enabled = true;
    CREATE INDEX IF NOT EXISTS idx_branches_delivery_coordinates
      ON "${databaseSchema}"."branches"(latitude, longitude)
      WHERE status = 'active' AND delivery_enabled = true;
    CREATE INDEX IF NOT EXISTS idx_customer_addresses_user_active
      ON "${databaseSchema}"."customer_addresses"(user_id, is_active, is_default DESC, id);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    DROP INDEX IF EXISTS "${databaseSchema}"."idx_customer_addresses_user_active";
    DROP INDEX IF EXISTS "${databaseSchema}"."idx_branches_delivery_coordinates";
    DROP INDEX IF EXISTS "${databaseSchema}"."idx_branches_active_delivery";

    ALTER TABLE "${databaseSchema}"."customer_addresses"
      DROP CONSTRAINT IF EXISTS customer_addresses_address_type_check,
      DROP COLUMN IF EXISTS location_timestamp,
      DROP COLUMN IF EXISTS location_accuracy,
      DROP COLUMN IF EXISTS is_active,
      DROP COLUMN IF EXISTS country,
      DROP COLUMN IF EXISTS district,
      DROP COLUMN IF EXISTS area,
      DROP COLUMN IF EXISTS landmark,
      DROP COLUMN IF EXISTS building_name,
      DROP COLUMN IF EXISTS address_type;

    ALTER TABLE "${databaseSchema}"."branches"
      DROP CONSTRAINT IF EXISTS branches_coordinates_check,
      DROP COLUMN IF EXISTS estimated_delivery_max,
      DROP COLUMN IF EXISTS estimated_delivery_min,
      DROP COLUMN IF EXISTS free_delivery_minimum,
      DROP COLUMN IF EXISTS delivery_charge,
      DROP COLUMN IF EXISTS temporary_unavailable_reason,
      DROP COLUMN IF EXISTS temporarily_unavailable,
      DROP COLUMN IF EXISTS operating_hours,
      DROP COLUMN IF EXISTS delivery_polygon,
      DROP COLUMN IF EXISTS delivery_radius_km,
      DROP COLUMN IF EXISTS delivery_enabled,
      DROP COLUMN IF EXISTS longitude,
      DROP COLUMN IF EXISTS latitude;
  `, { transaction });
}
