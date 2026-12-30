import { z } from "zod";

const idValue = z.union([
  z.string().trim().regex(/^[1-9]\d*$/),
  z.number().int().positive(),
]);

const qrImage = z.string().trim().max(700_000).refine((value) => {
  if (!value) return true;
  if (!value.startsWith("data:")) return value.length <= 2048;

  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return false;
  const image = Buffer.from(match[2], "base64");
  if (!image.length || image.length > 500 * 1024 || image.toString("base64") !== match[2]) return false;

  if (match[1] === "jpeg") return image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  if (match[1] === "png") {
    return image.length >= 8 &&
      image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  return image.length >= 12 &&
    image.toString("ascii", 0, 4) === "RIFF" &&
    image.toString("ascii", 8, 12) === "WEBP";
}, {
  message: "QR image must be a URL or a valid JPEG, PNG, or WebP image no larger than 500 KB.",
});

export const customerRegistrationSchema = z.object({
  first_name: z.string().trim().min(1).max(80),
  last_name: z.string().trim().max(80).nullable().optional(),
  email: z.string().trim().email().max(255).optional(),
  phone_number: z.string().trim().min(7).max(24).optional(),
  birth_date: z.iso.date().nullable().optional(),
  password: z.string().min(8).max(128),
}).refine((body) => body.email || body.phone_number, {
  message: "An email address or phone number is required.",
});

export const customerProfileSchema = z.object({
  first_name: z.string().trim().min(1).max(80),
  last_name: z.string().trim().max(80).nullable(),
  email: z.string().trim().email().max(255).nullable(),
  phone_number: z.string().trim().min(7).max(24).nullable(),
  birth_date: z.iso.date().nullable().optional(),
});

export const customerAddressSchema = z.object({
  label: z.string().trim().min(1).max(80),
  address_type: z.enum(["home", "work", "other"]).optional(),
  recipient_name: z.string().trim().min(1).max(160),
  phone_number: z.string().trim().min(7).max(24),
  address_line_1: z.string().trim().min(1).max(255),
  address_line_2: z.string().trim().max(255).nullable().optional(),
  building_name: z.string().trim().max(255).nullable().optional(),
  landmark: z.string().trim().max(255).nullable().optional(),
  area: z.string().trim().max(255).nullable().optional(),
  district: z.string().trim().max(255).nullable().optional(),
  city: z.string().trim().min(1).max(120),
  state: z.string().trim().min(1).max(120),
  country: z.string().trim().min(1).max(120).optional(),
  postal_code: z.string().trim().min(3).max(16),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  location_accuracy: z.number().finite().min(0).max(100000).nullable().optional(),
  location_timestamp: z.iso.datetime({ offset: true }).nullable().optional(),
  is_default: z.boolean().optional(),
});

export const locationDetectSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracy: z.number().finite().min(0).max(100000).optional(),
  timestamp: z.iso.datetime({ offset: true }).nullable().optional(),
});

export const locationAddressSchema = z.object({
  address_type: z.enum(["home", "work", "other"]).optional(),
  recipient_name: z.string().trim().min(1).max(160).optional(),
  recipient_phone: z.string().trim().min(7).max(24).optional(),
  address_line: z.string().trim().min(1).max(255),
  building_name: z.string().trim().max(255).nullable().optional(),
  landmark: z.string().trim().max(255).nullable().optional(),
  area: z.string().trim().max(255).nullable().optional(),
  city: z.string().trim().min(1).max(120),
  district: z.string().trim().max(255).nullable().optional(),
  state: z.string().trim().min(1).max(120),
  country: z.string().trim().min(1).max(120).default("India"),
  pincode: z.string().trim().min(3).max(16),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  is_default: z.boolean().optional(),
});

export const customerOrderSchema = z.object({
  fulfillmentType: z.enum(["pickup", "delivery"]),
  paymentMethod: z.enum(["pay_at_restaurant", "cash_on_delivery", "upi"]),
  addressId: idValue.optional(),
  deliveryInstructions: z.string().trim().max(500).optional(),
  scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
  campaignCode: z.string().trim().min(2).max(48).optional(),
  welcomeCampaignId: idValue.optional(),
  items: z.array(z.object({
    menuItemId: idValue,
    quantity: z.number().int().min(1).max(5),
  })).min(1).max(50),
  idempotencyKey: z.string().trim().min(8).max(120),
}).superRefine((order, context) => {
  if (order.scheduledAt && new Date(order.scheduledAt).getTime() <= Date.now()) {
    context.addIssue({ code: "custom", path: ["scheduledAt"], message: "Scheduled orders must be in the future." });
  }
  const menuItemIds = new Set();
  order.items.forEach((item, index) => {
    const menuItemId = String(item.menuItemId);
    if (menuItemIds.has(menuItemId)) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "menuItemId"],
        message: "Each menu item can only appear once in an order.",
      });
    }
    menuItemIds.add(menuItemId);
  });
  if (order.fulfillmentType === "delivery" && order.addressId == null) {
    context.addIssue({ code: "custom", path: ["addressId"], message: "A delivery address is required." });
  }
  if (order.fulfillmentType === "pickup" && order.paymentMethod === "cash_on_delivery") {
    context.addIssue({ code: "custom", path: ["paymentMethod"], message: "Cash on delivery is only available for delivery orders." });
  }
  if (order.fulfillmentType === "delivery" && order.paymentMethod === "pay_at_restaurant") {
    context.addIssue({ code: "custom", path: ["paymentMethod"], message: "Pay at restaurant is only available for pickup orders." });
  }
});

