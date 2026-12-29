import { Router } from "express";
import { QueryTypes } from "sequelize";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { validate } from "../middlewares/validate.js";
import { sequelize } from "../config/database.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { getAuthorizedBranchIds } from "../services/stockItemBranches.js";
import {
  publishCustomerOrderNotification,
  publishRecordAction,
} from "../services/notificationService.js";
import { deductCustomerOrderStock } from "../services/customerOrderInventory.js";
import {
  finalizeCampaignRedemptionsForOrder,
  releaseCampaignRedemptionsForOrder,
} from "../services/promotionalCampaigns.js";
import {
  customerOrderAdminUpdateSchema,
  customerOrderIdSchema,
} from "../validators/customerOrdering.js";

const router = Router();
router.use(authenticate, requireRoles("Admin", "Manager"));

router.get("/orders", async (req, res, next) => {
  try {
    const branchIds = await getAuthorizedBranchIds(req.user);
    if (!branchIds.length) {
      return success(res, HTTP_STATUS.OK, "Customer orders retrieved.", { orders: [] });
    }
    const orders = await sequelize.query(`
      SELECT order_row.id, order_row.branch_id, branch.name AS branch_name,
             order_row.order_number, order_row.status, order_row.fulfillment_type,
             order_row.payment_status, order_row.payment_method,
             order_row.customer_user_id, customer.first_name, customer.last_name,
             customer.phone_number, order_row.subtotal, order_row.discount_amount,
             order_row.tax_amount, order_row.delivery_charge, order_row.total_amount,
             order_row.amount_due, order_row.delivery_address_snapshot,
             order_row.created_at, proof.id AS payment_proof_id,
             proof.transaction_reference, proof.status AS proof_status,
             (
               SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'action', history.action,
                 'changes', history.changes,
                 'created_at', history.created_at,
                 'actor_name', NULLIF(concat_ws(' ', actor.first_name, actor.last_name), '')
               ) ORDER BY history.created_at DESC), '[]'::jsonb)
                 FROM (
                   SELECT id, actor_user_id, action, changes, created_at
                     FROM audit_logs
                    WHERE entity_type = 'customer_order'
                      AND entity_id = order_row.id
                    ORDER BY created_at DESC
                    LIMIT 20
                 ) history
                 LEFT JOIN users actor ON actor.id = history.actor_user_id
             ) AS audit_history,
             COALESCE(
               jsonb_agg(jsonb_build_object(
                 'name', line.name_snapshot,
                 'quantity', line.quantity,
                 'unitPrice', line.unit_price_snapshot,
                 'lineTotal', line.line_total
               ) ORDER BY line.id) FILTER (WHERE line.id IS NOT NULL),
               '[]'::jsonb
             ) AS items
        FROM orders order_row
        JOIN branches branch ON branch.id = order_row.branch_id
        JOIN users customer ON customer.id = order_row.customer_user_id
        LEFT JOIN LATERAL (
          SELECT id, transaction_reference, status
            FROM customer_payment_proofs
           WHERE order_id = order_row.id
           ORDER BY submitted_at DESC, id DESC LIMIT 1
        ) proof ON true
        LEFT JOIN order_items line ON line.order_id = order_row.id
       WHERE order_row.customer_user_id IS NOT NULL
         AND order_row.branch_id IN (:branchIds)
       GROUP BY order_row.id, branch.name, customer.first_name, customer.last_name,
                customer.phone_number, proof.id, proof.transaction_reference, proof.status
       ORDER BY order_row.created_at DESC
       LIMIT 200
    `, { type: QueryTypes.SELECT, replacements: { branchIds } });
    return success(res, HTTP_STATUS.OK, "Customer orders retrieved.", { orders });
  } catch (error) {
    return next(error);
  }
});

