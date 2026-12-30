import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { sequelize } from "../src/config/database.js";
import {
  customerAddressSchema,
  customerCartSchema,
  customerOrderSchema,
  customerOrderingSettingsSchema,
  customerRegistrationSchema,
} from "../src/validators/customerOrdering.js";
import {
  distanceInKm,
  areMenuItemsAvailableAtBranch,
  getAvailableMenuItemIds,
  chooseFulfillmentBranch,
  lockCustomerOrderBranch,
  publicCustomerConfig,
} from "../src/services/customerOrdering.js";

const baseSettings = {
  enabled: true,
  pickupEnabled: true,
  deliveryEnabled: true,
  taxRate: 5,
  discountPercent: 10,
  minimumOrder: 100,
  deliveryCharge: 20,
  deliveryRadiusKm: 8,
  paymentMethods: {
    payAtRestaurant: true,
    cashOnDelivery: true,
    upi: true,
  },
  upi: { id: "surya@upi", qrImageUrl: "", instructions: "Pay and submit your reference." },
  branches: [{
    branchId: "1",
    priority: 1,
    latitude: 17.4,
    longitude: 78.4,
    pickupEnabled: true,
    deliveryEnabled: true,
    maxOpenOrders: 20,
  }],
};

test("customer registration requires at least one contact method and cannot choose a role", () => {
  assert.equal(customerRegistrationSchema.safeParse({
    first_name: "Surya",
    email: "customer@example.com",
    password: "goodpassword",
  }).success, true);
  assert.equal(customerRegistrationSchema.safeParse({
    first_name: "Surya",
    email: "customer@example.com",
    birth_date: "1995-04-12",
    password: "goodpassword",
  }).success, true);
  assert.equal(customerRegistrationSchema.safeParse({
    first_name: "Surya",
    email: "customer@example.com",
    birth_date: "12-04-1995",
    password: "goodpassword",
  }).success, false);
  assert.equal(customerRegistrationSchema.safeParse({
    first_name: "Surya",
    password: "goodpassword",
  }).success, false);
  const roleAttempt = customerRegistrationSchema.safeParse({
    first_name: "Surya",
    email: "customer@example.com",
    password: "goodpassword",
    role: "Admin",
  });
  assert.equal(roleAttempt.success, true);
  assert.equal("role" in roleAttempt.data, false);
});

test("customer orders enforce fulfillment-specific payment rules", () => {
  const base = {
    paymentMethod: "upi",
    items: [{ menuItemId: "12", quantity: 2 }],
    idempotencyKey: "checkout-unique-0001",
  };
  assert.equal(customerOrderSchema.safeParse({ ...base, fulfillmentType: "pickup" }).success, true);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "pickup",
    items: [{ menuItemId: "12", quantity: 5 }],
  }).success, true);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "pickup",
    items: [{ menuItemId: "12", quantity: 6 }],
  }).success, false);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "delivery",
    paymentMethod: "cash_on_delivery",
    addressId: "8",
  }).success, true);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "delivery",
  }).success, false);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "pickup",
    paymentMethod: "cash_on_delivery",
  }).success, false);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "pickup",
    items: [
      { menuItemId: "12", quantity: 2 },
      { menuItemId: 12, quantity: 1 },
    ],
  }).success, false);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "delivery",
    addressId: "8",
    deliveryInstructions: "Call on arrival",
  }).success, true);
  assert.equal(customerOrderSchema.safeParse({
    ...base,
    fulfillmentType: "delivery",
    addressId: "8",
    deliveryInstructions: "x".repeat(501),
  }).success, false);
});

test("customer carts allow clearing but reject duplicate items and invalid quantities", () => {
  assert.equal(customerCartSchema.safeParse({ items: [] }).success, true);
  assert.equal(customerCartSchema.safeParse({
    items: [{ menuItemId: "12", quantity: 2 }],
  }).success, true);
  assert.equal(customerCartSchema.safeParse({
    items: [
      { menuItemId: "12", quantity: 2 },
      { menuItemId: 12, quantity: 1 },
    ],
  }).success, false);
  assert.equal(customerCartSchema.safeParse({
    items: [{ menuItemId: "12", quantity: 5 }],
  }).success, true);
  assert.equal(customerCartSchema.safeParse({
    items: [{ menuItemId: "12", quantity: 6 }],
  }).success, false);
  assert.equal(customerCartSchema.safeParse({
    fulfillmentType: "delivery",
    addressId: "8",
    items: [{ menuItemId: "12", quantity: 2 }],
  }).success, true);
  assert.equal(customerCartSchema.safeParse({
    fulfillmentType: "pickup",
    addressId: "8",
    items: [{ menuItemId: "12", quantity: 2 }],
  }).success, false);
});

test("delivery addresses require coordinates within geographic bounds", () => {
  assert.equal(customerAddressSchema.safeParse({
    label: "Home",
    recipient_name: "Customer",
    phone_number: "9876543210",
    address_line_1: "1 Main Road",
    city: "Hyderabad",
    state: "Telangana",
    postal_code: "500001",
    latitude: 17.4,
    longitude: 78.4,
  }).success, true);
  assert.equal(customerAddressSchema.safeParse({
    label: "Home",
    recipient_name: "Customer",
    phone_number: "9876543210",
    address_line_1: "1 Main Road",
    city: "Hyderabad",
    state: "Telangana",
    postal_code: "500001",
    latitude: 100,
    longitude: 78.4,
  }).success, false);
});

