import test from "node:test";
import assert from "node:assert/strict";
import {
  staffCreateSchema,
  staffDraftParamsSchema,
  staffOnboardingDraftBodySchema,
  staffPasswordBodySchema,
} from "../src/validators/staff.js";

test("staff onboarding accepts contact details and strips caller-supplied passwords", () => {
  const parsed = staffCreateSchema.parse({
    first_name: "Sam",
    last_name: "Rao",
    email: null,
    phone_number: "9876543210",
    role: "employee",
    roles: ["employee"],
    branch_id: "1",
    password: "caller-supplied-password",
    profile: { employmentStatus: "active" },
  });

  assert.equal(parsed.phone_number, "9876543210");
  assert.equal("password" in parsed, false);
});

test("staff onboarding requires a valid contact, branch, and role", () => {
  const result = staffCreateSchema.safeParse({
    first_name: "Sam",
    last_name: "Rao",
    email: null,
    phone_number: null,
    role: "employee",
    roles: ["employee"],
    branch_id: "0",
  });

  assert.equal(result.success, false);
});

test("staff onboarding drafts accept the wizard data and strip unrecognized secrets", () => {
  const parsed = staffOnboardingDraftBodySchema.parse({
    draft: {
      form: {
        firstName: "Sam",
        lastName: "Rao",
        gender: "",
        dob: "",
        email: "sam@example.com",
        phone: "",
        alternatePhone: "",
        employeeId: "",
        joiningDate: "2026-12-19",
        employmentType: "full_time",
        status: "active",
        door: "",
        street: "",
        city: "",
        district: "",
        state: "",
        country: "India",
        pin: "",
        password: "must-not-be-saved",
      },
      selected: { employee: 0 },
      step: 1,
      highestStep: 2,
      branchId: "1",
    },
  });

  assert.equal("password" in parsed.draft.form, false);
  assert.equal(parsed.draft.form.firstName, "Sam");
});

test("staff onboarding drafts reject invalid wizard progress and branch IDs", () => {
  const result = staffOnboardingDraftBodySchema.safeParse({
    draft: {
      form: {
        firstName: "",
        lastName: "",
        gender: "",
        dob: "",
        email: "",
        phone: "",
        alternatePhone: "",
        employeeId: "",
        joiningDate: "",
        employmentType: "full_time",
        status: "active",
        door: "",
        street: "",
        city: "",
        district: "",
        state: "",
        country: "India",
        pin: "",
      },
      selected: {},
      step: 5,
      highestStep: 1,
      branchId: "0",
    },
  });

  assert.equal(result.success, false);
});

test("staff onboarding drafts reject unsupported role keys", () => {
  const result = staffOnboardingDraftBodySchema.safeParse({
    draft: {
      form: {
        firstName: "",
        lastName: "",
        gender: "",
        dob: "",
        email: "",
        phone: "",
        alternatePhone: "",
        employeeId: "",
        joiningDate: "",
        employmentType: "full_time",
        status: "active",
        door: "",
        street: "",
        city: "",
        district: "",
        state: "",
        country: "India",
        pin: "",
      },
      selected: { admin: 0 },
      step: 0,
      highestStep: 0,
      branchId: "",
    },
  });

  assert.equal(result.success, false);
});

test("staff onboarding draft IDs must fit PostgreSQL BIGINT", () => {
  assert.equal(staffDraftParamsSchema.safeParse({ id: "9223372036854775807" }).success, true);
  assert.equal(staffDraftParamsSchema.safeParse({ id: "9223372036854775808" }).success, false);
});

test("staff password changes require a strong bcrypt-compatible password length", () => {
  assert.equal(staffPasswordBodySchema.safeParse({ password: "safe-pass-123" }).success, true);
  assert.equal(staffPasswordBodySchema.safeParse({ password: "short" }).success, false);
  assert.equal(staffPasswordBodySchema.safeParse({ password: "é".repeat(37) }).success, false);
});
