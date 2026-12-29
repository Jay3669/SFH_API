import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCampaign } from "../src/services/promotionalCampaigns.js";
import { campaignBulkStatusSchema, campaignStatusSchema } from "../src/validators/promotionalCampaigns.js";

function campaign(overrides = {}) {
  const defaults = {
    id: "1",
    campaign_type: "weekly",
    status: "active",
    starts_at: "2027-01-01T00:00:00.000Z",
    ends_at: "2027-02-01T00:00:00.000Z",
    timezone: "Asia/Kolkata",
  };
  return {
    ...defaults,
    ...overrides,
    configuration: {
      weekdays: [],
      blackoutDates: [],
      eligibleDates: [],
      minAdvanceBookingHours: 0,
      maxAdvanceBookingDays: null,
      fulfillmentTypes: [],
      branchIds: [],
      categoryIds: [],
      menuItemIds: [],
      minimumQuantity: 1,
      minimumOrderAmount: 0,
      discountType: "percentage",
      discountValue: 10,
      discountTarget: "order_subtotal",
      automaticApplication: false,
      maximumDiscount: null,
      maximumUsage: null,
      maximumBudget: null,
      maxEligibleCustomers: null,
      priority: 0,
      perCustomerUsageLimit: 1,
      audience: "all",
      customerIds: [],
      segments: [],
      requiresCollection: false,
      allowWithGeneralDiscount: false,
      allowWithOtherCampaign: false,
      timeSlots: [],
      ...overrides.configuration,
    },
  };
}

const baseContext = {
  customerId: "12",
  completedOrderCount: 0,
  segments: ["new_customers", "first_time_buyers"],
  isCollected: false,
  fulfillmentType: "pickup",
  branchId: "3",
  items: [{ menuItemId: "7", categoryId: "2", quantity: 2, price: 100 }],
  subtotal: 200,
};

test("campaign discount is calculated from eligible items and capped by configuration", () => {
  const result = evaluateCampaign(campaign({
    configuration: {
      menuItemIds: ["7"],
      discountValue: 30,
      maximumDiscount: 25,
    },
  }), baseContext, new Date("2027-01-04T12:00:00.000Z"));
  assert.equal(result.eligible, true);
  assert.equal(result.discountAmount, 25);
});

test("pre-order campaign rejects immediate and insufficiently advanced orders", () => {
  const offer = campaign({
    campaign_type: "preorder",
    configuration: { minAdvanceBookingHours: 48 },
  });
  assert.equal(evaluateCampaign(offer, baseContext, new Date("2027-01-04T12:00:00.000Z")).eligible, false);
  const result = evaluateCampaign(offer, {
    ...baseContext,
    scheduledAt: "2027-01-05T12:00:00.000Z",
  }, new Date("2027-01-04T12:00:00.000Z"));
  assert.equal(result.eligible, false);
  assert.match(result.reason, /48 hours/);
});

test("paused campaigns return the administrator pause reason", () => {
  const result = evaluateCampaign(campaign({ status: "paused", pause_reason: "Kitchen maintenance" }), baseContext);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "Kitchen maintenance");
});

test("weekly schedule honors the configured timezone and blackout date", () => {
  const offer = campaign({
    configuration: {
      weekdays: [1],
      startTime: "17:00",
      endTime: "18:00",
      blackoutDates: ["2027-01-04"],
    },
  });
  const result = evaluateCampaign(offer, baseContext, new Date("2027-01-04T12:00:00.000Z"));
  assert.equal(result.eligible, false);
  assert.match(result.reason, /unavailable on the selected date/);
});

test("pausing may schedule a future automatic reactivation", () => {
  const reactivateAt = new Date(Date.now() + 60_000).toISOString();
  const result = campaignStatusSchema.safeParse({
    status: "paused",
    reason: "Maintenance",
    reactivateAt,
  });
  assert.equal(result.success, true);
  assert.equal(campaignStatusSchema.safeParse({
    status: "active",
    reactivateAt,
  }).success, false);
});

test("bulk pause requires a reason and unique campaign IDs", () => {
  assert.equal(campaignBulkStatusSchema.safeParse({
    campaignIds: ["1", "2"],
    status: "paused",
    reason: "Service interruption",
  }).success, true);
  assert.equal(campaignBulkStatusSchema.safeParse({
    campaignIds: ["1", "1"],
    status: "paused",
    reason: "Service interruption",
  }).success, false);
  assert.equal(campaignBulkStatusSchema.safeParse({
    campaignIds: ["1"],
    status: "paused",
  }).success, false);
});

test("automatic welcome delivery offer discounts only delivery fees and enforces identity verification", () => {
  const offer = campaign({
    campaign_type: "customer",
    configuration: {
      audience: "new_customers",
      automaticApplication: true,
      discountTarget: "delivery_fee",
      fulfillmentTypes: ["delivery"],
      minimumOrderAmount: 199,
      discountValue: 100,
      maximumDiscount: 50,
    },
  });
  const context = {
    ...baseContext,
    identityVerified: true,
    fulfillmentType: "delivery",
    deliveryFee: 70,
    subtotal: 320,
  };
  const result = evaluateCampaign(offer, context, new Date("2027-01-04T12:00:00.000Z"));
  assert.equal(result.eligible, true);
  assert.equal(result.discountAmount, 50);
  assert.equal(evaluateCampaign(offer, {
    ...context,
    identityVerified: false,
  }, new Date("2027-01-04T12:00:00.000Z")).eligible, false);
  assert.equal(evaluateCampaign(offer, {
    ...context,
    fulfillmentType: "pickup",
  }, new Date("2027-01-04T12:00:00.000Z")).eligible, false);
});

test("welcome offers must be automatic and target new customers", async () => {
  const { campaignSchema } = await import("../src/validators/promotionalCampaigns.js");
  const common = {
    name: "First delivery free",
    code: "FIRSTFREE",
    campaignType: "customer",
    startsAt: "2027-01-01T00:00:00.000Z",
    endsAt: "2027-02-01T00:00:00.000Z",
    timezone: "Asia/Kolkata",
  };
  assert.equal(campaignSchema.safeParse({
    ...common,
    configuration: {
      discountValue: 100,
      automaticApplication: true,
      audience: "new_customers",
      discountTarget: "delivery_fee",
    },
  }).success, true);
  assert.equal(campaignSchema.safeParse({
    ...common,
    configuration: {
      discountValue: 100,
      automaticApplication: true,
      audience: "all",
      discountTarget: "delivery_fee",
    },
  }).success, false);
});