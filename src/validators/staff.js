import { z } from "zod";

const staffRoles = ["manager", "cashier", "employee"];
const optionalContact = z.string().trim().max(24).nullable().optional();

export const staffBranchQuerySchema = z.object({
  branch_id: z.string().regex(/^[1-9]\d*$/),
});

export const staffCreateSchema = z.object({
  first_name: z.string().trim().min(1).max(80),
  last_name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(255).nullable().optional(),
  phone_number: optionalContact,
  role: z.enum(staffRoles),
  roles: z.array(z.enum(staffRoles)).min(1),
  branch_id: z.string().regex(/^[1-9]\d*$/),
  profile: z.object({
    joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    employmentStatus: z.enum(["active", "on_leave", "inactive"]).optional(),
    employmentType: z.string().trim().max(40).optional(),
    address: z.string().trim().max(2000).nullable().optional(),
    gender: z.string().trim().max(40).nullable().optional(),
    dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    alternatePhone: optionalContact,
  }).default({}),
}).superRefine((value, context) => {
  if (!value.email && !value.phone_number) {
    context.addIssue({
      code: "custom",
      path: ["email"],
      message: "An email address or phone number is required.",
    });
  }
});

const staffOnboardingDraftFormSchema = z.object({
  firstName: z.string().max(80),
  lastName: z.string().max(80),
  gender: z.string().max(40),
  dob: z.string().max(40),
  email: z.string().max(255),
  phone: z.string().max(24),
  alternatePhone: z.string().max(24),
  employeeId: z.string().max(40),
  joiningDate: z.string().max(40),
  employmentType: z.string().max(40),
  status: z.enum(["active", "on_leave", "inactive"]),
  door: z.string().max(120),
  street: z.string().max(240),
  city: z.string().max(160),
  district: z.string().max(160),
  state: z.string().max(160),
  country: z.string().max(100),
  pin: z.string().max(20),
});

export const staffOnboardingDraftSchema = z.object({
  form: staffOnboardingDraftFormSchema,
  selected: z.record(z.string(), z.union([z.number(), z.literal("")]))
    .refine((roles) => Object.keys(roles).length <= 3
      && Object.keys(roles).every((role) => ["manager", "cashier", "employee"].includes(role))),
  step: z.number().int().min(0).max(4),
  highestStep: z.number().int().min(0).max(4),
  branchId: z.string().regex(/^(|[1-9]\d*)$/),
});

export const staffOnboardingDraftBodySchema = z.object({
  draft: staffOnboardingDraftSchema,
});

const staffIdParamsSchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/).max(19)
    .refine((value) => value.length < 19 || value <= "9223372036854775807"),
});

export const staffDraftParamsSchema = staffIdParamsSchema;
export const staffPasswordParamsSchema = staffIdParamsSchema;
export const staffPasswordBodySchema = z.object({
  password: z.string().min(8).max(72)
    .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password must not exceed 72 UTF-8 bytes."),
});