router.get("/orders/:id/payment-proof", validate(customerOrderIdSchema, "params"), async (req, res, next) => {
  try {
    const branchIds = await getAuthorizedBranchIds(req.user);
    if (!branchIds.length) return failure(res, HTTP_STATUS.NOT_FOUND, "Payment proof not found.");
    const rows = await sequelize.query(`
      SELECT proof.content_type, proof.proof
        FROM customer_payment_proofs proof
        JOIN orders order_row ON order_row.id = proof.order_id
       WHERE order_row.id = :orderId
         AND order_row.branch_id IN (:branchIds)
       ORDER BY proof.submitted_at DESC, proof.id DESC
       LIMIT 1
    `, {
      type: QueryTypes.SELECT,
      replacements: { orderId: req.params.id, branchIds },
    });
    if (!rows[0]) return failure(res, HTTP_STATUS.NOT_FOUND, "Payment proof not found.");
    res.set("Content-Type", rows[0].content_type);
    res.set("Cache-Control", "private, no-store");
    return res.status(HTTP_STATUS.OK).send(rows[0].proof);
  } catch (error) {
    return next(error);
  }
});

router.patch("/orders/:id", validate(customerOrderIdSchema, "params"), validate(customerOrderAdminUpdateSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const branchIds = await getAuthorizedBranchIds(req.user);
    const orders = await sequelize.query(`
      SELECT id, branch_id, status, payment_status, payment_method, fulfillment_type,
             customer_user_id, order_number
        FROM orders
       WHERE id = :id AND customer_user_id IS NOT NULL
         AND branch_id IN (:branchIds)
       FOR UPDATE
    `, {
      type: QueryTypes.SELECT,
      replacements: { id: req.params.id, branchIds },
      transaction,
    });
    const order = orders[0];
    if (!order) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Customer order not found.");
    }
    const { status: nextStatus, paymentStatus, verificationNote } = req.body;
    const changes = {};
    if (nextStatus) {
      const nextStatuses = {
        PENDING: ["CONFIRMED", "CANCELLED"],
        CONFIRMED: ["PREPARING", "CANCELLED"],
        PREPARING: ["READY"],
        READY: order.fulfillment_type === "delivery" ? ["OUT_FOR_DELIVERY"] : ["COMPLETED"],
        OUT_FOR_DELIVERY: ["COMPLETED"],
        COMPLETED: [],
        CANCELLED: [],
      };
      if (!nextStatuses[order.status]?.includes(nextStatus)) {
        throw Object.assign(new Error(`Cannot move an order from ${order.status} to ${nextStatus}.`), { status: HTTP_STATUS.CONFLICT });
      }
      if (nextStatus === "CONFIRMED" && order.payment_method === "upi" && order.payment_status !== "PAID") {
        throw Object.assign(new Error("Verify the UPI payment before confirming this order."), { status: HTTP_STATUS.CONFLICT });
      }
      if (nextStatus === "PREPARING") {
        await deductCustomerOrderStock({ order, actorUserId: req.user.id, transaction });
      }
      changes.status = nextStatus;
      if (nextStatus === "COMPLETED") changes.completed_at = new Date();
      if (nextStatus === "CANCELLED") changes.cancelled_at = new Date();
    }
    if (paymentStatus) {
      if (paymentStatus === "REFUNDED" &&
          (order.status !== "CANCELLED" || order.payment_status !== "PAID")) {
        throw Object.assign(new Error("Only a paid, cancelled order can be marked refunded."), { status: HTTP_STATUS.CONFLICT });
      }
      if (order.payment_method === "upi") {
        const proofRows = await sequelize.query(
          "SELECT id, status FROM customer_payment_proofs WHERE order_id = :id ORDER BY submitted_at DESC, id DESC LIMIT 1 FOR UPDATE",
          { type: QueryTypes.SELECT, replacements: { id: order.id }, transaction },
        );
        if (!proofRows[0]) {
          throw Object.assign(new Error("There is no submitted UPI payment proof to verify."), { status: HTTP_STATUS.CONFLICT });
        }
        if (paymentStatus === "REFUNDED" && proofRows[0].status !== "PAID") {
          throw Object.assign(new Error("Only a verified UPI payment can be marked refunded."), { status: HTTP_STATUS.CONFLICT });
        }
        if (paymentStatus === "PAID" && order.payment_status !== "PENDING_VERIFICATION") {
          throw Object.assign(new Error("Only a payment awaiting verification can be marked paid."), { status: HTTP_STATUS.CONFLICT });
        }
        if (paymentStatus === "FAILED" && order.payment_status !== "PENDING_VERIFICATION") {
          throw Object.assign(new Error("Only a payment awaiting verification can be marked failed."), { status: HTTP_STATUS.CONFLICT });
        }
        await sequelize.query(`
          UPDATE customer_payment_proofs
             SET status = :status, verified_by = :userId, verified_at = now(),
                 verification_note = :note, updated_at = now()
           WHERE id = :proofId
        `, {
          replacements: {
            status: paymentStatus,
            userId: req.user.id,
            note: verificationNote || null,
            proofId: proofRows[0].id,
          },
          transaction,
        });
      } else if (paymentStatus !== "REFUNDED" &&
        (paymentStatus !== "PAID" || order.payment_status === "PAID")) {
        throw Object.assign(new Error("This payment status cannot be changed for the selected order."), { status: HTTP_STATUS.CONFLICT });
      }
      changes.payment_status = paymentStatus;
      if (paymentStatus === "PAID") changes.amount_paid = Number(order.amount_due);
      if (paymentStatus === "PAID") changes.amount_due = 0;
      const paymentDetailsRows = await sequelize.query(
        "SELECT payment_details FROM orders WHERE id = :id",
        { type: QueryTypes.SELECT, replacements: { id: order.id }, transaction },
      );
      const paymentDetails = {
        ...(paymentDetailsRows[0].payment_details || {}),
        paymentStatus,
        ...(verificationNote ? { verificationNote } : {}),
      };
      await sequelize.query(`
        UPDATE orders
           SET payment_status = :status,
               amount_paid = COALESCE(:amountPaid, amount_paid),
               amount_due = COALESCE(:amountDue, amount_due),
               payment_details = CAST(:paymentDetails AS jsonb),
               updated_at = now()
         WHERE id = :id
      `, {
        replacements: {
          status: paymentStatus,
          amountPaid: changes.amount_paid ?? null,
          amountDue: changes.amount_due ?? null,
          paymentDetails: JSON.stringify(paymentDetails),
          id: order.id,
        },
        transaction,
      });
    }
    if (nextStatus) {
      await sequelize.query(`
        UPDATE orders
           SET status = :status,
               completed_at = COALESCE(:completedAt, completed_at),
               cancelled_at = COALESCE(:cancelledAt, cancelled_at),
               updated_at = now()
         WHERE id = :id
      `, {
        replacements: {
          status: nextStatus,
          completedAt: changes.completed_at || null,
          cancelledAt: changes.cancelled_at || null,
          id: order.id,
        },
        transaction,
      });
      if (nextStatus === "COMPLETED") {
        await finalizeCampaignRedemptionsForOrder(order.id, transaction);
      } else if (nextStatus === "CANCELLED") {
        await releaseCampaignRedemptionsForOrder(order.id, transaction);
      }
    }
    await sequelize.query(`
      INSERT INTO audit_logs(branch_id, actor_user_id, entity_type, entity_id, action, changes)
      VALUES(:branchId, :userId, 'customer_order', :orderId, 'customer_order_updated', CAST(:changes AS jsonb))
    `, {
      replacements: {
        branchId: order.branch_id,
        userId: req.user.id,
        orderId: order.id,
        changes: JSON.stringify({
          ...(nextStatus ? { status: { from: order.status, to: nextStatus } } : {}),
          ...(paymentStatus ? { payment_status: { from: order.payment_status, to: paymentStatus } } : {}),
          ...(verificationNote ? { verification_note: verificationNote } : {}),
        }),
      },
      transaction,
    });
    await transaction.commit();
    const updated = {
      id: String(order.id),
      orderNumber: order.order_number,
      orderStatus: nextStatus || order.status,
      paymentStatus: paymentStatus || order.payment_status,
    };
    await publishRecordAction({
      req,
      module: "orders",
      moduleLabel: "Customer order",
      entityLabel: "customer order",
      action: paymentStatus ? "payment_verified" : "status_updated",
      record: { id: order.id, branch_id: order.branch_id, order_number: order.order_number },
      actionUrl: "/admin/customer-orders",
      details: { order_number: order.order_number, status: updated.orderStatus, payment_status: updated.paymentStatus },
    });
    await publishCustomerOrderNotification({
      userId: order.customer_user_id,
      branchId: order.branch_id,
      orderId: order.id,
      orderNumber: order.order_number,
      orderStatus: updated.orderStatus,
      paymentStatus: updated.paymentStatus,
    });
    return success(res, HTTP_STATUS.OK, "Customer order updated.", { order: updated });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

export default router;
