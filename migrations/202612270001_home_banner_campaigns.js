import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE "${databaseSchema}".home_banners (
      id BIGSERIAL PRIMARY KEY,
      title VARCHAR(120) NOT NULL,
      campaign_type VARCHAR(24) NOT NULL,
      alt_text VARCHAR(180),
      image_data BYTEA,
      content_type VARCHAR(32),
      mobile_image_data BYTEA,
      mobile_content_type VARCHAR(32),
      starts_at TIMESTAMPTZ,
      ends_at TIMESTAMPTZ,
      display_order INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT home_banners_campaign_type_check
        CHECK (campaign_type IN ('festival', 'offer', 'weekend', 'combo')),
      CONSTRAINT home_banners_image_check
        CHECK ((is_default AND image_data IS NULL AND content_type IS NULL)
          OR (NOT is_default AND image_data IS NOT NULL AND content_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif'))),
      CONSTRAINT home_banners_mobile_image_check
        CHECK ((mobile_image_data IS NULL AND mobile_content_type IS NULL)
          OR (mobile_image_data IS NOT NULL AND mobile_content_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif'))),
      CONSTRAINT home_banners_schedule_check
        CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
      CONSTRAINT home_banners_display_order_check
        CHECK (display_order BETWEEN 0 AND 9999)
    );
    CREATE UNIQUE INDEX home_banners_single_default_unique
      ON "${databaseSchema}".home_banners (is_default)
      WHERE is_default;
    CREATE INDEX home_banners_active_order_idx
      ON "${databaseSchema}".home_banners (is_active, display_order, id);
    INSERT INTO "${databaseSchema}".home_banners
      (title, campaign_type, alt_text, is_active, is_default)
    VALUES ('Default home banner', 'offer', 'Surya Food Hub home banner', TRUE, TRUE);
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(
    `DROP TABLE IF EXISTS "${databaseSchema}".home_banners`,
    { transaction },
  );
}
