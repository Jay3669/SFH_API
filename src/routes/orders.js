import { Router } from "express";
import crypto from "node:crypto";
import { sequelize } from "../config/database.js";
import { Order } from "../models/index.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { success } from "../utils/response.js";
import {
  evaluatePlateAvailability,
  publishRecordAction,
} from "../services/notificationService.js";

const router = Router();
router.use(authenticate);

router.get("/active", requireRoles("Admin","Manager","Employee","Cashier"), async (req, res, next) => {
  try {
    const branchId = req.query.branch_id;
    if (!/^[1-9]\d*$/.test(String(branchId ?? ""))) throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const rows = await Order.findAll({ where: { branch_id: branchId, status: "active" }, order: [["created_at","DESC"]], limit: 100 });
    return success(res, HTTP_STATUS.OK, "Active orders retrieved.", { orders: rows, rows });
  } catch (error) { return next(error); }
});
router.get("/history", requireRoles("Admin","Manager","Employee","Cashier"), async (req, res, next) => {
  try {
    const branchId = req.query.branch_id;
    if (!/^[1-9]\d*$/.test(String(branchId ?? ""))) throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const rows = await Order.findAll({ where: { branch_id: branchId, status: ["completed","cancelled"] }, order: [["created_at","DESC"]], limit: 100 });
    return success(res, HTTP_STATUS.OK, "Order history retrieved.", { orders: rows, rows });
  } catch (error) { return next(error); }
});
router.post("/", requireRoles("Admin","Manager","Employee"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    if (!body.branch_id) throw Object.assign(new Error("branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    if (!Array.isArray(body.items) || !body.items.length) throw Object.assign(new Error("At least one order item is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const subtotal = body.items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0);
    const tax = body.items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity) * Number(item.tax_percent || 0) / 100, 0);
    const order = await Order.create({
      branch_id: body.branch_id,
      order_number: body.order_number || `ORD-${Date.now()}`,
      order_type: body.order_type || "dine_in",
      status: body.status || "active",
      customer_name: body.customer_name || null,
      table_number: body.table_number || null,
      subtotal,
      discount_amount: body.discount_amount || 0,
      tax_amount: tax,
      total_amount: subtotal + tax - Number(body.discount_amount || 0),
      amount_paid: 0,
      amount_due: subtotal + tax - Number(body.discount_amount || 0),
      idempotency_key: body.idempotency_key || crypto.randomUUID(),
      request_hash: crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      served_by: body.served_by || req.user.id,
      created_by: req.user.id,
    }, { transaction });
    for (const item of body.items) {
      const lineSubtotal = Number(item.price) * Number(item.quantity);
      const lineTax = lineSubtotal * Number(item.tax_percent || 0) / 100;
      await sequelize.query(
        `INSERT INTO order_items(order_id, branch_id, menu_item_id, name_snapshot, unit_price_snapshot, quantity, tax_percent_snapshot, line_subtotal, line_tax, line_total)
         VALUES (:order, :branch, :menuItem, :name, :price, :quantity, :taxPercent, :subtotal, :tax, :total)`,
        { replacements: { order: order.id, branch: body.branch_id, menuItem: item.menu_item_id || null, name: item.name || "Menu item", price: item.price, quantity: item.quantity, taxPercent: item.tax_percent || 0, subtotal: lineSubtotal, tax: lineTax, total: lineSubtotal + lineTax }, transaction },
      );
    }
    await transaction.commit();
    await publishRecordAction({
      req,
      module: "orders",
      moduleLabel: "Order",
      entityLabel: "order",
      action: "created",
      record: order,
      actionUrl: `/admin/pos?branchId=${encodeURIComponent(order.branch_id)}&orderId=${encodeURIComponent(order.id)}`,
      details: { order_number: order.order_number, total_amount: order.total_amount },
    });
    const menuItemIds = [...new Set(body.items.map((item) => item.menu_item_id).filter(Boolean))];
    await Promise.all(menuItemIds.map((menuItemId) => evaluatePlateAvailability({
      branchId: order.branch_id,
      menuItemId,
      actor: req.user,
    })));
    return success(res, HTTP_STATUS.CREATED, "Order created.", order);
  } catch (error) { await transaction.rollback(); return next(error); }
});
export default router;
