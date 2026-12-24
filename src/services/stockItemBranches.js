import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";
import { HTTP_STATUS } from "../config/httpStatus.js";

export function normalizeStockItemBranchIds(branchIds, legacyBranchId) {
  const ids = branchIds === undefined
    ? (legacyBranchId == null ? [] : [legacyBranchId])
    : branchIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => !/^[1-9]\d*$/.test(String(id)))) {
    throw Object.assign(new Error("At least one valid branch ID is required."), { status: HTTP_STATUS.BAD_REQUEST });
  }
  const normalized = ids.map(String);
  if (new Set(normalized).size !== normalized.length) {
    throw Object.assign(new Error("A branch can only be assigned to a stock item once."), { status: HTTP_STATUS.BAD_REQUEST });
  }
  return normalized;
}

export function requireAuthorizedStockItemBranches(branchIds, authorizedBranchIds) {
  if (branchIds.some((branchId) => !authorizedBranchIds.includes(branchId))) {
    throw Object.assign(new Error("Every assigned branch must be active and authorized for your account."), { status: HTTP_STATUS.FORBIDDEN });
  }
  return branchIds;
}

export async function syncStockItemBranches(stockItemId, branchIds, transaction) {
  await sequelize.query(
    `UPDATE stock_item_branches SET is_active = false, updated_at = now()
      WHERE stock_item_id = :itemId AND is_active = true`,
    { replacements: { itemId: stockItemId }, transaction },
  );
  for (const branchId of branchIds) {
    await sequelize.query(
      `INSERT INTO stock_item_branches(
         stock_item_id, branch_id, is_active, available_balance, average_unit_cost
       )
       VALUES(:itemId, :branchId, true, 0, 0)
       ON CONFLICT(stock_item_id, branch_id)
       DO UPDATE SET is_active = true, updated_at = now()`,
      { replacements: { itemId: stockItemId, branchId }, transaction },
    );
  }
}

export async function getStockItemBranchState(stockItemId, branchId, transaction, lock = false) {
  const rows = await sequelize.query(
    `SELECT available_balance, average_unit_cost
       FROM stock_item_branches
      WHERE stock_item_id = :stockItemId AND branch_id = :branchId
        AND is_active = true
      ${lock ? "FOR UPDATE" : ""}`,
    {
      replacements: { stockItemId, branchId },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  if (!rows[0]) {
    throw Object.assign(new Error("The stock item is not assigned to the selected active branch."), { status: HTTP_STATUS.FORBIDDEN });
  }
  return rows[0];
}

export async function updateStockItemBranchState(stockItemId, branchId, values, transaction) {
  const allowedFields = ["available_balance", "average_unit_cost"];
  const fields = Object.keys(values).filter((field) => allowedFields.includes(field));
  if (!fields.length) return getStockItemBranchState(stockItemId, branchId, transaction);
  const replacements = { stockItemId, branchId };
  const assignments = fields.map((field) => {
    replacements[field] = values[field];
    return `"${field}" = :${field}`;
  });
  await sequelize.query(
    `UPDATE stock_item_branches
        SET ${assignments.join(", ")}, updated_at = now()
      WHERE stock_item_id = :stockItemId AND branch_id = :branchId
        AND is_active = true`,
    { replacements, transaction },
  );
  await sequelize.query(
    `UPDATE stock_items si
        SET available_balance = sib.available_balance,
            average_unit_cost = sib.average_unit_cost,
            updated_at = now()
       FROM stock_item_branches sib
      WHERE si.id = :stockItemId
        AND si.branch_id = :branchId
        AND sib.stock_item_id = si.id AND sib.branch_id = :branchId`,
    { replacements: { stockItemId, branchId }, transaction },
  );
  return getStockItemBranchState(stockItemId, branchId, transaction);
}

export async function getAuthorizedBranchIds(user, transaction) {
  const rows = await sequelize.query(
    `SELECT b.id
       FROM branches b
      WHERE b.status = 'active'
        AND (
          :isAdmin
          OR EXISTS (
            SELECT 1
              FROM user_role_assignments ura
              JOIN roles assigned_role ON assigned_role.id = ura.role_id AND assigned_role.is_active = true
             WHERE ura.user_id = :userId
               AND ura.branch_id = b.id
               AND ura.is_active = true
               AND ura.effective_from <= CURRENT_DATE
               AND (ura.effective_to IS NULL OR ura.effective_to >= CURRENT_DATE)
          )
        )
      ORDER BY b.id`,
    {
      replacements: { isAdmin: user.role === "Admin", userId: user.id },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return rows.map((row) => String(row.id));
}

export async function requireAuthorizedBranch(user, branchId, transaction) {
  if (!/^[1-9]\d*$/.test(String(branchId ?? ""))) {
    throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
  }
  const authorizedBranchIds = await getAuthorizedBranchIds(user, transaction);
  if (!authorizedBranchIds.includes(String(branchId))) {
    throw Object.assign(new Error("The selected branch is not active or is not assigned to your account."), { status: HTTP_STATUS.FORBIDDEN });
  }
  return String(branchId);
}

export async function isStockItemAssignedToBranch(stockItemId, branchId, transaction) {
  const rows = await sequelize.query(
    `SELECT 1
       FROM stock_item_branches sib
       JOIN branches b ON b.id = sib.branch_id
      WHERE sib.stock_item_id = :stockItemId
        AND sib.branch_id = :branchId
        AND sib.is_active = true
        AND b.status = 'active'
      LIMIT 1`,
    {
      replacements: { stockItemId, branchId },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return rows.length > 0;
}

export async function requireStockItemBranch(stockItemId, branchId, transaction) {
  if (!await isStockItemAssignedToBranch(stockItemId, branchId, transaction)) {
    throw Object.assign(new Error("The stock item is not assigned to the selected active branch."), { status: HTTP_STATUS.FORBIDDEN });
  }
}

export async function resolveStockItemBranch(user, stockItemId, requestedBranchId, legacyBranchId, transaction) {
  const authorizedBranchIds = await getAuthorizedBranchIds(user, transaction);
  if (requestedBranchId != null) {
    const branchId = await requireAuthorizedBranch(user, requestedBranchId, transaction);
    await requireStockItemBranch(stockItemId, branchId, transaction);
    return branchId;
  }
  const assignedRows = authorizedBranchIds.length
    ? await sequelize.query(
      `SELECT sib.branch_id
         FROM stock_item_branches sib
         JOIN branches b ON b.id = sib.branch_id
        WHERE sib.stock_item_id = :stockItemId
          AND sib.is_active = true AND b.status = 'active'
          AND sib.branch_id IN (:authorizedBranchIds)
        ORDER BY sib.branch_id`,
      {
        replacements: { stockItemId, authorizedBranchIds },
        type: QueryTypes.SELECT,
        transaction,
      },
    )
    : [];
  const assignedBranchIds = assignedRows.map((row) => String(row.branch_id));
  if (legacyBranchId != null && assignedBranchIds.includes(String(legacyBranchId))) {
    return String(legacyBranchId);
  }
  if (assignedBranchIds.length) return assignedBranchIds[0];
  throw Object.assign(new Error("No assigned active branch is authorized for this stock item."), { status: HTTP_STATUS.FORBIDDEN });
}
