import { Router } from "express";
import crypto from "node:crypto";
import { sequelize } from "../config/database.js";
import { StockItem, Supplier, Purchase, PurchaseItem } from "../models/index.js";
import { createCrudController } from "../controllers/crud.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { validate } from "../middlewares/validate.js";
import { stockItemBodySchema } from "../validators/stockItems.js";
import { stockMovementBodySchema } from "../validators/stockMovements.js";
import { stockUnitBodySchema } from "../validators/stockUnits.js";
import {
  evaluateStockAlert,
  publishRecordAction,
} from "../services/notificationService.js";

const router = Router();
router.use(authenticate, requireRoles("Admin","Manager","Employee"));

const stockFields = ["branch_id","category_id","supplier_id","name","sku","image_url","base_unit_id","reorder_level","available_balance","average_unit_cost","is_active"];
const stockUnitDimensions = {
  kg: "mass",
  g: "mass",
  mg: "mass",
  l: "volume",
  ml: "volume",
  pc: "count",
  pcs: "count",
  piece: "count",
  pieces: "count",
  no: "count",
  nos: "count",
  box: "count",
  boxes: "count",
};
const stockActionUrl = (record) => `/admin/stock?branchId=${encodeURIComponent(record.branch_id)}&stockItemId=${encodeURIComponent(record.id)}`;
const stockCrud = createCrudController(StockItem, "Stock item", stockFields, stockFields, {
  afterCreate: async ({ record, req }) => {
    await publishRecordAction({
      req,
      module: "inventory",
      moduleLabel: "Inventory",
      entityLabel: "stock item",
      action: "created",
      record,
      actionUrl: stockActionUrl(record),
    });
    await evaluateStockAlert(record, req.user);
  },
  afterUpdate: async ({ record, previous, changedFields, req }) => {
    const quantityChanged = changedFields.includes("available_balance");
    await publishRecordAction({
      req,
      module: "inventory",
      moduleLabel: "Inventory",
      entityLabel: "stock item",
      action: "updated",
      record,
      actionUrl: stockActionUrl(record),
      details: { changed_fields: changedFields },
      description: quantityChanged
        ? `Quantity changed from ${previous.available_balance} to ${record.available_balance}.`
        : undefined,
      severity: quantityChanged ? "warning" : "info",
    });
    if (changedFields.some((field) => ["available_balance", "reorder_level", "is_active"].includes(field))) {
      await evaluateStockAlert(record, req.user);
    }
  },
  afterDelete: async ({ record, req, softDeleted }) => {
    await publishRecordAction({
      req,
      module: "inventory",
      moduleLabel: "Inventory",
      entityLabel: "stock item",
      action: softDeleted ? "archived" : "deleted",
      record,
      actionUrl: stockActionUrl(record),
    });
    await evaluateStockAlert(record, req.user);
  },
});
router.get("/getAllItems", stockCrud.list);
router.get("/getItemById/:id", stockCrud.getById);
router.post("/createItem", requireRoles("Admin","Manager"), validate(stockItemBodySchema), stockCrud.create);
router.put("/updateItem/:id", requireRoles("Admin","Manager"), validate(stockItemBodySchema), stockCrud.update);
router.delete("/deleteItem/:id", requireRoles("Admin"), stockCrud.remove);
router.get("/", stockCrud.list);
router.post("/items", requireRoles("Admin","Manager"), stockCrud.create);

router.get("/units", async (req, res, next) => {
  try {
    const [rows] = await sequelize.query("SELECT id, code, label, dimension, base_unit_id, factor_to_base, is_active FROM units ORDER BY code");
    return success(res, HTTP_STATUS.OK, "Units retrieved.", rows);
  } catch (error) { return next(error); }
});

