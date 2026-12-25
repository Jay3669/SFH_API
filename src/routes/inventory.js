import { Router } from "express";
import crypto from "node:crypto";
import { Op, QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";
import { StockItem, Supplier, Purchase, PurchaseItem } from "../models/index.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { validate } from "../middlewares/validate.js";
import { stockItemBodySchema } from "../validators/stockItems.js";
import { stockMovementBodySchema } from "../validators/stockMovements.js";
import { stockUnitBodySchema } from "../validators/stockUnits.js";
import {
  previewStockCategorySku,
  reserveStockCategorySku,
} from "../services/stockCategorySkus.js";
import {
  getAuthorizedBranchIds,
  isStockItemAssignedToBranch,
  normalizeStockItemBranchIds,
  requireAuthorizedStockItemBranches,
  requireAuthorizedBranch,
  requireStockItemBranch,
  resolveStockItemBranch,
  syncStockItemBranches,
  getStockItemBranchState,
  updateStockItemBranchState,
} from "../services/stockItemBranches.js";
import {
  evaluateStockAlert,
  resolveStockAlertsForBranches,
  publishRecordAction,
} from "../services/notificationService.js";

const router = Router();
router.use(authenticate, requireRoles("Admin","Manager","Employee"));

const stockFields = ["branch_id","category_id","supplier_id","name","sku","image_url","base_unit_id","reorder_level","available_balance","average_unit_cost","is_active"];
const stockMetadataFields = ["category_id","supplier_id","name","image_url","base_unit_id","reorder_level","is_active"];
const stockStateFields = ["available_balance","average_unit_cost"];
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
async function evaluateStockBranches(record, branches, actor) {
  for (const branch of branches) {
    await evaluateStockAlert({
      ...record,
      branch_id: branch.id,
      available_balance: branch.available_balance,
      average_unit_cost: branch.average_unit_cost,
    }, actor);
  }
}
async function stockItemRows({ req, itemId, transaction }) {
  const authorizedBranchIds = await getAuthorizedBranchIds(req.user, transaction);
  if (!authorizedBranchIds.length) return [];
  const replacements = { authorizedBranchIds };
  let conditions = `EXISTS (
    SELECT 1 FROM stock_item_branches sib
    JOIN branches b ON b.id = sib.branch_id
    WHERE sib.stock_item_id = si.id AND sib.is_active = true
      AND b.status = 'active' AND sib.branch_id IN (:authorizedBranchIds)
  )`;
  if (itemId !== undefined) {
    conditions += " AND si.id = :itemId";
    replacements.itemId = itemId;
  }
  let branchId;
  if (req.query.branch_id !== undefined) {
    branchId = await requireAuthorizedBranch(req.user, req.query.branch_id, transaction);
    conditions += ` AND EXISTS (
      SELECT 1 FROM stock_item_branches filter_sib
      WHERE filter_sib.stock_item_id = si.id AND filter_sib.branch_id = :branchId
        AND filter_sib.is_active = true
    )`;
    replacements.branchId = branchId;
  }
  return { authorizedBranchIds, branchId, conditions, replacements };
}

async function stockItemResponse(item, authorizedBranchIds, selectedBranchId, transaction) {
  const rows = await sequelize.query(
    `SELECT b.id, b.name, b.code, b.status,
            sib.available_balance, sib.average_unit_cost
       FROM stock_item_branches sib
       JOIN branches b ON b.id = sib.branch_id
      WHERE sib.stock_item_id = :itemId AND sib.is_active = true
        AND b.status = 'active' AND sib.branch_id IN (:authorizedBranchIds)
      ORDER BY b.name, b.id`,
    {
      replacements: { itemId: item.id, authorizedBranchIds },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  const record = typeof item.toJSON === "function" ? item.toJSON() : item;
  const branches = rows.map((branch) => ({
    id: String(branch.id),
    name: branch.name,
    code: branch.code,
    status: branch.status,
    available_balance: branch.available_balance,
    average_unit_cost: branch.average_unit_cost,
  }));
  const visibleBranchIds = branches.map((branch) => branch.id);
  const contextBranchId = selectedBranchId && visibleBranchIds.includes(String(selectedBranchId))
    ? String(selectedBranchId)
    : (visibleBranchIds.includes(String(record.branch_id))
      ? String(record.branch_id)
      : (visibleBranchIds[0] ?? null));
  const contextState = branches.find((branch) => branch.id === contextBranchId);
  return {
    ...record,
    primary_branch_id: visibleBranchIds.includes(String(record.branch_id))
      ? String(record.branch_id)
      : null,
    branch_id: contextBranchId,
    ...(contextState ? {
      available_balance: contextState.available_balance,
      average_unit_cost: contextState.average_unit_cost,
    } : {}),
    branches,
    branch_ids: visibleBranchIds,
  };
}

async function listStockItems(req, res, next) {
  try {
    const filter = await stockItemRows({ req });
    if (!filter.length && Array.isArray(filter)) {
      return success(res, HTTP_STATUS.OK, "Stock item retrieved.", {
        stock_item: [], stock_items: [], rows: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 },
      });
    }
    const { conditions, replacements, authorizedBranchIds, branchId } = filter;
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const search = String(req.query.search || req.query.q || "").trim();
    const extra = [];
    if (req.query.is_active !== undefined) {
      extra.push("si.is_active = :isActive");
      replacements.isActive = req.query.is_active === "true";
    }
    if (search) {
      extra.push("si.name ILIKE :search");
      replacements.search = `%${search}%`;
    }
    const where = [conditions, ...extra].join(" AND ");
    const [countRows] = await sequelize.query(
      `SELECT COUNT(DISTINCT si.id)::int AS total FROM stock_items si WHERE ${where}`,
      { replacements, transaction: undefined },
    );
    const itemIds = await sequelize.query(
      `SELECT si.id FROM stock_items si WHERE ${where}
       ORDER BY si.id ASC LIMIT :limit OFFSET :offset`,
      { replacements: { ...replacements, limit, offset: (page - 1) * limit }, type: QueryTypes.SELECT },
    );
    const items = itemIds.length
      ? await StockItem.findAll({ where: { id: itemIds.map((row) => row.id) }, order: [["id", "ASC"]] })
      : [];
    const responses = await Promise.all(items.map((item) => stockItemResponse(item, authorizedBranchIds, branchId)));
    const rows = responses.filter((item) => item.branch_ids.length > 0);
    const total = Number(countRows[0]?.total || 0);
    const data = {
      stock_item: rows,
      stock_items: rows,
      rows,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
    return success(res, HTTP_STATUS.OK, "Stock items retrieved.", data);
  } catch (error) { return next(error); }
}

async function getStockItem(req, res, next) {
  try {
    const filter = await stockItemRows({ req, itemId: req.params.id });
    if (!filter.length && Array.isArray(filter)) return failure(res, HTTP_STATUS.NOT_FOUND, "Stock item not found.");
    const { conditions, replacements, authorizedBranchIds, branchId } = filter;
    const rows = await sequelize.query(`SELECT si.id FROM stock_items si WHERE ${conditions}`,
      { replacements, type: QueryTypes.SELECT });
    if (!rows[0]) return failure(res, HTTP_STATUS.NOT_FOUND, "Stock item not found.");
    const item = await StockItem.findByPk(req.params.id);
    const response = await stockItemResponse(item, authorizedBranchIds, branchId);
    if (!response.branch_ids.length) return failure(res, HTTP_STATUS.NOT_FOUND, "Stock item not found.");
    return success(res, HTTP_STATUS.OK, "Stock item retrieved.", response);
  } catch (error) { return next(error); }
}

async function createStockItem(req, res, next) {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const branchIds = normalizeStockItemBranchIds(body.branch_ids, body.branch_id);
    const primaryBranchId = String(body.branch_id ?? branchIds[0]);
    if (!branchIds.includes(primaryBranchId)) {
      throw Object.assign(new Error("branch_id must be included in branch_ids."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const authorizedBranchIds = await getAuthorizedBranchIds(req.user, transaction);
    requireAuthorizedStockItemBranches(branchIds, authorizedBranchIds);
    const values = Object.fromEntries(Object.entries(body).filter(([key]) => stockFields.includes(key)));
    values.branch_id = primaryBranchId;
    if (body.category_id == null) {
      throw Object.assign(new Error("A stock category is required."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    values.sku = await reserveStockCategorySku(body.category_id, body.sku, transaction);
    const item = await StockItem.create(values, { transaction });
    for (const branchId of branchIds) {
      await sequelize.query(
        `INSERT INTO stock_item_branches(
           stock_item_id, branch_id, is_active, available_balance, average_unit_cost
         )
         VALUES(:itemId, :branchId, true, :balance, :unitCost)`,
        {
          replacements: {
            itemId: item.id,
            branchId,
            balance: branchId === primaryBranchId ? body.available_balance ?? 0 : 0,
            unitCost: branchId === primaryBranchId ? body.average_unit_cost ?? 0 : 0,
          },
          transaction,
        },
      );
    }
    const response = await stockItemResponse(item, authorizedBranchIds, primaryBranchId, transaction);
    await transaction.commit();
    await publishRecordAction({
      req, module: "inventory", moduleLabel: "Inventory", entityLabel: "stock item",
      action: "created", record: item, actionUrl: stockActionUrl(response),
    });
    await evaluateStockBranches(item.toJSON(), response.branches, req.user);
    return success(res, HTTP_STATUS.CREATED, "Stock item created.", response);
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
}

async function updateStockItem(req, res, next) {
  const transaction = await sequelize.transaction();
  try {
    const filter = await stockItemRows({ req, itemId: req.params.id, transaction });
    if (!filter.length && Array.isArray(filter)) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Stock item not found.");
    }
    const { authorizedBranchIds } = filter;
    const item = await StockItem.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!item || !(await isStockItemAssignedToBranch(item.id, req.query.branch_id || item.branch_id, transaction))) {
      const membershipRows = await sequelize.query(
        `SELECT 1 FROM stock_item_branches
          WHERE stock_item_id = :itemId AND is_active = true
            AND branch_id IN (:authorizedBranchIds) LIMIT 1`,
        { replacements: { itemId: req.params.id, authorizedBranchIds }, type: QueryTypes.SELECT, transaction },
      );
      if (!item || !membershipRows[0]) {
        await transaction.rollback();
        return failure(res, HTTP_STATUS.NOT_FOUND, "Stock item not found.");
      }
    }
    if (req.body.sku !== undefined && String(req.body.sku ?? "") !== String(item.sku ?? "")) {
      throw Object.assign(new Error("A stock item's SKU cannot be changed after it is created."), {
        status: HTTP_STATUS.BAD_REQUEST,
      });
    }
    const currentRows = await sequelize.query(
      `SELECT sib.branch_id FROM stock_item_branches sib
        JOIN branches b ON b.id = sib.branch_id
        WHERE sib.stock_item_id = :itemId AND sib.is_active = true
          AND b.status = 'active' ORDER BY sib.branch_id`,
      { replacements: { itemId: item.id }, type: QueryTypes.SELECT, transaction },
    );
    const currentBranchIds = currentRows.map((row) => String(row.branch_id));
    const body = req.body;
    const assignmentChanged = body.branch_ids !== undefined;
    let removedBranchIds = [];
    let branchIds = currentBranchIds;
    if (body.branch_ids !== undefined) {
      branchIds = normalizeStockItemBranchIds(body.branch_ids);
    }
    if (assignmentChanged) {
      if (currentBranchIds.some((id) => !authorizedBranchIds.includes(id))) {
        throw Object.assign(new Error("You must be authorized for every currently assigned branch to change this item's assignments."), { status: HTTP_STATUS.FORBIDDEN });
      }
      requireAuthorizedStockItemBranches(branchIds, authorizedBranchIds);
      if (body.branch_id !== undefined && !branchIds.includes(String(body.branch_id))) {
        throw Object.assign(new Error("branch_id must identify one of the resulting assigned branches."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      const removedRows = await sequelize.query(
        `SELECT branch_id, available_balance FROM stock_item_branches
          WHERE stock_item_id = :itemId AND is_active = true
            AND branch_id NOT IN (:branchIds)`,
        { replacements: { itemId: item.id, branchIds }, type: QueryTypes.SELECT, transaction },
      );
      removedBranchIds = removedRows.map((row) => String(row.branch_id));
      if (removedRows.some((row) => Number(row.available_balance) > 0)) {
        throw Object.assign(new Error("A branch assignment with remaining stock cannot be removed."), { status: HTTP_STATUS.CONFLICT });
      }
    }
    const primaryBranchId = branchIds.includes(String(item.branch_id)) ? String(item.branch_id) : branchIds[0];
    const selectedBranchId = body.branch_id !== undefined
      ? await requireAuthorizedBranch(req.user, body.branch_id, transaction)
      : assignmentChanged
        ? primaryBranchId
        : await resolveStockItemBranch(req.user, item.id, undefined, primaryBranchId, transaction);
    if (assignmentChanged && !branchIds.includes(selectedBranchId)) {
      throw Object.assign(new Error("branch_id must identify one of the resulting assigned branches."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (!assignmentChanged) await requireStockItemBranch(item.id, selectedBranchId, transaction);

    const previous = item.toJSON();
    const values = Object.fromEntries(Object.entries(body).filter(([key]) => stockMetadataFields.includes(key)));
    const stateValues = Object.fromEntries(Object.entries(body).filter(([key]) => stockStateFields.includes(key)));
    const changedFields = Object.keys(values).filter((key) => JSON.stringify(previous[key] ?? null) !== JSON.stringify(values[key] ?? null));
    if (assignmentChanged) changedFields.push("branch_ids");
    await item.update({
      ...values,
      ...(String(item.branch_id) !== primaryBranchId ? { branch_id: primaryBranchId } : {}),
    }, { transaction });
    if (assignmentChanged) {
      await syncStockItemBranches(item.id, branchIds, transaction);
      if (String(previous.branch_id) !== primaryBranchId) {
        const primaryState = await getStockItemBranchState(item.id, primaryBranchId, transaction);
        await item.update({
          available_balance: primaryState.available_balance,
          average_unit_cost: primaryState.average_unit_cost,
        }, { transaction });
      }
    }
    const previousState = await getStockItemBranchState(item.id, selectedBranchId, transaction);
    if (Object.keys(stateValues).length) {
      await updateStockItemBranchState(item.id, selectedBranchId, stateValues, transaction);
      if (Object.keys(stateValues).some((field) =>
        JSON.stringify(previousState[field] ?? null) !== JSON.stringify(stateValues[field] ?? null))) {
        changedFields.push(...Object.keys(stateValues));
      }
    }
    const response = await stockItemResponse(item, authorizedBranchIds, selectedBranchId, transaction);
    await transaction.commit();
    if (removedBranchIds.length) {
      await resolveStockAlertsForBranches(item.id, removedBranchIds);
    }
    if (changedFields.length) {
      const quantityChanged = changedFields.includes("available_balance");
      await publishRecordAction({
        req, module: "inventory", moduleLabel: "Inventory", entityLabel: "stock item",
        action: "updated", record: response, actionUrl: stockActionUrl(response),
        details: { changed_fields: changedFields },
        description: quantityChanged ? `Quantity changed from ${previousState.available_balance} to ${response.available_balance}.` : undefined,
        severity: quantityChanged ? "warning" : "info",
      });
      if (changedFields.some((field) => stockStateFields.includes(field) ||
        ["reorder_level", "is_active", "branch_ids"].includes(field))) {
        const branchesToEvaluate = changedFields.some((field) =>
          ["reorder_level", "is_active", "branch_ids"].includes(field))
          ? response.branches
          : [response.branches.find((branch) => branch.id === selectedBranchId)].filter(Boolean);
        await evaluateStockBranches(item.toJSON(), branchesToEvaluate, req.user);
      }
    }
    return success(res, HTTP_STATUS.OK, "Stock item updated.", response);
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
}

async function removeStockItem(req, res, next) {
  try {
    const filter = await stockItemRows({ req, itemId: req.params.id });
    if (!filter.length && Array.isArray(filter)) return failure(res, HTTP_STATUS.NOT_FOUND, "Stock item not found.");
    const { conditions, replacements, authorizedBranchIds } = filter;
    const found = await sequelize.query(`SELECT si.id FROM stock_items si WHERE ${conditions}`,
      { replacements, type: QueryTypes.SELECT });
    if (!found[0]) return failure(res, HTTP_STATUS.NOT_FOUND, "Stock item not found.");
    const item = await StockItem.findByPk(req.params.id);
    const branchId = await resolveStockItemBranch(req.user, item.id, req.query.branch_id, item.branch_id);
    await item.update({ is_active: false });
    const response = await stockItemResponse(item, authorizedBranchIds, branchId);
    await publishRecordAction({
      req, module: "inventory", moduleLabel: "Inventory", entityLabel: "stock item",
      action: "archived", record: response, actionUrl: stockActionUrl(response),
    });
    await evaluateStockBranches(item.toJSON(), response.branches, req.user);
    return success(res, HTTP_STATUS.OK, "Stock item deleted.", {});
  } catch (error) { return next(error); }
}

router.get("/getAllItems", listStockItems);
router.get("/getItemById/:id", getStockItem);
router.get("/sku/preview/:categoryId", async (req, res, next) => {
  try {
    const preview = await previewStockCategorySku(req.params.categoryId);
    return success(res, HTTP_STATUS.OK, "Stock SKU preview retrieved.", preview);
  } catch (error) { return next(error); }
});
router.post("/createItem", requireRoles("Admin","Manager"), validate(stockItemBodySchema), createStockItem);
router.put("/updateItem/:id", requireRoles("Admin","Manager"), validate(stockItemBodySchema), updateStockItem);
router.delete("/deleteItem/:id", requireRoles("Admin"), removeStockItem);
router.get("/", listStockItems);
router.post("/items", requireRoles("Admin","Manager"), validate(stockItemBodySchema), createStockItem);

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
    const branchId = await resolveStockItemBranch(
      req.user, item.id, req.body.branch_id, item.branch_id, transaction,
    );
    const branchState = await getStockItemBranchState(item.id, branchId, transaction, true);
    if (!item.base_unit_id) {
      throw Object.assign(new Error("The stock item has no base unit configured."), { status: HTTP_STATUS.CONFLICT });
    }

    const { type, quantity, reason } = req.body;
    const beforeQuantity = Number(branchState.available_balance);
    const averageUnitCost = Number(branchState.average_unit_cost || 0);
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

    const updatedState = await updateStockItemBranchState(item.id, branchId, {
      available_balance: afterQuantity,
      ...(type === "in" ? { average_unit_cost: updatedAverageUnitCost } : {}),
    }, transaction);

    const [movements] = await sequelize.query(
      `INSERT INTO stock_movements(branch_id, stock_item_id, movement_type, quantity_delta, unit_id, movement_group_id, idempotency_key, unit_cost_snapshot, reason, created_by)
       VALUES (:branch, :stockItem, :movementType, :quantityDelta, :unit, :groupId, :idempotencyKey, :unitCost, :reason, :user)
       RETURNING id, created_at`,
      {
        replacements: {
          branch: branchId,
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
      record: { ...item.toJSON(), branch_id: branchId },
      actionUrl: stockActionUrl({ ...item.toJSON(), branch_id: branchId }),
      details: { movement_type: movementType, quantity_delta: quantityDelta, reason },
      description: `Stock changed from ${beforeQuantity} to ${afterQuantity}.`,
      severity: "warning",
    });
    await evaluateStockAlert({ ...item.toJSON(), ...updatedState, branch_id: branchId }, req.user);
    return success(res, HTTP_STATUS.CREATED, "Stock movement recorded.", {
      stock_item_id: item.id,
      branch_id: branchId,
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
    const branchIds = await getAuthorizedBranchIds(req.user);
    if (!branchIds.length) return success(res, HTTP_STATUS.OK, "Purchases retrieved.", { purchases: [], rows: [], pagination: { total: 0 } });
    const where = { branch_id: { [Op.in]: branchIds } };
    if (req.query.branch_id !== undefined) where.branch_id = await requireAuthorizedBranch(req.user, req.query.branch_id);
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const result = await Purchase.findAndCountAll({ where, order: [["created_at","DESC"]], limit, offset: (Math.max(Number(req.query.page)||1,1)-1)*limit });
    return success(res, HTTP_STATUS.OK, "Purchases retrieved.", { purchases: result.rows, rows: result.rows, pagination: { total: result.count } });
  } catch (error) { return next(error); }
});

router.get("/getPurchaseById/:id", async (req, res, next) => {
  try {
    const purchase = await Purchase.findByPk(req.params.id);
    if (!purchase) return failure(res, HTTP_STATUS.NOT_FOUND, "Purchase not found.");
    await requireAuthorizedBranch(req.user, purchase.branch_id);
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
    const purchaseBranchId = await requireAuthorizedBranch(req.user, body.branch_id, transaction);
    for (const purchaseItem of items) {
      const stockItem = await StockItem.findByPk(purchaseItem.stock_item_id, { transaction });
      if (!stockItem || !stockItem.is_active) {
        throw Object.assign(new Error("Purchase items must reference active stock items."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      await requireStockItemBranch(purchaseItem.stock_item_id, purchaseBranchId, transaction);
    }
    const total = items.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_cost || 0), 0);
    const purchase = await Purchase.create({
      branch_id: purchaseBranchId,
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
        branch_id: purchaseBranchId,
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
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.post("/purchases/:id/receive", requireRoles("Admin","Manager"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const purchase = await Purchase.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!purchase) throw Object.assign(new Error("Purchase not found."), { status: HTTP_STATUS.NOT_FOUND });
    await requireAuthorizedBranch(req.user, purchase.branch_id, transaction);
    if (purchase.status !== "draft") {
      throw Object.assign(new Error(purchase.status === "received" ? "Purchase already received." : "Only draft purchases can be received."), {
        status: HTTP_STATUS.CONFLICT,
      });
    }
    const items = await PurchaseItem.findAll({ where: { purchase_id: purchase.id }, transaction, lock: transaction.LOCK.UPDATE });
    for (const item of items) {
      if (String(item.branch_id) !== String(purchase.branch_id)) {
        throw Object.assign(new Error("Purchase items must belong to the purchase branch."), { status: HTTP_STATUS.CONFLICT });
      }
      const stockItem = await StockItem.findByPk(item.stock_item_id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!stockItem || !stockItem.is_active) {
        throw Object.assign(new Error("An active assigned stock item is required to receive this purchase."), { status: HTTP_STATUS.CONFLICT });
      }
      await requireStockItemBranch(item.stock_item_id, item.branch_id, transaction);
      const state = await getStockItemBranchState(item.stock_item_id, item.branch_id, transaction, true);
      const quantity = item.quantity_base;
      const nextBalance = Number(state.available_balance) + Number(quantity);
      const nextAverageCost = nextBalance > 0
        ? ((Number(state.available_balance) * Number(state.average_unit_cost)) +
          (Number(quantity) * Number(item.unit_cost_snapshot))) / nextBalance
        : 0;
      await sequelize.query(
        `INSERT INTO stock_movements(branch_id, stock_item_id, purchase_item_id, movement_type, quantity_delta, unit_id, batch_code_snapshot, expiry_date_snapshot, movement_group_id, idempotency_key, unit_cost_snapshot, created_by)
         VALUES (:branch, :stock, :purchaseItem, 'receipt', :quantity, :unit, :batch, :expiry, gen_random_uuid(), :idem, :cost, :user)`,
        { replacements: { branch: item.branch_id, stock: item.stock_item_id, purchaseItem: item.id, quantity, unit: item.unit_id, batch: item.batch_code, expiry: item.expiry_date, idem: `${purchase.idempotency_key}:${item.id}`, cost: item.unit_cost_snapshot, user: req.user.id }, transaction },
      );
      await updateStockItemBranchState(item.stock_item_id, item.branch_id, {
        available_balance: nextBalance,
        average_unit_cost: nextAverageCost,
      }, transaction);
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
      if (stockItem) {
        const state = await getStockItemBranchState(purchaseItem.stock_item_id, purchaseItem.branch_id);
        await evaluateStockAlert({ ...stockItem.toJSON(), ...state, branch_id: purchaseItem.branch_id }, req.user);
      }
    }
    return success(res, HTTP_STATUS.OK, "Purchase received.", purchase);
  } catch (error) { if (!transaction.finished) await transaction.rollback(); return next(error); }
});

router.post("/purchases/:id/cancel", requireRoles("Admin","Manager"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const purchase = await Purchase.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!purchase) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Purchase not found.");
    }
    await requireAuthorizedBranch(req.user, purchase.branch_id, transaction);
    if (purchase.status === "cancelled") {
      throw Object.assign(new Error("Purchase is already cancelled."), { status: HTTP_STATUS.CONFLICT });
    }

    const alerts = [];
    if (purchase.status === "received") {
      const items = await PurchaseItem.findAll({
        where: { purchase_id: purchase.id }, transaction, lock: transaction.LOCK.UPDATE,
      });
      const receiptMovements = [];
      const totals = new Map();
      for (const item of items) {
        if (String(item.branch_id) !== String(purchase.branch_id)) {
          throw Object.assign(new Error("Purchase items must belong to the purchase branch."), { status: HTTP_STATUS.CONFLICT });
        }
        await requireStockItemBranch(item.stock_item_id, item.branch_id, transaction);
        const movements = await sequelize.query(
          `SELECT id, purchase_item_id, stock_item_id, branch_id, quantity_delta, unit_id, unit_cost_snapshot
             FROM stock_movements
            WHERE purchase_item_id = :purchaseItemId AND movement_type = 'receipt'
            ORDER BY id FOR UPDATE`,
          { replacements: { purchaseItemId: item.id }, type: QueryTypes.SELECT, transaction },
        );
        if (!movements.length) {
          throw Object.assign(new Error("Received purchase history is incomplete; cancellation was not applied."), { status: HTTP_STATUS.CONFLICT });
        }
        for (const movement of movements) {
          receiptMovements.push(movement);
          const key = `${movement.stock_item_id}:${movement.branch_id}`;
          const total = totals.get(key) || {
            stockItemId: String(movement.stock_item_id),
            branchId: String(movement.branch_id),
            quantity: 0,
            receiptValue: 0,
          };
          total.quantity += Number(movement.quantity_delta);
          total.receiptValue += Number(movement.quantity_delta) * Number(movement.unit_cost_snapshot || 0);
          totals.set(key, total);
        }
      }

      for (const total of totals.values()) {
        const stockItem = await StockItem.findByPk(total.stockItemId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!stockItem) throw Object.assign(new Error("Stock item not found."), { status: HTTP_STATUS.CONFLICT });
        await requireStockItemBranch(total.stockItemId, total.branchId, transaction);
        const state = await getStockItemBranchState(total.stockItemId, total.branchId, transaction, true);
        const beforeBalance = Number(state.available_balance);
        const afterBalance = beforeBalance - total.quantity;
        if (afterBalance < -0.0005) {
          throw Object.assign(new Error("Received stock has already been consumed; the purchase cannot be cancelled."), { status: HTTP_STATUS.CONFLICT });
        }
        const afterValue = beforeBalance * Number(state.average_unit_cost) - total.receiptValue;
        if (afterBalance > 0 && afterValue < -0.005) {
          throw Object.assign(new Error("The stock value cannot be reversed without making average cost negative."), { status: HTTP_STATUS.CONFLICT });
        }
        const afterAverageCost = afterBalance <= 0.0005 ? 0 : Math.max(0, afterValue / afterBalance);
        const updatedState = await updateStockItemBranchState(total.stockItemId, total.branchId, {
          available_balance: Math.max(0, afterBalance),
          average_unit_cost: afterAverageCost,
        }, transaction);
        alerts.push({ stockItem, branchId: total.branchId, state: updatedState });
      }

      for (const movement of receiptMovements) {
        await sequelize.query(
          `INSERT INTO stock_movements(
             branch_id, stock_item_id, purchase_item_id, reversal_of_movement_id,
             movement_type, quantity_delta, unit_id, movement_group_id, idempotency_key,
             unit_cost_snapshot, reason, created_by
           )
           VALUES(:branch, :stock, :purchaseItem, :reversalOf, 'receipt_reversal',
                  :quantity, :unit, gen_random_uuid(), :key, :unitCost,
                  'Purchase receipt reversed by cancellation.', :user)`,
          {
            replacements: {
              branch: movement.branch_id,
              stock: movement.stock_item_id,
              purchaseItem: movement.purchase_item_id,
              reversalOf: movement.id,
              quantity: -Number(movement.quantity_delta),
              unit: movement.unit_id,
              key: crypto.createHash("sha256").update(`${purchase.id}:${movement.id}:cancel`).digest("hex"),
              unitCost: movement.unit_cost_snapshot,
              user: req.user.id,
            },
            transaction,
          },
        );
      }
    } else if (purchase.status !== "draft") {
      throw Object.assign(new Error("Only draft or received purchases can be cancelled."), { status: HTTP_STATUS.CONFLICT });
    }
    await purchase.update({ status: "cancelled", cancelled_at: new Date() }, { transaction });
    await transaction.commit();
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
    for (const alert of alerts) {
      await evaluateStockAlert({
        ...alert.stockItem.toJSON(),
        ...alert.state,
        branch_id: alert.branchId,
      }, req.user);
    }
    return success(res, HTTP_STATUS.OK, "Purchase cancelled.", purchase);
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.post("/addUsage", requireRoles("Admin","Manager"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const { branch_id, stock_item_id, quantity, unit_id, usage_date, reason } = req.body;
    if (!branch_id || !stock_item_id || !quantity) throw Object.assign(new Error("branch_id, stock_item_id and quantity are required."), { status: HTTP_STATUS.BAD_REQUEST });
    const branchId = await requireAuthorizedBranch(req.user, branch_id, transaction);
    await requireStockItemBranch(stock_item_id, branchId, transaction);
    const item = await StockItem.findByPk(stock_item_id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!item || !item.is_active) throw Object.assign(new Error("Active stock item not found."), { status: HTTP_STATUS.NOT_FOUND });
    const state = await getStockItemBranchState(item.id, branchId, transaction, true);
    if (Number(state.available_balance) < Number(quantity)) throw Object.assign(new Error("Insufficient stock balance."), { status: HTTP_STATUS.CONFLICT });
    const movementGroupId = crypto.randomUUID();
    const idempotencyKey = crypto.randomUUID();
    const [movements] = await sequelize.query(
      `INSERT INTO stock_movements(branch_id,stock_item_id,movement_type,quantity_delta,unit_id,batch_code_snapshot,expiry_date_snapshot,movement_group_id,idempotency_key,unit_cost_snapshot,reason,created_by)
       VALUES(:branch,:stock,'usage',:delta,:unit,NULL,NULL,:groupId,:idem,:unitCost,:reason,:user)
       RETURNING id, created_at`,
      { replacements:{branch:branchId,stock:stock_item_id,delta:-Math.abs(Number(quantity)),unit:unit_id||item.base_unit_id,groupId:movementGroupId,idem:idempotencyKey,unitCost:state.average_unit_cost,reason:reason||"Daily usage",user:req.user.id}, transaction },
    );
    const updatedState = await updateStockItemBranchState(item.id, branchId, {
      available_balance: Number(state.available_balance) - Math.abs(Number(quantity)),
    }, transaction);
    await transaction.commit();
    await publishRecordAction({
      req,
      module: "inventory",
      moduleLabel: "Daily usage",
      entityLabel: "usage record",
      action: "created",
      record: { id: movements[0].id, branch_id: branchId, stock_item_id, name: item.name, created_at: movements[0].created_at },
      actionUrl: stockActionUrl({ ...item.toJSON(), branch_id: branchId }),
      details: { quantity: Number(quantity), reason: reason || "Daily usage", stock_item_id },
      description: `${Number(quantity)} units were used from ${item.name}.`,
      severity: "warning",
    });
    await evaluateStockAlert({ ...item.toJSON(), ...updatedState, branch_id: branchId }, req.user);
    return success(res,HTTP_STATUS.CREATED,"Daily usage recorded.",{ branch_id: branchId, stock_item_id, quantity:Number(quantity), available_balance:updatedState.available_balance, usage_date:usage_date||new Date().toISOString().slice(0,10) });
  } catch(error){ if (!transaction.finished) await transaction.rollback(); return next(error); }
});

router.get("/getAllUsages", async (req,res,next) => {
  try {
    const branchIds = await getAuthorizedBranchIds(req.user);
    if (!branchIds.length) return success(res,HTTP_STATUS.OK,"Usages retrieved.",{ rows: [], usages: [] });
    const selectedBranch = req.query.branch_id === undefined
      ? branchIds
      : [await requireAuthorizedBranch(req.user, req.query.branch_id)];
    const [rows] = await sequelize.query(
      `SELECT sm.* FROM stock_movements sm
        JOIN stock_item_branches sib ON sib.stock_item_id = sm.stock_item_id
          AND sib.branch_id = sm.branch_id AND sib.is_active = true
        JOIN branches b ON b.id = sm.branch_id AND b.status = 'active'
        WHERE sm.movement_type='usage'
          AND sm.branch_id IN (:branchIds) ORDER BY sm.created_at DESC LIMIT 100`,
      { replacements: { branchIds: selectedBranch } },
    );
    return success(res,HTTP_STATUS.OK,"Usages retrieved.",{ rows, usages:rows });
  } catch(error){ return next(error); }
});

router.get("/getUsageById/:id", async (req,res,next) => {
  try {
    const [rows] = await sequelize.query(`SELECT * FROM stock_movements WHERE id=:id AND movement_type='usage'`, { replacements:{id:req.params.id} });
    if (!rows.length) return failure(res,HTTP_STATUS.NOT_FOUND,"Usage not found.");
    await requireAuthorizedBranch(req.user, rows[0].branch_id);
    await requireStockItemBranch(rows[0].stock_item_id, rows[0].branch_id);
    return success(res,HTTP_STATUS.OK,"Usage retrieved.",rows[0]);
  } catch(error){ return next(error); }
});

router.put("/updateUsage/:id", requireRoles("Admin","Manager"), async (req,res,next) => {
  try {
    const [existing] = await sequelize.query(
      "SELECT stock_item_id, branch_id FROM stock_movements WHERE id=:id AND movement_type='usage'",
      { replacements: { id: req.params.id } },
    );
    if (existing[0]) {
      await requireAuthorizedBranch(req.user, existing[0].branch_id);
      await requireStockItemBranch(existing[0].stock_item_id, existing[0].branch_id);
    }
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
    const [existing] = await sequelize.query(
      "SELECT stock_item_id, branch_id FROM stock_movements WHERE id=:id AND movement_type='usage'",
      { replacements: { id: req.params.id } },
    );
    if (existing[0]) {
      await requireAuthorizedBranch(req.user, existing[0].branch_id);
      await requireStockItemBranch(existing[0].stock_item_id, existing[0].branch_id);
    }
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
    const branchIds = await getAuthorizedBranchIds(req.user);
    if (!branchIds.length) {
      return success(res,HTTP_STATUS.OK,"Dashboard retrieved.",{
        stock:{items:0,balance:0},purchases:{count:0,value:0},orders:{count:0,sales:0},
      });
    }
    const selectedBranches = req.query.branch_id === undefined
      ? branchIds
      : [await requireAuthorizedBranch(req.user, req.query.branch_id)];
    const [stock] = await sequelize.query(
      `SELECT COUNT(*)::int AS items, COALESCE(SUM(sib.available_balance),0) AS balance
         FROM stock_item_branches sib
         JOIN stock_items si ON si.id = sib.stock_item_id
         JOIN branches b ON b.id = sib.branch_id AND b.status = 'active'
        WHERE si.is_active AND sib.is_active = true
          AND sib.branch_id IN (:branchIds)`,
      { replacements: { branchIds: selectedBranches } },
    );
    const [purchases] = await sequelize.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount),0) AS value
         FROM purchases WHERE status='received' AND branch_id IN (:branchIds)`,
      { replacements: { branchIds: selectedBranches } },
    );
    const [orders] = await sequelize.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount),0) AS sales
         FROM orders WHERE status='completed' AND branch_id IN (:branchIds)`,
      { replacements: { branchIds: selectedBranches } },
    );
    return success(res,HTTP_STATUS.OK,"Dashboard retrieved.",{stock:stock[0],purchases:purchases[0],orders:orders[0]});
  } catch(error){ return next(error); }
});

export default router;