test("customer ordering settings require configured UPI and branch routing", () => {
  assert.equal(customerOrderingSettingsSchema.safeParse(baseSettings).success, true);
  assert.equal(customerOrderingSettingsSchema.safeParse({
    ...baseSettings,
    paymentMethods: { ...baseSettings.paymentMethods, upi: false },
    upi: { id: "", qrImageUrl: "", instructions: "" },
  }).success, true);
  assert.equal(customerOrderingSettingsSchema.safeParse({
    ...baseSettings,
    upi: { id: "", qrImageUrl: "", instructions: "" },
  }).success, false);
});

test("customer ordering settings accept valid direct QR images and reject invalid image data", () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString("base64");
  const qrImageUrl = `data:image/png;base64,${png}`;
  assert.equal(customerOrderingSettingsSchema.safeParse({
    ...baseSettings,
    upi: { ...baseSettings.upi, id: "", qrImageUrl },
  }).success, true);
  const config = publicCustomerConfig({
    ...baseSettings,
    upi: { ...baseSettings.upi, id: "", qrImageUrl },
  });
  assert.equal(config.upi.qrImageUrl, qrImageUrl);
  assert.equal(customerOrderingSettingsSchema.safeParse({
    ...baseSettings,
    upi: { ...baseSettings.upi, qrImageUrl: "https://example.com/qr.png" },
  }).success, true);
  assert.equal(customerOrderingSettingsSchema.safeParse({
    ...baseSettings,
    upi: { ...baseSettings.upi, id: "", qrImageUrl: "data:image/png;base64,invalid" },
  }).success, false);
  assert.equal(customerOrderingSettingsSchema.safeParse({
    ...baseSettings,
    upi: { ...baseSettings.upi, id: "", qrImageUrl: `data:image/png;base64,${"a".repeat(700_000)}` },
  }).success, false);
});

test("public customer configuration omits branch routing and hides incomplete UPI details", () => {
  const config = publicCustomerConfig({
    ...baseSettings,
    paymentMethods: { ...baseSettings.paymentMethods, upi: false },
  });
  assert.equal("branches" in config, false);
  assert.equal("branchId" in config, false);
  assert.equal(config.upi, null);
});

test("branch distance uses great-circle distance in kilometers", () => {
  const distance = distanceInKm(
    { latitude: 17.385, longitude: 78.4867 },
    { latitude: 17.385, longitude: 78.4867 },
  );
  assert.equal(distance, 0);
});

test("delivery orders report when the selected address is outside configured coverage", async () => {
  const query = mock.method(sequelize, "query", async () => [{ id: "1" }]);

  try {
    await assert.rejects(
      chooseFulfillmentBranch({
        settings: {
          ...baseSettings,
          branches: [{
            ...baseSettings.branches[0],
            latitude: 17.4,
            longitude: 78.4,
          }],
        },
        fulfillmentType: "delivery",
        address: { latitude: 19, longitude: 78.4 },
        items: [{ menuItemId: "12", quantity: 1 }],
        transaction: {},
      }),
      (error) => {
        assert.equal(error.status, 409);
        assert.match(error.message, /outside the delivery area/);
        return true;
      },
    );
  } finally {
    query.mock.restore();
  }
});

test("menu availability query expands branch IDs into a PostgreSQL array", async () => {
  let statement;
  let replacements;
  const query = mock.method(sequelize, "query", async (sql, options) => {
    statement = sql;
    replacements = options.replacements;
    return [{ menu_item_id: "12" }];
  });

  try {
    const availableItems = await getAvailableMenuItemIds(["12"], ["3", "4"]);

    assert.match(statement, /UNNEST\(ARRAY\[:branchIds\]::BIGINT\[\]\)/);
    assert.match(statement, /\)\)\) AS available\s+FROM menu_items/);
    assert.deepEqual(replacements, { menuItemIds: ["12"], branchIds: ["3", "4"] });
    assert.deepEqual([...availableItems], ["12"]);
  } finally {
    query.mock.restore();
  }
});

test("cart availability checks the full item set, branch, activity, and requested quantities", async () => {
  let statement;
  let replacements;
  let available = true;
  const query = mock.method(sequelize, "query", async (sql, options) => {
    statement = sql;
    replacements = options.replacements;
    return [{ available }];
  });

  try {
    const items = [
      { menuItemId: "12", quantity: 2 },
      { menuItemId: "13", quantity: 4 },
    ];
    assert.equal(await areMenuItemsAvailableAtBranch(items, "3", {}), true);
    assert.match(statement, /item\.is_active = true/);
    assert.match(statement, /recipe\.branch_id IS NULL OR recipe\.branch_id = :branchId/);
    assert.match(statement, /stock\.available_balance </);
    assert.match(statement, /stock_item\.is_active = false/);
    assert.match(statement, /ingredient\.quantity_base \* requested\.quantity/);
    assert.deepEqual(replacements, {
      menuItemIds: ["12", "13"],
      quantities: [2, 4],
      branchId: "3",
    });
    available = false;
    assert.equal(await areMenuItemsAvailableAtBranch(items, "3", {}), false);
  } finally {
    query.mock.restore();
  }
});

test("customer order branch lock provides the branch-local business date", async () => {
  let statement;
  let options;
  const query = mock.method(sequelize, "query", async (sql, queryOptions) => {
    statement = sql;
    options = queryOptions;
    return [{ id: "3", business_date: "2026-12-26" }];
  });

  try {
    const transaction = {};
    const branch = await lockCustomerOrderBranch("3", transaction);

    assert.match(statement, /now\(\)\s+AT TIME ZONE timezone/);
    assert.match(statement, /FOR UPDATE/);
    assert.deepEqual(options.replacements, { branchId: "3" });
    assert.equal(options.transaction, transaction);
    assert.deepEqual(branch, { id: "3", business_date: "2026-12-26" });
  } finally {
    query.mock.restore();
  }
});
