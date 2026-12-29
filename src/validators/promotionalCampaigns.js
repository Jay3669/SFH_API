import { z } from "zod";

const id = z.union([z.string().trim().regex(/^[1-9]\d*$/), z.number().int().positive()]);
const segment = z.enum([
  "new_customers", "existing_customers", "first_time_buyers", "regular_customers",
  "high_frequency", "high_spending", "inactive", "birthday", "festival",
  "preorder", "silver", "gold", "platinum",
]);

export const campaignConfigurationSchema = z.object({
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  blackoutDates: z.array(z.iso.date()).max(366).default([]),
  eligibleDates: z.array(z.iso.date()).max(366).default([]),
  bookingCutoffAt: z.iso.datetime({ offset: true }).nullable().default(null),
  minAdvanceBookingHours: z.number().finite().min(0).max(24 * 365).default(0),
  maxAdvanceBookingDays: z.number().finite().min(0).max(365).nullable().default(null),
  fulfillmentTypes: z.array(z.enum(["pickup", "delivery"])).default([]),
  branchIds: z.array(id).max(500).default([]),
  categoryIds: z.array(id).max(500).default([]),
  menuItemIds: z.array(id).max(1000).default([]),
  minimumQuantity: z.number().int().min(1).max(10000).default(1),
  minimumOrderAmount: z.number().finite().min(0).max(1_000_000).default(0),
  discountType: z.enum(["percentage", "fixed"]).default("percentage"),
  discountValue: z.number().finite().gt(0).max(1_000_000),
  maximumDiscount: z.number().finite().min(0).max(1_000_000).nullable().default(null),
  maximumUsage: z.number().int().positive().nullable().default(null),
  maxEligibleCustomers: z.number().int().positive().nullable().default(null),
  maximumBudget: z.number().finite().min(0).max(100_000_000).nullable().default(null),
  perCustomerUsageLimit: z.number().int().positive().nullable().default(1),
  priority: z.number().int().min(0).max(10000).default(0),
  audience: z.enum(["all", "selected_customers", "segments", "new_customers", "existing_customers"]).default("all"),
  customerIds: z.array(id).max(10000).default([]),
  segments: z.array(segment).max(13).default([]),
  requiresCollection: z.boolean().default(false),
  allowWithGeneralDiscount: z.boolean().default(false),
  discountTarget: z.enum(["order_subtotal", "delivery_fee"]).default("order_subtotal"),
  automaticApplication: z.boolean().default(false),
  allowWithOtherCampaign: z.boolean().default(false),
  festival: z.string().trim().max(120).nullable().default(null),
  timeSlots: z.array(z.object({
    startsAt: z.string().regex(/^\d{2}:\d{2}$/),
    endsAt: z.string().regex(/^\d{2}:\d{2}$/),
  })).max(100).default([]),
  reservationReleaseOnCancellation: z.boolean().default(true),
}).superRefine((configuration, context) => {
  if (configuration.discountType === "percentage" && configuration.discountValue > 100) {
    context.addIssue({ code: "custom", path: ["discountValue"], message: "Percentage discount cannot exceed 100." });
  }
  if (configuration.audience === "selected_customers" && !configuration.customerIds.length) {
    context.addIssue({ code: "custom", path: ["customerIds"], message: "Select at least one customer for a targeted campaign." });
  }
  if (configuration.audience === "segments" && !configuration.segments.length) {
    context.addIssue({ code: "custom", path: ["segments"], message: "Select at least one customer segment." });
  }
});

const campaignFields = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(4000).default(""),
  code: z.string().trim().min(2).max(48).regex(/^[A-Za-z0-9_-]+$/).transform((value) => value.toUpperCase()),
  campaignType: z.enum(["weekly", "monthly", "preorder", "customer", "festival", "birthday"]),
  status: z.enum(["draft", "scheduled", "active", "inactive"]).default("draft"),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  timezone: z.string().trim().min(1).max(64).default("Asia/Kolkata"),
  configuration: campaignConfigurationSchema,
});

