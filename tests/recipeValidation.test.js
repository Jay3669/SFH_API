import test from "node:test";
import assert from "node:assert/strict";
import { recipeCreateBodySchema } from "../src/validators/recipes.js";

const validRecipe = {
  branch_id: "1",
  menu_item_id: "12",
  name: "Masala Dosa Recipe",
  base_quantity: 1,
  base_unit: "kg",
  expected_yield: 10,
  wastage_percent: 2,
  cooking_time_minutes: 15,
  instructions: "Prepare the filling.",
  ingredients: [{
    stock_item_id: "4",
    quantity: 0.5,
    unit: "kg",
    wastage_percent: 1,
    preparation_notes: null,
  }],
};

test("recipe creation accepts a complete batch and ingredient definition", () => {
  assert.equal(recipeCreateBodySchema.safeParse(validRecipe).success, true);
});

test("recipe creation rejects missing ingredients, invalid quantities, and missing units", () => {
  assert.equal(recipeCreateBodySchema.safeParse({
    ...validRecipe,
    ingredients: [],
  }).success, false);
  assert.equal(recipeCreateBodySchema.safeParse({
    ...validRecipe,
    ingredients: [{ ...validRecipe.ingredients[0], quantity: 0 }],
  }).success, false);
  assert.equal(recipeCreateBodySchema.safeParse({
    ...validRecipe,
    base_unit: "",
  }).success, false);
});
