import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { success } from "../utils/response.js";
import { publishBusinessEvent } from "../services/notificationService.js";

function customerUser(user) {
  return {
    id: String(user.id),
    first_name: user.first_name,
    last_name: user.last_name,
    email: user.email,
    phone_number: user.phone_number,
    role: "Customer",
  };
}

export async function registerCustomer(req, res, next) {
  try {
    const body = req.body;
    const user = await User.create({
      first_name: body.first_name,
      last_name: body.last_name || null,
      email: body.email?.toLowerCase() || null,
      phone_number: body.phone_number || null,
      password_hash: await bcrypt.hash(body.password, 12),
      role: "Customer",
      status: "active",
    });
    const token = jwt.sign(
      { sub: String(user.id), role: "Customer" },
      process.env.JWT_ACCESS_SECRET,
      { expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || "8h" },
    );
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
      token,
      user: customerUser(user),
    });
  } catch (error) {
    return next(error);
  }
}
