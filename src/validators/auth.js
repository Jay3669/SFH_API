import { z } from "zod";

export const loginSchema = z.object({
  username: z.string().trim().min(1).optional(),
  identifier: z.string().trim().min(1).optional(),
  email: z.string().email().optional(),
  password: z.string().min(1),
}).refine((value) => value.username || value.identifier || value.email, "identifier is required");

export const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

export const registerSchema = z.object({
  first_name: z.string().trim().min(1),
  last_name: z.string().trim().optional().nullable(),
  email: z.string().email(),
  phone_number: z.string().trim().optional().nullable(),
  password: z.string().min(8),
  role: z.enum(["Admin","Manager","Employee","Customer"]).optional(),
  status: z.enum(["active","inactive"]).optional(),
});
