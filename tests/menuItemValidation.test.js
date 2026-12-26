import test from "node:test";
import assert from "node:assert/strict";
import { menuItemGroupBodySchema } from "../src/validators/menuItems.js";

const validGroup = {
  branch_id: "1",
  category_id: "2",
  name: "Dosa",
  description: null,
  image_url: null,
  display_order: 1,
  is_vegetarian: true,
  price: 90,
  fulfillment_type: "prepared",
  stock_item_id: null,
};

test("menu items accept valid prepared fulfillment", () => {
  assert.equal(menuItemGroupBodySchema.safeParse(validGroup).success, true);
});

test("menu items accept a stock-backed fulfillment type", () => {
  assert.equal(menuItemGroupBodySchema.safeParse({
    ...validGroup,
    fulfillment_type: "stock",
    stock_item_id: "12",
  }).success, true);
});

test("menu items reject missing price or stock item", () => {
  assert.equal(menuItemGroupBodySchema.safeParse({ ...validGroup, price: undefined }).success, false);
  assert.equal(menuItemGroupBodySchema.safeParse({
    ...validGroup,
    fulfillment_type: "stock",
    stock_item_id: null,
  }).success, false);
});
