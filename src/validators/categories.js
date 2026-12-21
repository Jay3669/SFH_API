import { z } from "zod";

export const categoryImageUrlBodySchema = z.object({
  image_url: z.string().trim().url().max(2048).nullable().optional(),
}).passthrough();
