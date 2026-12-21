import test from "node:test";
import assert from "node:assert/strict";
import { categoryImageUrlBodySchema } from "../src/validators/categories.js";

test("shared category image URLs accept null or valid URLs up to the column limit", () => {
  assert.equal(categoryImageUrlBodySchema.safeParse({ image_url: null }).success, true);
  assert.equal(categoryImageUrlBodySchema.safeParse({ image_url: "https://example.com/category.png" }).success, true);
  assert.equal(categoryImageUrlBodySchema.safeParse({ image_url: `https://example.com/${"a".repeat(2050)}` }).success, false);
  assert.equal(categoryImageUrlBodySchema.safeParse({ image_url: "not-a-url" }).success, false);
});
