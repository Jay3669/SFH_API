import { databaseSchema } from "../src/config/database.js";

export async function up(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}".home_banners
      ADD COLUMN campaign_type_label VARCHAR(48);
    ALTER TABLE "${databaseSchema}".home_banners
      DROP CONSTRAINT home_banners_campaign_type_check;
    ALTER TABLE "${databaseSchema}".home_banners
      ADD CONSTRAINT home_banners_campaign_type_check
      CHECK (
        campaign_type IN ('festival', 'offer', 'weekend', 'combo', 'new_offers', 'user_offers', 'custom')
        AND (
          (campaign_type = 'custom' AND campaign_type_label IS NOT NULL AND btrim(campaign_type_label) <> '')
          OR (campaign_type <> 'custom' AND campaign_type_label IS NULL)
        )
      );
  `, { transaction });
}

export async function down(queryInterface, { transaction }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE "${databaseSchema}".home_banners
      DROP CONSTRAINT home_banners_campaign_type_check;
    UPDATE "${databaseSchema}".home_banners
       SET campaign_type = 'offer',
           campaign_type_label = NULL
     WHERE campaign_type IN ('new_offers', 'user_offers', 'custom');
    ALTER TABLE "${databaseSchema}".home_banners
      DROP COLUMN campaign_type_label;
    ALTER TABLE "${databaseSchema}".home_banners
      ADD CONSTRAINT home_banners_campaign_type_check
      CHECK (campaign_type IN ('festival', 'offer', 'weekend', 'combo'));
  `, { transaction });
}