router.post("/units", requireRoles("Admin","Manager"), validate(stockUnitBodySchema), async (req, res, next) => {
  try {
    const code = req.body.code.toLowerCase();
    const [existingUnits] = await sequelize.query(
      "SELECT id, code, label, dimension, base_unit_id, factor_to_base, is_active FROM units WHERE lower(code) = :code ORDER BY id LIMIT 1",
      { replacements: { code } },
    );
    if (existingUnits[0]) {
      if (!existingUnits[0].is_active) {
        throw Object.assign(new Error(`The stock unit "${code}" is inactive.`), { status: HTTP_STATUS.CONFLICT });
      }
      return success(res, HTTP_STATUS.OK, "Stock unit retrieved.", existingUnits[0]);
    }

    const [createdUnits] = await sequelize.query(
      `INSERT INTO units(code, label, dimension, base_unit_id, factor_to_base, is_active)
       VALUES(:code, :label, :dimension, NULL, 1, true)
       ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code
       RETURNING id, code, label, dimension, base_unit_id, factor_to_base, is_active`,
      {
        replacements: {
          code,
          label: code,
          dimension: stockUnitDimensions[code] || "other",
        },
      },
    );
    if (!createdUnits[0].is_active) {
      throw Object.assign(new Error(`The stock unit "${code}" is inactive.`), { status: HTTP_STATUS.CONFLICT });
    }
    return success(res, HTTP_STATUS.CREATED, "Stock unit created.", createdUnits[0]);
  } catch (error) { return next(error); }
});

