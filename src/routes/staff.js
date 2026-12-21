import bcrypt from "bcrypt";
import crypto from "node:crypto";
import { Router } from "express";
import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import User from "../models/User.js";
import { validate } from "../middlewares/validate.js";
import { getNextEmployeeId } from "../utils/employeeId.js";
import {
  staffBranchQuerySchema,
  staffCreateSchema,
  staffDraftParamsSchema,
  staffOnboardingDraftBodySchema,
  staffPasswordBodySchema,
  staffPasswordParamsSchema,
} from "../validators/staff.js";
import { publishRecordAction } from "../services/notificationService.js";

const router = Router();
router.use(authenticate);
const roleSlugs = new Map([
  ["employee", "Employee"],
  ["manager", "Manager"],
  ["cashier", "Cashier"],
]);

router.get("/drafts", requireRoles("Admin"), async (req, res, next) => {
  try {
    const drafts = await sequelize.query(
      `SELECT id, data, created_at, updated_at
         FROM staff_onboarding_drafts
        WHERE created_by = :createdBy
        ORDER BY updated_at DESC, id DESC`,
      { replacements: { createdBy: req.user.id }, type: QueryTypes.SELECT },
    );
    return success(res, HTTP_STATUS.OK, "Staff onboarding drafts retrieved.", drafts.map((draft) => ({
      id: String(draft.id),
      draft: draft.data,
      createdAt: draft.created_at,
      updatedAt: draft.updated_at,
    })));
  } catch (error) { return next(error); }
});

router.post(
  "/drafts",
  requireRoles("Admin"),
  validate(staffOnboardingDraftBodySchema),
  async (req, res, next) => {
    try {
      const [draft] = await sequelize.query(
        `INSERT INTO staff_onboarding_drafts(created_by, data)
         VALUES (:createdBy, CAST(:data AS jsonb))
         RETURNING id, data, created_at, updated_at`,
        {
          replacements: { createdBy: req.user.id, data: JSON.stringify(req.body.draft) },
          type: QueryTypes.SELECT,
        },
      );
      return success(res, HTTP_STATUS.CREATED, "Staff onboarding draft saved.", {
        id: String(draft.id),
        draft: draft.data,
        createdAt: draft.created_at,
        updatedAt: draft.updated_at,
      });
    } catch (error) { return next(error); }
  },
);

router.put(
  "/drafts/:id",
  requireRoles("Admin"),
  validate(staffDraftParamsSchema, "params"),
  validate(staffOnboardingDraftBodySchema),
  async (req, res, next) => {
    try {
      const [draft] = await sequelize.query(
        `UPDATE staff_onboarding_drafts
            SET data = CAST(:data AS jsonb), updated_at = now()
          WHERE id = :id AND created_by = :createdBy
        RETURNING id, data, created_at, updated_at`,
        {
          replacements: {
            id: req.params.id,
            createdBy: req.user.id,
            data: JSON.stringify(req.body.draft),
          },
          type: QueryTypes.SELECT,
        },
      );
      if (!draft) return failure(res, HTTP_STATUS.NOT_FOUND, "Staff onboarding draft not found.");
      return success(res, HTTP_STATUS.OK, "Staff onboarding draft updated.", {
        id: String(draft.id),
        draft: draft.data,
        createdAt: draft.created_at,
        updatedAt: draft.updated_at,
      });
    } catch (error) { return next(error); }
  },
);

router.delete(
  "/drafts/:id",
  requireRoles("Admin"),
  validate(staffDraftParamsSchema, "params"),
  async (req, res, next) => {
    try {
      const [draft] = await sequelize.query(
        `DELETE FROM staff_onboarding_drafts
          WHERE id = :id AND created_by = :createdBy
        RETURNING id`,
        { replacements: { id: req.params.id, createdBy: req.user.id }, type: QueryTypes.SELECT },
      );
      if (!draft) return failure(res, HTTP_STATUS.NOT_FOUND, "Staff onboarding draft not found.");
      return success(res, HTTP_STATUS.OK, "Staff onboarding draft deleted.", { id: String(draft.id) });
    } catch (error) { return next(error); }
  },
);

router.put(
  "/:id/password",
  requireRoles("Admin"),
  validate(staffPasswordParamsSchema, "params"),
  validate(staffPasswordBodySchema),
  async (req, res, next) => {
    try {
      const passwordHash = await bcrypt.hash(req.body.password, 12);
      const [staff] = await sequelize.query(
        `UPDATE users
            SET password_hash = :passwordHash, updated_at = now()
          WHERE id = :id AND lower(role) IN ('employee', 'manager', 'cashier')
        RETURNING id`,
        {
          replacements: { id: req.params.id, passwordHash },
          type: QueryTypes.SELECT,
        },
      );
      if (!staff) return failure(res, HTTP_STATUS.NOT_FOUND, "Staff member not found.");
      return success(res, HTTP_STATUS.OK, "Staff password updated.", { id: String(staff.id) });
    } catch (error) { return next(error); }
  },
);

