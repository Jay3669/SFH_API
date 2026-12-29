import bcrypt from "bcrypt";
import User from "../models/User.js";
import { QueryTypes } from "sequelize";
import { databaseSchema, sequelize } from "../config/database.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { success } from "../utils/response.js";
import { publishBusinessEvent } from "../services/notificationService.js";
import { createAuthTokens } from "../utils/authTokens.js";

function customerUser(user) {
  return {
    id: String(user.id),
    first_name: user.first_name,
    last_name: user.last_name,
    email: user.email,
    phone_number: user.phone_number,
    birth_date: user.birth_date,
    role: "Customer",
  };
}

export async function registerCustomer(req, res, next) {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const phoneNumber = body.phone_number?.trim() || null;
    const email = body.email?.trim().toLowerCase() || null;
    if (phoneNumber) {
      const normalizedPhone = phoneNumber.replace(/\D/g, "");
      if (normalizedPhone.length < 7) {
        throw Object.assign(new Error("Enter a valid mobile number."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      await sequelize.query("SELECT pg_advisory_xact_lock(hashtext(:lockKey))", {
        replacements: { lockKey: `customer-phone:${normalizedPhone}` },
        transaction,
      });
      const [duplicate] = await sequelize.query(`
        SELECT id FROM "${databaseSchema}".users
         WHERE role = 'Customer'
           AND regexp_replace(COALESCE(phone_number, ''), '[^0-9]', '', 'g') = :phone
         LIMIT 1
      `, {
        type: QueryTypes.SELECT,
        replacements: { phone: normalizedPhone },
        transaction,
      });
      if (duplicate) {
        throw Object.assign(new Error("This mobile number is already associated with an account."), { status: HTTP_STATUS.CONFLICT });
      }
    }
    if (email) {
      await sequelize.query("SELECT pg_advisory_xact_lock(hashtext(:lockKey))", {
        replacements: { lockKey: `customer-email:${email}` },
        transaction,
      });
      const [duplicate] = await sequelize.query(`
        SELECT id FROM "${databaseSchema}".users
         WHERE role = 'Customer' AND lower(COALESCE(email, '')) = :email
         LIMIT 1
      `, {
        type: QueryTypes.SELECT,
        replacements: { email },
        transaction,
      });
      if (duplicate) {
        throw Object.assign(new Error("This email address is already associated with an account."), { status: HTTP_STATUS.CONFLICT });
      }
    }
    const user = await User.create({
      first_name: body.first_name,
      last_name: body.last_name || null,
      email,
      phone_number: phoneNumber,
      birth_date: body.birth_date || null,
      password_hash: await bcrypt.hash(body.password, 12),
      role: "Customer",
      status: "active",
    }, { transaction });
    await transaction.commit();
    const tokens = createAuthTokens(user);
    await publishBusinessEvent({
      type: "customer_account_registered",
      module: "customers",
      title: "New customer registration",
      body: "A customer created an account.",
      actorName: "Customer",
      entityId: user.id,
      data: { user_id: String(user.id) },
      dedupeKey: `customer-registration:${user.id}`,
    });
    return success(res, HTTP_STATUS.CREATED, "Customer account created.", {
      ...tokens,
      user: customerUser(user),
    });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
}
