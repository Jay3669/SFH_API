import test from "node:test";
import assert from "node:assert/strict";
import { stockMovementBodySchema } from "../src/validators/stockMovements.js";

test("stock receipts require a positive quantity, total cost, and reason", () => {
  assert.equal(stockMovementBodySchema.safeParse({
    type: "in",
    quantity: 2,
    total_cost: 12.5,
    reason: "Supplier delivery",
    branch_id: "7",
  }).success, true);
  assert.equal(stockMovementBodySchema.safeParse({
    type: "out",
    quantity: 1,
    reason: "Kitchen issue",
    branch_id: "0",
  }).success, false);
  assert.equal(stockMovementBodySchema.safeParse({
    type: "in",
    quantity: 0,
    total_cost: 12.5,
    reason: "Supplier delivery",
  }).success, false);
  assert.equal(stockMovementBodySchema.safeParse({
    type: "in",
    quantity: 2,
    total_cost: -1,
    reason: "Supplier delivery",
  }).success, false);
});

test("stock issues need a positive quantity and counted balance may be zero", () => {
  assert.equal(stockMovementBodySchema.safeParse({
    type: "out",
    quantity: 1,
    reason: "Kitchen issue",
  }).success, true);
  assert.equal(stockMovementBodySchema.safeParse({
    type: "count",
    quantity: 0,
    reason: "Physical count",
  }).success, true);
  assert.equal(stockMovementBodySchema.safeParse({
    type: "out",
    quantity: 1,
    reason: "   ",
  }).success, false);
});