router.post("/items/:id/movements", requireRoles("Admin","Manager"), validate(stockMovementBodySchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    if (!/^[1-9]\d*$/.test(req.params.id)) {
      throw Object.assign(new Error("Stock item ID must be a positive integer."), { status: HTTP_STATUS.BAD_REQUEST });
    }

    const item = await StockItem.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!item || !item.is_active) {
      throw Object.assign(new Error("Active stock item not found."), { status: HTTP_STATUS.NOT_FOUND });
    }
    if (!item.base_unit_id) {
      throw Object.assign(new Error("The stock item has no base unit configured."), { status: HTTP_STATUS.CONFLICT });
    }

    const { type, quantity, reason } = req.body;
    const beforeQuantity = Number(item.available_balance);
    const averageUnitCost = Number(item.average_unit_cost || 0);
    let quantityDelta;
    let afterQuantity;
    let movementType;
    let unitCostSnapshot = averageUnitCost;
    let updatedAverageUnitCost = averageUnitCost;

    if (type === "in") {
      quantityDelta = quantity;
      afterQuantity = beforeQuantity + quantity;
      unitCostSnapshot = req.body.total_cost / quantity;
      updatedAverageUnitCost = ((beforeQuantity * averageUnitCost) + req.body.total_cost) / afterQuantity;
      movementType = "adjustment_in";
    } else if (type === "out") {
      if (quantity > beforeQuantity) {
        throw Object.assign(new Error("Insufficient stock balance."), { status: HTTP_STATUS.CONFLICT });
      }
      quantityDelta = -quantity;
      afterQuantity = beforeQuantity - quantity;
      movementType = "adjustment_out";
    } else {
      quantityDelta = quantity - beforeQuantity;
      afterQuantity = quantity;
      movementType = "stock_count";
    }

    await item.update({
      available_balance: afterQuantity,
      ...(type === "in" ? { average_unit_cost: updatedAverageUnitCost } : {}),
    }, { transaction });

    const [movements] = await sequelize.query(
      `INSERT INTO stock_movements(branch_id, stock_item_id, movement_type, quantity_delta, unit_id, movement_group_id, idempotency_key, unit_cost_snapshot, reason, created_by)
       VALUES (:branch, :stockItem, :movementType, :quantityDelta, :unit, :groupId, :idempotencyKey, :unitCost, :reason, :user)
       RETURNING id, created_at`,
      {
        replacements: {
          branch: item.branch_id,
          stockItem: item.id,
          movementType,
          quantityDelta,
          unit: item.base_unit_id,
          groupId: crypto.randomUUID(),
          idempotencyKey: crypto.randomUUID(),
          unitCost: unitCostSnapshot,
          reason,
          user: req.user.id,
        },
        transaction,
      },
    );

    await transaction.commit();
    await publishRecordAction({
      req,
      module: "inventory",
      moduleLabel: "Stock adjustment",
      entityLabel: "stock item",
      action: "adjusted",
      record: item,
      actionUrl: stockActionUrl(item),
      details: { movement_type: movementType, quantity_delta: quantityDelta, reason },
      description: `Stock changed from ${beforeQuantity} to ${afterQuantity}.`,
      severity: "warning",
    });
    await evaluateStockAlert(item, req.user);
    return success(res, HTTP_STATUS.CREATED, "Stock movement recorded.", {
      stock_item_id: item.id,
      movement: movements[0],
      type,
      quantity_delta: quantityDelta,
      before_quantity: beforeQuantity,
      after_quantity: afterQuantity,
    });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.get("/getAllPurchases", async (req, res, next) => {
  try {
    const result = await Purchase.findAndCountAll({ order: [["created_at","DESC"]], limit: Math.min(Number(req.query.limit)||20,100), offset: (Math.max(Number(req.query.page)||1,1)-1)*Math.min(Number(req.query.limit)||20,100) });
    return success(res, HTTP_STATUS.OK, "Purchases retrieved.", { purchases: result.rows, rows: result.rows, pagination: { total: result.count } });
  } catch (error) { return next(error); }
});

router.get("/getPurchaseById/:id", async (req, res, next) => {
  try {
    const purchase = await Purchase.findByPk(req.params.id);
    if (!purchase) return failure(res, HTTP_STATUS.NOT_FOUND, "Purchase not found.");
    const items = await PurchaseItem.findAll({ where: { purchase_id: purchase.id } });
    return success(res, HTTP_STATUS.OK, "Purchase retrieved.", { ...purchase.toJSON(), items });
  } catch (error) { return next(error); }
});

router.post("/addPurchase", requireRoles("Admin","Manager"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const reference = body.reference || `PO-${Date.now()}`;
    const items = Array.isArray(body.items) ? body.items : [];
    if (!body.supplier_id) throw Object.assign(new Error("supplier_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    if (!body.branch_id) throw Object.assign(new Error("branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const total = items.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_cost || 0), 0);
    const purchase = await Purchase.create({
      branch_id: body.branch_id,
      supplier_id: body.supplier_id,
      reference,
      purchase_date: body.purchase_date || new Date().toISOString().slice(0,10),
      status: "draft",
      subtotal: total,
      tax_amount: body.tax_amount || 0,
      total_amount: total + Number(body.tax_amount || 0),
      amount_paid: 0,
      idempotency_key: body.idempotency_key || crypto.randomUUID(),
      request_hash: crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      created_by: req.user.id,
    }, { transaction });
    for (const item of items) {
      await PurchaseItem.create({
        purchase_id: purchase.id,
        branch_id: body.branch_id,
        stock_item_id: item.stock_item_id,
        unit_id: item.unit_id,
        purchase_quantity: item.quantity,
        received_quantity: 0,
        quantity_base: item.quantity,
        conversion_factor: item.conversion_factor || 1,
        unit_cost: item.unit_cost,
        unit_cost_snapshot: item.unit_cost,
        line_total: Number(item.quantity) * Number(item.unit_cost),
        batch_code: item.batch_code || null,
        expiry_date: item.expiry_date || null,
      }, { transaction });
    }
    await transaction.commit();
    await publishRecordAction({
      req,
      module: "purchases",
      moduleLabel: "Purchase",
      entityLabel: "purchase",
      action: "created",
      record: purchase,
      actionUrl: "/admin/stock",
    });
    return success(res, HTTP_STATUS.CREATED, "Purchase created.", purchase);
  } catch (error) {
    await transaction.rollback();
    return next(error);
  }
});

