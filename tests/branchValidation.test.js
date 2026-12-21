import test from "node:test";
import assert from "node:assert/strict";
import { branchIdSchema, branchUpdateSchema } from "../src/validators/branches.js";

test("branch update accepts contact changes and ignores immutable branch codes", () => {
  const parsed = branchUpdateSchema.parse({
    name: "  Main Branch  ",
    code: "BB99",
    address: "  Central Street  ",
    phone: " 123456789 ",
    email: " branch@example.com ",
  });

  assert.deepEqual(parsed, {
    name: "Main Branch",
    address: "Central Street",
    phone: "123456789",
    email: "branch@example.com",
  });
});

test("branch update rejects invalid IDs and malformed contact details", () => {
  assert.equal(branchIdSchema.safeParse({ id: "0" }).success, false);
  assert.equal(branchUpdateSchema.safeParse({
    name: "Main Branch",
    address: null,
    phone: "x".repeat(33),
    email: "not-an-email",
  }).success, false);
});
