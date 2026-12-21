import { z } from "zod";

const reason = z.string().trim().min(1).max(255);
const positiveQuantity = z.number().finite().positive();
const countedQuantity = z.number().finite().min(0);

export const stockMovementBodySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("in"),
    quantity: positiveQuantity,
    total_cost: z.number().finite().nonnegative(),
    reason,
  }),
  z.object({
    type: z.literal("out"),
    quantity: positiveQuantity,
    reason,
  }),
  z.object({
    type: z.literal("count"),
    quantity: countedQuantity,
    reason,
  }),
]);
