import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app } from "../src/app.js";
import { HomeBanner } from "../src/models/index.js";
import { HTTP_STATUS } from "../src/config/httpStatus.js";

test("customer banner listing is public, schedule-aware, and omits image bytes", async (t) => {
  t.mock.method(HomeBanner, "findAll", async () => [
    { id: 1, is_default: true, is_active: true },
    {
      id: 2,
      title: "Current offer",
      campaign_type: "offer",
      alt_text: "Weekend offer",
      starts_at: null,
      ends_at: null,
      display_order: 1,
      is_active: true,
      is_default: false,
      mobile_content_type: "image/png",
      image_data: Buffer.from("not included"),
    },
    {
      id: 3,
      title: "Paused offer",
      campaign_type: "offer",
      alt_text: null,
      starts_at: null,
      ends_at: null,
      display_order: 2,
      is_active: false,
      is_default: false,
      mobile_content_type: null,
    },
  ]);

  const response = await request(app).get("/api/customer/home-banners");

  assert.equal(response.status, HTTP_STATUS.OK);
  assert.equal(response.body.data.defaultBannerEnabled, true);
  assert.equal(response.body.data.banners.length, 1);
  assert.equal(response.body.data.banners[0].imageUrl, "/api/customer/home-banners/2/image");
  assert.equal(response.body.data.banners[0].mobileImageUrl, "/api/customer/home-banners/2/image?variant=mobile");
  assert.equal("image_data" in response.body.data.banners[0], false);
});

test("public customer banner images permit cross-origin rendering", async (t) => {
  t.mock.method(HomeBanner, "findByPk", async () => ({
    id: 2,
    is_default: false,
    is_active: true,
    starts_at: null,
    ends_at: null,
    image_data: Buffer.from("banner image"),
    content_type: "image/png",
    mobile_image_data: null,
    mobile_content_type: null,
  }));

  const response = await request(app).get("/api/customer/home-banners/2/image");

  assert.equal(response.status, HTTP_STATUS.OK);
  assert.equal(response.headers["cross-origin-resource-policy"], "cross-origin");
  assert.equal(response.headers["content-type"], "image/png");
});

test("home banner campaign management requires administrator authentication", async () => {
  const response = await request(app).get("/api/home-banners/admin/list");
  assert.equal(response.status, HTTP_STATUS.UNAUTHORIZED);
});
