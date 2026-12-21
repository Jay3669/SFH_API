import { z } from "zod";

export const stockUnitBodySchema = z.object({
  code: z.string().trim().min(1).max(24).regex(/^[^\u0000-\u001F\u007F]+$/u),
});
