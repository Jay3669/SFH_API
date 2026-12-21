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
  variants: [{
    name: "Regular",
    price: 90,
    image_url: null,
    fulfillment_type: "prepared",
    stock_item_id: null,
  }],
};

test("menu item groups accept valid prepared and stock-backed variants", () => {
  assert.equal(menuItemGroupBodySchema.safeParse(validGroup).success, true);
  assert.equal(menuItemGroupBodySchema.safeParse({
    ...validGroup,
    variants: [{
      ...validGroup.variants[0],
      fulfillment_type: "stock",
      stock_item_id: "12",
    }],
  }).success, true);
});

test("menu items without variants accept a price and fulfillment type", () => {
  assert.equal(menuItemGroupBodySchema.safeParse({
    ...validGroup,
    price: 90,
    fulfillment_type: "prepared",
    stock_item_id: null,
    variants: [],
  }).success, true);
  assert.equal(menuItemGroupBodySchema.safeParse({
    ...validGroup,
    price: 90,
    fulfillment_type: "stock",
    stock_item_id: "12",
    variants: [],
  }).success, true);
});

test("menu items reject missing single-item price or stock item", () => {
  assert.equal(menuItemGroupBodySchema.safeParse({ ...validGroup, variants: [] }).success, false);
  assert.equal(menuItemGroupBodySchema.safeParse({
    ...validGroup,
    price: 90,
    fulfillment_type: "stock",
    stock_item_id: null,
    variants: [],
  }).success, false);
  assert.equal(menuItemGroupBodySchema.safeParse({
    ...validGroup,
    variants: [{ ...validGroup.variants[0], fulfillment_type: "stock" }],
  }).success, false);
});