router.post("/purchases/:id/receive", requireRoles("Admin","Manager"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const purchase = await Purchase.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!purchase) throw Object.assign(new Error("Purchase not found."), { status: HTTP_STATUS.NOT_FOUND });
    if (purchase.status === "received") throw Object.assign(new Error("Purchase already received."), { status: HTTP_STATUS.CONFLICT });
    const items = await PurchaseItem.findAll({ where: { purchase_id: purchase.id }, transaction, lock: transaction.LOCK.UPDATE });
    for (const item of items) {
      const quantity = item.quantity_base;
      await sequelize.query(
        `INSERT INTO stock_movements(branch_id, stock_item_id, purchase_item_id, movement_type, quantity_delta, unit_id, batch_code_snapshot, expiry_date_snapshot, movement_group_id, idempotency_key, unit_cost_snapshot, created_by)
         VALUES (:branch, :stock, :purchaseItem, 'receipt', :quantity, :unit, :batch, :expiry, gen_random_uuid(), :idem, :cost, :user)`,
        { replacements: { branch: item.branch_id, stock: item.stock_item_id, purchaseItem: item.id, quantity, unit: item.unit_id, batch: item.batch_code, expiry: item.expiry_date, idem: `${purchase.idempotency_key}:${item.id}`, cost: item.unit_cost_snapshot, user: req.user.id }, transaction },
      );
      await StockItem.increment("available_balance", { by: quantity, where: { id: item.stock_item_id }, transaction });
      await item.update({ received_quantity: item.purchase_quantity }, { transaction });
    }
    await purchase.update({ status: "received", received_at: new Date() }, { transaction });
    await transaction.commit();
    await publishRecordAction({
      req,
      module: "purchases",
      moduleLabel: "Purchase",
      entityLabel: "purchase",
      action: "received",
      record: purchase,
      actionUrl: "/admin/stock",
    });
    for (const purchaseItem of items) {
      const stockItem = await StockItem.findByPk(purchaseItem.stock_item_id);
      if (stockItem) await evaluateStockAlert(stockItem, req.user);
    }
    return success(res, HTTP_STATUS.OK, "Purchase received.", purchase);
  } catch (error) { await transaction.rollback(); return next(error); }
});

router.post("/purchases/:id/cancel", requireRoles("Admin","Manager"), async (req, res, next) => {
  try {
    const purchase = await Purchase.findByPk(req.params.id);
    if (!purchase) return failure(res, HTTP_STATUS.NOT_FOUND, "Purchase not found.");
    await purchase.update({ status: "cancelled", cancelled_at: new Date() });
    await publishRecordAction({
      req,
      module: "purchases",
      moduleLabel: "Purchase",
      entityLabel: "purchase",
      action: "cancelled",
      record: purchase,
      actionUrl: "/admin/stock",
      severity: "warning",
    });
    return success(res, HTTP_STATUS.OK, "Purchase cancelled.", purchase);
  } catch (error) { return next(error); }
});

router.post("/addUsage", requireRoles("Admin","Manager"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const { branch_id, stock_item_id, quantity, unit_id, usage_date, reason } = req.body;
    if (!branch_id || !stock_item_id || !quantity) throw Object.assign(new Error("branch_id, stock_item_id and quantity are required."), { status: HTTP_STATUS.BAD_REQUEST });
    const item = await StockItem.findByPk(stock_item_id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!item) throw Object.assign(new Error("Stock item not found."), { status: HTTP_STATUS.NOT_FOUND });
    if (Number(item.available_balance) < Number(quantity)) throw Object.assign(new Error("Insufficient stock balance."), { status: HTTP_STATUS.CONFLICT });
    const movementGroupId = crypto.randomUUID();
    const idempotencyKey = crypto.randomUUID();
    const [movements] = await sequelize.query(
      `INSERT INTO stock_movements(branch_id,stock_item_id,movement_type,quantity_delta,unit_id,batch_code_snapshot,expiry_date_snapshot,movement_group_id,idempotency_key,reason,created_by)
       VALUES(:branch,:stock,'usage',:delta,:unit,NULL,NULL,:groupId,:idem,:reason,:user)
       RETURNING id, created_at`,
      { replacements:{branch:branch_id,stock:stock_item_id,delta:-Math.abs(Number(quantity)),unit:unit_id||item.base_unit_id,groupId:movementGroupId,idem:idempotencyKey,reason:reason||"Daily usage",user:req.user.id}, transaction },
    );
    await item.update({ available_balance: Number(item.available_balance)-Math.abs(Number(quantity)) }, { transaction });
    await transaction.commit();
    await publishRecordAction({
      req,
      module: "inventory",
      moduleLabel: "Daily usage",
      entityLabel: "usage record",
      action: "created",
      record: { id: movements[0].id, branch_id, stock_item_id, name: item.name, created_at: movements[0].created_at },
      actionUrl: stockActionUrl(item),
      details: { quantity: Number(quantity), reason: reason || "Daily usage", stock_item_id },
      description: `${Number(quantity)} units were used from ${item.name}.`,
      severity: "warning",
    });
    await evaluateStockAlert(item, req.user);
    return success(res,HTTP_STATUS.CREATED,"Daily usage recorded.",{ stock_item_id, quantity:Number(quantity), usage_date:usage_date||new Date().toISOString().slice(0,10) });
  } catch(error){ await transaction.rollback(); return next(error); }
});

