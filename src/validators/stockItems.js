import { z } from "zod";

export const stockItemBodySchema = z.object({
  image_url: z.string().trim().url().max(2048).nullable().optional(),
}).passthrough();