export const campaignSchema = campaignFields.superRefine((campaign, context) => {
  if (new Date(campaign.endsAt) <= new Date(campaign.startsAt)) {
    context.addIssue({ code: "custom", path: ["endsAt"], message: "Campaign end must be after its start." });
  }
  if (campaign.configuration.automaticApplication && campaign.campaignType !== "customer") {
    context.addIssue({ code: "custom", path: ["campaignType"], message: "Automatic welcome offers must use the customer campaign type." });
  }
  if (campaign.configuration.automaticApplication && campaign.configuration.audience !== "new_customers") {
    context.addIssue({ code: "custom", path: ["configuration", "audience"], message: "Automatic welcome offers must target new customers." });
  }
  if (campaign.configuration.discountTarget === "delivery_fee" && !campaign.configuration.automaticApplication) {
    context.addIssue({ code: "custom", path: ["configuration", "automaticApplication"], message: "Delivery-fee discounts must be applied automatically." });
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: campaign.timezone }).format();
  } catch {
    context.addIssue({ code: "custom", path: ["timezone"], message: "Choose a valid IANA timezone." });
  }
});

export const campaignUpdateSchema = campaignFields.partial().superRefine((campaign, context) => {
  if (campaign.startsAt && campaign.endsAt && new Date(campaign.endsAt) <= new Date(campaign.startsAt)) {
    context.addIssue({ code: "custom", path: ["endsAt"], message: "Campaign end must be after its start." });
  }
  if (campaign.configuration?.automaticApplication && campaign.campaignType && campaign.campaignType !== "customer") {
    context.addIssue({ code: "custom", path: ["campaignType"], message: "Automatic welcome offers must use the customer campaign type." });
  }
  if (campaign.configuration?.discountTarget === "delivery_fee" &&
      campaign.configuration.automaticApplication === false) {
    context.addIssue({ code: "custom", path: ["configuration", "automaticApplication"], message: "Delivery-fee discounts must be applied automatically." });
  }
  if (campaign.timezone) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: campaign.timezone }).format();
    } catch {
      context.addIssue({ code: "custom", path: ["timezone"], message: "Choose a valid IANA timezone." });
    }
  }
});
export const campaignIdSchema = z.object({ id });
export const campaignStatusSchema = z.object({
  status: z.enum(["scheduled", "active", "paused", "inactive"]),
  reason: z.string().trim().max(500).optional(),
  reactivateAt: z.iso.datetime({ offset: true }).nullable().optional(),
}).superRefine((body, context) => {
  if (body.status === "paused" && !body.reason) {
    context.addIssue({ code: "custom", path: ["reason"], message: "A pause reason is required." });
  }
  if (body.reactivateAt && body.status !== "paused") {
    context.addIssue({ code: "custom", path: ["reactivateAt"], message: "Automatic reactivation can only be set when pausing a campaign." });
  }
  if (body.reactivateAt && new Date(body.reactivateAt) <= new Date()) {
    context.addIssue({ code: "custom", path: ["reactivateAt"], message: "Automatic reactivation must be in the future." });
  }
});
export const campaignBulkStatusSchema = z.object({
  campaignIds: z.array(id).min(1).max(500),
  status: z.enum(["active", "inactive", "paused"]),
  reason: z.string().trim().max(500).optional(),
}).superRefine((body, context) => {
  if (new Set(body.campaignIds.map(String)).size !== body.campaignIds.length) {
    context.addIssue({ code: "custom", path: ["campaignIds"], message: "Campaign IDs must be unique." });
  }
  if (body.status === "paused" && !body.reason) {
    context.addIssue({ code: "custom", path: ["reason"], message: "A pause reason is required." });
  }
});
export const campaignCollectionSchema = z.object({ campaignId: id });
export const campaignValidationSchema = z.object({
  code: z.string().trim().min(2).max(48),
  scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
  fulfillmentType: z.enum(["pickup", "delivery"]),
  addressId: id.optional(),
  items: z.array(z.object({ menuItemId: id, quantity: z.number().int().positive() })).min(1).max(50),
});
export const welcomeOfferValidationSchema = z.object({
  campaignId: id.optional(),
  otherCampaignCode: z.string().trim().min(2).max(48).optional(),
  scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
  fulfillmentType: z.enum(["pickup", "delivery"]),
  addressId: id.optional(),
  items: z.array(z.object({ menuItemId: id, quantity: z.number().int().positive() })).min(1).max(50),
});

export const membershipTiersSchema = z.object({
  tiers: z.array(z.object({
    name: z.string().trim().min(2).max(32).regex(/^[A-Za-z][A-Za-z0-9 _-]*$/),
    minimumMonthlyOrders: z.number().int().min(0).max(10000),
    minimumMonthlySpend: z.number().finite().min(0).max(1_000_000),
    benefits: z.record(z.string(), z.unknown()).default({}),
    isActive: z.boolean().default(true),
  })).min(1).max(20),
});