async function getBranchAndNextEmployeeId(branchId, transaction) {
  const [branch] = await sequelize.query(
    `SELECT id, code, name FROM branches
      WHERE id = :branchId AND status = 'active'
      FOR UPDATE`,
    { replacements: { branchId }, type: QueryTypes.SELECT, transaction },
  );
  if (!branch) {
    throw Object.assign(new Error("Active branch not found."), { status: HTTP_STATUS.NOT_FOUND });
  }

  const employeeIds = await sequelize.query(
    "SELECT employee_id FROM users WHERE employee_id IS NOT NULL",
    { type: QueryTypes.SELECT, transaction },
  );
  return {
    branch,
    employeeId: getNextEmployeeId(branch.code, employeeIds.map((row) => row.employee_id)),
  };
}

router.get("/", requireRoles("Admin", "Manager"), async (req, res, next) => {
  try {
    const users = await sequelize.query(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.phone_number, u.role, u.status,
              u.employee_id, u.employee_profile, u.created_at, u.updated_at,
              (SELECT ura.branch_id
                 FROM user_role_assignments ura
                WHERE ura.user_id = u.id
                  AND ura.is_active = true
                  AND ura.effective_from <= CURRENT_DATE
                  AND (ura.effective_to IS NULL OR ura.effective_to >= CURRENT_DATE)
                ORDER BY ura.is_primary DESC, ura.id
                LIMIT 1) AS branch_id,
              (SELECT b.name
                 FROM user_role_assignments ura
                 JOIN branches b ON b.id = ura.branch_id
                WHERE ura.user_id = u.id
                  AND ura.is_active = true
                  AND ura.effective_from <= CURRENT_DATE
                  AND (ura.effective_to IS NULL OR ura.effective_to >= CURRENT_DATE)
                ORDER BY ura.is_primary DESC, ura.id
                LIMIT 1) AS branch_name,
              COALESCE((
                SELECT jsonb_agg(
                  jsonb_build_object(
                    'id', ura.id::text,
                    'staffId', ura.user_id::text,
                    'roleId', lower(r.name),
                    'effectiveFrom', ura.effective_from::text,
                    'effectiveTo', ura.effective_to::text,
                    'status', CASE
                      WHEN ura.is_active
                       AND ura.effective_from <= CURRENT_DATE
                       AND (ura.effective_to IS NULL OR ura.effective_to >= CURRENT_DATE)
                      THEN 'active' ELSE 'inactive' END,
                    'role', jsonb_build_object('id', r.id::text, 'name', r.name)
                  )
                  ORDER BY ura.is_primary DESC, ura.id
                )
                FROM user_role_assignments ura
                JOIN roles r ON r.id = ura.role_id
                WHERE ura.user_id = u.id
              ), '[]'::jsonb) AS roles
         FROM users u
        WHERE lower(u.role) <> 'customer'
          AND (
            :isAdmin
            OR EXISTS (
              SELECT 1
                FROM user_role_assignments own_assignment
                JOIN user_role_assignments staff_assignment
                  ON staff_assignment.branch_id = own_assignment.branch_id
                 AND staff_assignment.is_active = true
                 AND staff_assignment.effective_from <= CURRENT_DATE
                 AND (staff_assignment.effective_to IS NULL OR staff_assignment.effective_to >= CURRENT_DATE)
               WHERE own_assignment.user_id = :actorId
                 AND own_assignment.is_active = true
                 AND own_assignment.effective_from <= CURRENT_DATE
                 AND (own_assignment.effective_to IS NULL OR own_assignment.effective_to >= CURRENT_DATE)
                 AND staff_assignment.user_id = u.id
            )
          )
        ORDER BY u.first_name, u.last_name`,
      {
        type: QueryTypes.SELECT,
        replacements: { isAdmin: req.user.role === "Admin", actorId: req.user.id },
      },
    );
    return success(res, HTTP_STATUS.OK, "Staff directory retrieved.", users);
  } catch (error) { return next(error); }
});
router.get("/roles", requireRoles("Admin"), async (req, res, next) => {
  try {
    const rows = await sequelize.query(
      "SELECT id, name, scope, permissions, is_active FROM roles WHERE is_active = true AND lower(name) IN ('employee','manager','cashier') ORDER BY name",
      { type: QueryTypes.SELECT },
    );
    return success(res, HTTP_STATUS.OK, "Roles retrieved.", rows);
  } catch (error) { return next(error); }
});
router.get(
  "/next-employee-id",
  requireRoles("Admin"),
  validate(staffBranchQuerySchema, "query"),
  async (req, res, next) => {
    const transaction = await sequelize.transaction();
    try {
      const { employeeId } = await getBranchAndNextEmployeeId(res.locals.validatedQuery.branch_id, transaction);
      await transaction.commit();
      return success(res, HTTP_STATUS.OK, "Next employee ID generated.", { employeeId });
    } catch (error) {
      if (!transaction.finished) await transaction.rollback();
      return next(error);
    }
  },
);
router.post("/", requireRoles("Admin"), validate(staffCreateSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  let created;
  try {
    const body = req.body;
    const { branch, employeeId } = await getBranchAndNextEmployeeId(body.branch_id, transaction);
    const requestedRoleSlugs = [...new Set([...body.roles, body.role])];
    const requestedRoleNames = requestedRoleSlugs.map((slug) => roleSlugs.get(slug));
    const roles = await sequelize.query(
      "SELECT id, name FROM roles WHERE is_active = true AND lower(name) IN (:roleNames)",
      { replacements: { roleNames: requestedRoleNames.map((name) => name.toLowerCase()) }, type: QueryTypes.SELECT, transaction },
    );
    if (roles.length !== requestedRoleNames.length) {
      throw Object.assign(new Error("One or more selected staff roles are unavailable."), { status: HTTP_STATUS.BAD_REQUEST });
    }

    const temporaryPassword = crypto.randomBytes(18).toString("base64url");
    const profile = {
      ...body.profile,
      employeeId,
      employmentStatus: body.profile.employmentStatus || "active",
    };
    const primaryRole = roleSlugs.get(body.role);
    const user = await User.create({
      first_name: body.first_name,
      last_name: body.last_name,
      email: body.email?.toLowerCase() || null,
      phone_number: body.phone_number || null,
      employee_id: employeeId,
      employee_profile: profile,
      password_hash: await bcrypt.hash(temporaryPassword, 12),
      role: primaryRole,
      status: profile.employmentStatus === "inactive" ? "inactive" : "active",
    }, { transaction });

    const assignments = [];
    for (const role of roles) {
      const [rows] = await sequelize.query(
        `INSERT INTO user_role_assignments(user_id, branch_id, role_id, is_primary, created_by)
         VALUES(:userId, :branchId, :roleId, :isPrimary, :createdBy)
         RETURNING id, user_id, branch_id, role_id, is_primary, effective_from, effective_to, is_active`,
        {
          replacements: {
            userId: user.id,
            branchId: branch.id,
            roleId: role.id,
            isPrimary: role.name.toLowerCase() === body.role,
            createdBy: req.user.id,
          },
          transaction,
        },
      );
      assignments.push({
        ...rows[0],
        staffId: String(rows[0].user_id),
        roleId: role.name.toLowerCase(),
        effectiveFrom: rows[0].effective_from,
        effectiveTo: rows[0].effective_to,
        status: rows[0].is_active ? "active" : "inactive",
        role: { id: String(role.id), name: role.name },
      });
    }

    await transaction.commit();
    const staff = user.toJSON();
    delete staff.password_hash;
    created = {
      staff: {
        ...staff,
        branch_id: branch.id,
        branch_name: branch.name,
        roles: assignments,
      },
      temporaryPassword,
      branchId: branch.id,
    };
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }

  await publishRecordAction({
    req,
    module: "users",
    moduleLabel: "Staff",
    entityLabel: "staff member",
    action: "onboarded",
    record: { id: created.staff.id, name: `${created.staff.first_name} ${created.staff.last_name}`, branch_id: created.branchId },
    actionUrl: "/admin/staff/list",
  });
  return success(res, HTTP_STATUS.CREATED, "Staff member onboarded.", {
    staff: created.staff,
    temporaryPassword: created.temporaryPassword,
  });
});
router.post("/attendance", requireRoles("Admin","Manager"), async (req, res, next) => {
  try {
    const { branch_id, user_id, attendance_date, status, notes } = req.body;
    if (!branch_id || !user_id || !attendance_date || !status) throw Object.assign(new Error("branch_id, user_id, attendance_date and status are required."), { status:HTTP_STATUS.BAD_REQUEST });
    const [rows] = await sequelize.query(
      `INSERT INTO staff_attendance(branch_id,user_id,attendance_date,status,notes,recorded_by)
       VALUES(:branch,:user,:date,:status,:notes,:recorded)
       ON CONFLICT(branch_id,user_id,attendance_date) DO UPDATE SET status=EXCLUDED.status, notes=EXCLUDED.notes, recorded_by=EXCLUDED.recorded_by, updated_at=now()
       RETURNING *`,
      { replacements:{branch:branch_id,user:user_id,date:attendance_date,status,notes:notes||null,recorded:req.user.id} },
    );
    return success(res, HTTP_STATUS.OK, "Attendance recorded.", rows[0]);
  } catch (error) { return next(error); }
});
router.get("/attendance", async (req,res,next) => {
  try {
    const branch = req.query.branch_id;
    const date = req.query.attendance_date;
    const where = [];
    const replacements = {};
    if (branch) { where.push("branch_id = :branch"); replacements.branch = branch; }
    if (date) { where.push("attendance_date = :date"); replacements.date = date; }
    const [rows] = await sequelize.query(`SELECT * FROM staff_attendance${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY attendance_date DESC`, { replacements });
    return success(res,HTTP_STATUS.OK,"Attendance retrieved.",rows);
  } catch(error){ return next(error); }
});
export default router;
