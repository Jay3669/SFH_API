import { z } from "zod";

const reason = z.string().trim().min(1).max(255);
const positiveQuantity = z.number().finite().positive();
const countedQuantity = z.number().finite().min(0);
const branchId = z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]).optional();

export const stockMovementBodySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("in"),
    quantity: positiveQuantity,
    total_cost: z.number().finite().nonnegative(),
    reason,
    branch_id: branchId,
  }),
  z.object({
    type: z.literal("out"),
    quantity: positiveQuantity,
    reason,
    branch_id: branchId,
  }),
  z.object({
    type: z.literal("count"),
    quantity: countedQuantity,
    reason,
    branch_id: branchId,
  }),
]);
