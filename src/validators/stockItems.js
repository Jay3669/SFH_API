import { z } from "zod";

const nonnegativeNumeric = z.union([
  z.number().finite().nonnegative(),
  z.string().regex(/^\d+(\.\d+)?$/),
]);

export const stockItemBodySchema = z.object({
  image_url: z.string().trim().url().max(2048).nullable().optional(),
  category_id: z.union([
    z.string().regex(/^[1-9]\d*$/),
    z.number().int().positive(),
  ]).nullable().optional(),
  sku: z.string().trim().max(64).nullable().optional(),
  branch_id: z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]).optional(),
  branch_ids: z.array(z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]))
    .min(1)
    .refine((ids) => new Set(ids.map(String)).size === ids.length, "Branch IDs must be unique.")
    .optional(),
  available_balance: nonnegativeNumeric.optional(),
  average_unit_cost: nonnegativeNumeric.optional(),
  reorder_level: nonnegativeNumeric.optional(),
}).passthrough();