router.get("/getAllUsages", async (req,res,next) => {
  try {
    const [rows] = await sequelize.query(`SELECT * FROM stock_movements WHERE movement_type='usage' ORDER BY created_at DESC LIMIT 100`);
    return success(res,HTTP_STATUS.OK,"Usages retrieved.",{ rows, usages:rows });
  } catch(error){ return next(error); }
});

router.get("/getUsageById/:id", async (req,res,next) => {
  try {
    const [rows] = await sequelize.query(`SELECT * FROM stock_movements WHERE id=:id AND movement_type='usage'`, { replacements:{id:req.params.id} });
    if (!rows.length) return failure(res,HTTP_STATUS.NOT_FOUND,"Usage not found.");
    return success(res,HTTP_STATUS.OK,"Usage retrieved.",rows[0]);
  } catch(error){ return next(error); }
});

router.put("/updateUsage/:id", requireRoles("Admin","Manager"), async (req,res,next) => {
  try {
    const [rows] = await sequelize.query(
      `UPDATE stock_movements SET reason=:reason WHERE id=:id AND movement_type='usage' RETURNING *`,
      { replacements:{id:req.params.id,reason:req.body.reason||"Daily usage"} },
    );
    if (rows[0]) {
      await publishRecordAction({
        req,
        module: "inventory",
        moduleLabel: "Daily usage",
        entityLabel: "usage record",
        action: "updated",
        record: { ...rows[0], name: `stock item ${rows[0].stock_item_id}` },
        actionUrl: `/admin/stock?branchId=${encodeURIComponent(rows[0].branch_id)}&stockItemId=${encodeURIComponent(rows[0].stock_item_id)}`,
      });
    }
    return success(res,HTTP_STATUS.OK,"Usage updated.",{id:req.params.id});
  } catch(error){ return next(error); }
});

router.delete("/deleteUsage/:id", requireRoles("Admin","Manager"), async (req,res,next) => {
  try {
    const [rows] = await sequelize.query(
      `DELETE FROM stock_movements WHERE id=:id AND movement_type='usage' RETURNING *`,
      { replacements:{id:req.params.id} },
    );
    if (rows[0]) {
      await publishRecordAction({
        req,
        module: "inventory",
        moduleLabel: "Daily usage",
        entityLabel: "usage record",
        action: "deleted",
        record: { ...rows[0], name: `stock item ${rows[0].stock_item_id}` },
        actionUrl: `/admin/stock?branchId=${encodeURIComponent(rows[0].branch_id)}&stockItemId=${encodeURIComponent(rows[0].stock_item_id)}`,
        severity: "warning",
      });
    }
    return success(res,HTTP_STATUS.OK,"Usage deleted.",{});
  } catch(error){ return next(error); }
});

router.get("/dashboard", async (req,res,next) => {
  try {
    const [stock] = await sequelize.query(`SELECT COUNT(*)::int AS items, COALESCE(SUM(available_balance),0) AS balance FROM stock_items WHERE is_active`);
    const [purchases] = await sequelize.query(`SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount),0) AS value FROM purchases WHERE status='received'`);
    const [orders] = await sequelize.query(`SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount),0) AS sales FROM orders WHERE status='completed'`);
    return success(res,HTTP_STATUS.OK,"Dashboard retrieved.",{stock:stock[0],purchases:purchases[0],orders:orders[0]});
  } catch(error){ return next(error); }
});

export default router;
