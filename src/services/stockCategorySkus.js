import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";
import { HTTP_STATUS } from "../config/httpStatus.js";

const MAX_SKU_LENGTH = 64;
const MAX_CANDIDATE_ATTEMPTS = 10000;

export function parseInitialStockSku(value) {
  const sku = String(value ?? "").trim().toUpperCase();
  const match = /^([A-Z0-9._/-]*?)(\d+)$/.exec(sku);
  if (!match || sku.length > MAX_SKU_LENGTH) {
    throw Object.assign(
      new Error("Enter an initial SKU of up to 64 letters, numbers, '.', '_', '/', or '-' that ends in a number."),
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }
  return {
    sku,
    prefix: match[1],
    number: BigInt(match[2]),
    padding: match[2].length,
  };
}

export function formatStockSku(prefix, number, padding) {
  const digits = BigInt(number).toString();
  const sku = `${prefix}${digits.padStart(Number(padding), "0")}`;
  if (sku.length > MAX_SKU_LENGTH) {
    throw Object.assign(new Error("The stock category SKU sequence exceeded the maximum SKU length."), {
      status: HTTP_STATUS.CONFLICT,
    });
  }
  return sku;
}

function validateCategoryId(categoryId) {
  if (!/^[1-9]\d*$/.test(String(categoryId ?? ""))) {
    throw Object.assign(new Error("A valid stock category ID is required."), {
      status: HTTP_STATUS.BAD_REQUEST,
    });
  }
  return String(categoryId);
}

async function loadStockCategory(categoryId, transaction, lock = false) {
  const id = validateCategoryId(categoryId);
  const rows = await sequelize.query(
    `SELECT id, stock_sku_prefix, stock_sku_next_number, stock_sku_padding
       FROM categories
      WHERE id = :categoryId AND category_type = 'stock' AND is_active = true
      ${lock ? "FOR UPDATE" : ""}`,
    { replacements: { categoryId: id }, type: QueryTypes.SELECT, transaction },
  );
  if (!rows[0]) {
    throw Object.assign(new Error("Active stock category not found."), {
      status: HTTP_STATUS.NOT_FOUND,
    });
  }
  return rows[0];
}

async function lockSku(sku, transaction) {
  await sequelize.query(
    "SELECT pg_advisory_xact_lock(20261225, hashtext(:sku))",
    { replacements: { sku: sku.toUpperCase() }, transaction },
  );
}

async function skuExists(sku, transaction) {
  const rows = await sequelize.query(
    `SELECT id FROM stock_items
      WHERE upper(sku) = :sku
      ORDER BY id
      LIMIT 1`,
    {
      replacements: { sku: sku.toUpperCase() },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return rows.length > 0;
}

async function updateStockCategorySequence(categoryId, prefix, nextNumber, padding, transaction) {
  await sequelize.query(
    `UPDATE categories
        SET stock_sku_prefix = :prefix,
            stock_sku_next_number = :nextNumber,
            stock_sku_padding = :padding,
            updated_at = now()
      WHERE id = :categoryId AND category_type = 'stock'`,
    {
      replacements: {
        categoryId,
        prefix,
        nextNumber: String(nextNumber),
        padding,
      },
      transaction,
    },
  );
}

export async function previewStockCategorySku(categoryId) {
  const category = await loadStockCategory(categoryId);
  if (category.stock_sku_next_number == null || category.stock_sku_prefix == null ||
      category.stock_sku_padding == null) {
    return {
      category_id: String(category.id),
      next_sku: null,
      requires_initial_sku: true,
    };
  }

  let number = BigInt(category.stock_sku_next_number);
  for (let attempt = 0; attempt < MAX_CANDIDATE_ATTEMPTS; attempt += 1) {
    const sku = formatStockSku(category.stock_sku_prefix, number, category.stock_sku_padding);
    if (!await skuExists(sku)) {
      return {
        category_id: String(category.id),
        next_sku: sku,
        requires_initial_sku: false,
      };
    }
    number += 1n;
  }
  throw Object.assign(new Error("Could not find an available SKU in the category sequence."), {
    status: HTTP_STATUS.CONFLICT,
  });
}

export async function reserveStockCategorySku(categoryId, initialSku, transaction) {
  const category = await loadStockCategory(categoryId, transaction, true);
  const hasSequence = category.stock_sku_next_number != null &&
    category.stock_sku_prefix != null && category.stock_sku_padding != null;

  if (!hasSequence) {
    const initial = parseInitialStockSku(initialSku);
    await lockSku(initial.sku, transaction);
    if (await skuExists(initial.sku, transaction)) {
      throw Object.assign(new Error("That SKU is already assigned to a stock item."), {
        status: HTTP_STATUS.CONFLICT,
      });
    }
    await updateStockCategorySequence(
      String(category.id),
      initial.prefix,
      initial.number + 1n,
      initial.padding,
      transaction,
    );
    return initial.sku;
  }

  let number = BigInt(category.stock_sku_next_number);
  for (let attempt = 0; attempt < MAX_CANDIDATE_ATTEMPTS; attempt += 1) {
    const sku = formatStockSku(category.stock_sku_prefix, number, category.stock_sku_padding);
    await lockSku(sku, transaction);
    if (!await skuExists(sku, transaction)) {
      await updateStockCategorySequence(
        String(category.id),
        category.stock_sku_prefix,
        number + 1n,
        Number(category.stock_sku_padding),
        transaction,
      );
      return sku;
    }
    number += 1n;
  }
  throw Object.assign(new Error("Could not find an available SKU in the category sequence."), {
    status: HTTP_STATUS.CONFLICT,
  });
}
