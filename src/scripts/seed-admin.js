import "dotenv/config";
import bcrypt from "bcrypt";
import { connectDatabase, sequelize } from "../config/database.js";
import User from "../models/User.js";
import { getNextAdminEmployeeId } from "../utils/employeeId.js";
import { registerSchema } from "../validators/auth.js";

const parsed = registerSchema.safeParse({
  first_name: process.env.ADMIN_FIRST_NAME,
  last_name: process.env.ADMIN_LAST_NAME,
  email: process.env.ADMIN_EMAIL?.trim().toLowerCase(),
  password: process.env.ADMIN_PASSWORD,
});

if (!parsed.success) {
  const issues = parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`);
  throw new Error(`Invalid admin seed configuration: ${issues.join("; ")}`);
}

try {
  await connectDatabase();

  const result = await sequelize.transaction(async (transaction) => {
    const existingUser = await User.findOne({
      where: { email: parsed.data.email },
      transaction,
    });
    if (existingUser && existingUser.role !== "Admin") {
      throw new Error(`An account with email ${parsed.data.email} already exists and is not an Admin.`);
    }

    const admins = await User.findAll({
      attributes: ["id", "employee_id", "employee_profile", "status"],
      where: { role: "Admin" },
      order: [["id", "ASC"]],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const employeeIds = admins.map(({ employee_id }) => employee_id).filter(Boolean);
    let updatedCount = 0;

    for (const admin of admins) {
      if (admin.employee_id) continue;

      const employeeId = getNextAdminEmployeeId(employeeIds);
      employeeIds.push(employeeId);
      await admin.update({
        employee_id: employeeId,
        employee_profile: {
          ...(admin.employee_profile || {}),
          employeeId,
          employmentStatus: admin.employee_profile?.employmentStatus
            || (admin.status === "active" ? "active" : "inactive"),
        },
      }, { transaction });
      updatedCount += 1;
    }

    if (existingUser) return { created: false, employeeIdsUpdated: updatedCount };

    const employeeId = getNextAdminEmployeeId(employeeIds);
    const user = await User.create({
      first_name: parsed.data.first_name,
      last_name: parsed.data.last_name || null,
      email: parsed.data.email,
      password_hash: await bcrypt.hash(parsed.data.password, 12),
      employee_id: employeeId,
      employee_profile: { employeeId, employmentStatus: "active" },
      role: "Admin",
      status: "active",
      is_verified: true,
    }, { transaction });
    return { created: true, email: user.email, employeeId, employeeIdsUpdated: updatedCount };
  });

  if (result.employeeIdsUpdated) {
    console.log(`Assigned employee IDs to ${result.employeeIdsUpdated} existing Admin account(s).`);
  }
  if (result.created) {
    console.log(`Admin account created for ${result.email} with employee ID ${result.employeeId}.`);
  } else {
    console.log(`Admin account for ${parsed.data.email} already exists; its credentials were not changed.`);
  }
} finally {
  await sequelize.close();
}