export const customerCartSchema = z.object({
  items: z.array(z.object({
    menuItemId: idValue,
    quantity: z.number().int().min(1).max(5),
  })).max(50),
  fulfillmentType: z.enum(["pickup", "delivery"]).optional(),
  addressId: idValue.optional(),
}).superRefine((cart, context) => {
  if (cart.addressId != null && cart.fulfillmentType !== "delivery") {
    context.addIssue({
      code: "custom",
      path: ["addressId"],
      message: "A delivery address can only be supplied for delivery carts.",
    });
  }
  const menuItemIds = new Set();
  cart.items.forEach((item, index) => {
    const menuItemId = String(item.menuItemId);
    if (menuItemIds.has(menuItemId)) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "menuItemId"],
        message: "Each menu item can only appear once in the cart.",
      });
    }
    menuItemIds.add(menuItemId);
  });
});

export const customerOrderIdSchema = z.object({ id: idValue });

export const customerPaymentProofSchema = z.object({
  transactionReference: z.string().trim().max(120).nullable().optional(),
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  imageBase64: z.string().min(1).max(7_000_000),
});

export const customerOrderAdminUpdateSchema = z.object({
  status: z.enum(["CONFIRMED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "COMPLETED", "CANCELLED"]).optional(),
  paymentStatus: z.enum(["PAID", "FAILED", "REFUNDED"]).optional(),
  verificationNote: z.string().trim().max(500).nullable().optional(),
}).refine((body) => body.status !== undefined || body.paymentStatus !== undefined, {
  message: "An order status or payment status update is required.",
});

export const customerOrderingSettingsSchema = z.object({
  enabled: z.boolean(),
  pickupEnabled: z.boolean(),
  deliveryEnabled: z.boolean(),
  taxRate: z.number().finite().min(0).max(100),
  discountPercent: z.number().finite().min(0).max(100),
  minimumOrder: z.number().finite().min(0).max(1_000_000),
  deliveryCharge: z.number().finite().min(0).max(100_000),
  deliveryRadiusKm: z.number().finite().min(0).max(500),
  paymentMethods: z.object({
    payAtRestaurant: z.boolean(),
    cashOnDelivery: z.boolean(),
    upi: z.boolean(),
  }),
  upi: z.object({
    id: z.string().trim().max(120),
    qrImageUrl: qrImage,
    instructions: z.string().trim().max(1000),
  }),
  branches: z.array(z.object({
    branchId: idValue,
    priority: z.number().int().min(0).max(100_000),
    latitude: z.number().finite().min(-90).max(90).nullable(),
    longitude: z.number().finite().min(-180).max(180).nullable(),
    pickupEnabled: z.boolean(),
    deliveryEnabled: z.boolean(),
    maxOpenOrders: z.number().int().min(0).max(100_000),
  })).max(100),
}).superRefine((settings, context) => {
  if (settings.enabled && settings.pickupEnabled &&
      !settings.branches.some((branch) => branch.pickupEnabled)) {
    context.addIssue({
      code: "custom",
      path: ["branches"],
      message: "Enable pickup routing for at least one active branch.",
    });
  }
  if (settings.enabled && settings.deliveryEnabled) {
    if (settings.deliveryRadiusKm <= 0) {
      context.addIssue({
        code: "custom",
        path: ["deliveryRadiusKm"],
        message: "Set a delivery radius before enabling delivery.",
      });
    }
    if (!settings.branches.some((branch) =>
      branch.deliveryEnabled && branch.latitude != null && branch.longitude != null)) {
      context.addIssue({
        code: "custom",
        path: ["branches"],
        message: "Configure delivery coordinates for at least one branch.",
      });
    }
  }
  if (settings.enabled && settings.paymentMethods.upi &&
      !settings.upi.id && !settings.upi.qrImageUrl) {
    context.addIssue({
      code: "custom",
      path: ["upi"],
      message: "Configure a UPI ID or QR image before enabling UPI payments.",
    });
  }
});
