import test from "node:test";
import assert from "node:assert/strict";
import { stockItemBodySchema } from "../src/validators/stockItems.js";

test("stock item image URLs accept null or valid URLs up to the column limit", () => {
  assert.equal(stockItemBodySchema.safeParse({ image_url: null }).success, true);
  assert.equal(stockItemBodySchema.safeParse({ image_url: "https://example.com/stock.png" }).success, true);
  assert.equal(stockItemBodySchema.safeParse({ image_url: `https://example.com/${"a".repeat(2050)}` }).success, false);
  assert.equal(stockItemBodySchema.safeParse({ image_url: "not-a-url" }).success, false);
});
