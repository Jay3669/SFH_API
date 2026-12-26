import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeHomeBannerImage,
  isHomeBannerScheduled,
  MAX_HOME_BANNER_BYTES,
  toPublicHomeBanner,
} from "../src/services/homeBanners.js";
import { validateCampaign } from "../src/routes/homeBanners.js";
import { up as createHomeBannerCampaigns } from "../migrations/202612270001_home_banner_campaigns.js";
import { up as expandHomeBannerTypes } from "../migrations/202612270002_expand_home_banner_campaign_types.js";

test("campaign types include new and user offers and validate admin-defined custom labels", () => {
  const standardCampaign = validateCampaign({
    title: "New menu launch",
    campaignType: "new_offers",
  });
  assert.equal(standardCampaign.campaign_type, "new_offers");
  assert.equal(standardCampaign.campaign_type_label, null);

  const customCampaign = validateCampaign({
    title: "Lunch special",
    campaignType: "custom",
    customTypeLabel: "  Lunch specials  ",
  });
  assert.equal(customCampaign.campaign_type, "custom");
  assert.equal(customCampaign.campaign_type_label, "Lunch specials");
  assert.throws(() => validateCampaign({
    title: "Missing custom label",
    campaignType: "custom",
  }), { status: 400 });
  assert.throws(() => validateCampaign({
    title: "Unexpected custom label",
    campaignType: "offer",
    customTypeLabel: "Lunch specials",
  }), { status: 400 });
});

test("banner media accepts supported image signatures and rejects mismatched or oversized uploads", () => {
  const gif = Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64");
  assert.deepEqual(
    decodeHomeBannerImage("image/gif", gif.toString("base64")),
    gif,
  );
  assert.throws(
    () => decodeHomeBannerImage("image/png", gif.toString("base64")),
    { status: 400 },
  );
  assert.throws(
    () => decodeHomeBannerImage("image/gif", Buffer.alloc(MAX_HOME_BANNER_BYTES + 1).toString("base64")),
    { status: 413 },
  );
});

test("banner schedules include the start instant and exclude the end instant", () => {
  const startsAt = new Date("2026-12-27T00:00:00.000Z");
  const endsAt = new Date("2026-12-28T00:00:00.000Z");
  const banner = { is_active: true, starts_at: startsAt, ends_at: endsAt };

  assert.equal(isHomeBannerScheduled(banner, new Date(startsAt.getTime() - 1)), false);
  assert.equal(isHomeBannerScheduled(banner, startsAt), true);
  assert.equal(isHomeBannerScheduled(banner, new Date(endsAt.getTime() - 1)), true);
  assert.equal(isHomeBannerScheduled(banner, endsAt), false);
  assert.equal(isHomeBannerScheduled({ ...banner, is_active: false }, startsAt), false);
});

test("public banner records expose media endpoints but not stored image bytes", () => {
  const result = toPublicHomeBanner({
    id: 17,
    title: "Weekend offer",
    campaign_type: "weekend",
    alt_text: "Weekend meal offer",
    starts_at: null,
    ends_at: null,
    display_order: 2,
    mobile_content_type: "image/png",
    image_data: Buffer.from("private media bytes"),
  });

  assert.equal(result.imageUrl, "/api/customer/home-banners/17/image");
  assert.equal(result.mobileImageUrl, "/api/customer/home-banners/17/image?variant=mobile");
  assert.equal("image_data" in result, false);
});

test("banner campaign migration persists desktop and optional mobile image variants with a default hero", async () => {
  let migrationSql = "";
  await createHomeBannerCampaigns({
    sequelize: { query: async (sql) => { migrationSql = sql; } },
  }, { transaction: {} });

  assert.match(migrationSql, /CREATE TABLE .*home_banners/);
  assert.match(migrationSql, /image_data BYTEA/);
  assert.match(migrationSql, /mobile_image_data BYTEA/);
  assert.match(migrationSql, /is_active, is_default/);
  assert.match(migrationSql, /Default home banner/);
});

test("campaign type migration allows new categories and validates custom labels", async () => {
  let migrationSql = "";
  await expandHomeBannerTypes({
    sequelize: { query: async (sql) => { migrationSql = sql; } },
  }, { transaction: {} });

  assert.match(migrationSql, /ADD COLUMN campaign_type_label VARCHAR\(48\)/);
  assert.match(migrationSql, /'new_offers', 'user_offers', 'custom'/);
  assert.match(migrationSql, /btrim\(campaign_type_label\)/);
});
