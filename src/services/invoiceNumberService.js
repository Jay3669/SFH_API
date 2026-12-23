import { QueryTypes } from "sequelize";
import { databaseSchema, sequelize } from "../config/database.js";
import { HTTP_STATUS } from "../config/httpStatus.js";

function conflict(message) {
  return Object.assign(new Error(message), { status: HTTP_STATUS.CONFLICT });
}

function normalizeInvoicePrefix(value) {
  const prefix = value === undefined || value === null ? "POS" : String(value).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,11}$/.test(prefix)) {
    throw conflict("The invoice prefix setting is invalid.");
  }
  return prefix.toUpperCase();
}

function parseSequence(value) {
  const text = typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : typeof value === "string"
      ? value
      : "";
  if (!/^[1-9]\d*$/.test(text)) {
    throw conflict("The next invoice number setting is invalid.");
  }
  return BigInt(text);
}

export async function createInvoiceReference({ invoicePrefix, userId, transaction }) {
  const prefix = normalizeInvoicePrefix(invoicePrefix);
  const lockKey = `invoice-number-sequence:${databaseSchema}`;

  await sequelize.query(
    "SELECT pg_advisory_xact_lock(hashtext(:lockKey))",
    { replacements: { lockKey }, transaction },
  );
  const rows = await sequelize.query(
    `SELECT id, value
       FROM restaurant_settings
      WHERE branch_id IS NULL AND key = 'nextInvoiceNumber'
      ORDER BY id
      FOR UPDATE`,
    { type: QueryTypes.SELECT, transaction },
  );
  const currentNumber = rows.length
    ? rows.map((row) => parseSequence(row.value)).reduce((highest, value) => value > highest ? value : highest)
    : 1n;
  const reference = `${prefix}-${currentNumber.toString().padStart(6, "0")}`;
  if (reference.length > 48) {
    throw conflict("The next invoice number exceeds the supported bill reference length.");
  }

  const nextNumber = JSON.stringify((currentNumber + 1n).toString());
  if (rows.length) {
    await sequelize.query(
      `UPDATE restaurant_settings
          SET value = CAST(:value AS jsonb),
              version = version + 1,
              updated_by = :userId,
              updated_at = now()
        WHERE id IN (:ids)`,
      {
        replacements: { value: nextNumber, userId, ids: rows.map((row) => row.id) },
        transaction,
      },
    );
  } else {
    await sequelize.query(
      `INSERT INTO restaurant_settings(branch_id, key, value, updated_by)
       VALUES (NULL, 'nextInvoiceNumber', CAST(:value AS jsonb), :userId)`,
      { replacements: { value: nextNumber, userId }, transaction },
    );
  }

  return reference;
}
