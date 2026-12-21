import { z } from "zod";

const idValue = z.union([
  z.string().trim().regex(/^[1-9]\d*$/),
  z.number().int().positive(),
]);

const recipeIngredientSchema = z.object({
  stock_item_id: idValue,
  quantity: z.number().finite().positive(),
  unit: z.string().trim().min(1).max(24),
  wastage_percent: z.number().finite().min(0).max(100),
  preparation_notes: z.string().trim().max(500).nullable(),
});

export const recipeCreateBodySchema = z.object({
  branch_id: idValue.nullable().optional(),
  menu_item_id: idValue,
  name: z.string().trim().min(1).max(160),
  base_quantity: z.number().finite().positive(),
  base_unit: z.string().trim().min(1).max(24),
  expected_yield: z.number().finite().positive(),
  wastage_percent: z.number().finite().min(0).max(100),
  cooking_time_minutes: z.number().int().min(0).nullable().optional(),
  instructions: z.string().trim().max(10000).nullable().optional(),
  ingredients: z.array(recipeIngredientSchema).min(1).max(100),
});
