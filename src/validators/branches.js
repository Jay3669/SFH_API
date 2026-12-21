import { z } from "zod";

export const branchIdSchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/),
});

export const branchUpdateSchema = z.object({
  name: z.string().trim().min(1).max(160),
  address: z.string().trim().max(2000).nullable(),
  phone: z.string().trim().max(32).nullable(),
  email: z.string().trim().email().max(255).nullable(),
});
