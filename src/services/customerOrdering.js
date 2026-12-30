import { QueryTypes } from "sequelize";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { sequelize } from "../config/database.js";
import { customerOrderingSettingsSchema } from "../validators/customerOrdering.js";
import { findEligibleBranches } from "./locationService.js";

export const DEFAULT_CUSTOMER_ORDERING_SETTINGS = {
  enabled: false,
  pickupEnabled: false,
  deliveryEnabled: false,
  taxRate: 0,
  discountPercent: 0,
  minimumOrder: 0,
  deliveryCharge: 0,
  deliveryRadiusKm: 0,
  paymentMethods: {
    payAtRestaurant: false,
    cashOnDelivery: false,
    upi: false,
  },
  upi: { id: "", qrImageUrl: "", instructions: "" },
  branches: [],
};

export async function getCustomerOrderingSettings(transaction) {
  const rows = await sequelize.query(
    `SELECT value
       FROM restaurant_settings
      WHERE branch_id IS NULL AND key = 'customerOrdering'
      ORDER BY updated_at DESC, id DESC
      LIMIT 1`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (!rows.length) return DEFAULT_CUSTOMER_ORDERING_SETTINGS;
  const parsed = customerOrderingSettingsSchema.safeParse(rows[0].value);
  if (!parsed.success) {
    throw Object.assign(new Error("Customer ordering settings are invalid. Correct them in Admin Settings."), {
      status: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });
  }
  return parsed.data;
}

export async function lockCustomerOrderBranch(branchId, transaction) {
  const rows = await sequelize.query(`
    SELECT id, (now() AT TIME ZONE timezone)::date AS business_date
      FROM branches
     WHERE id = :branchId
     FOR UPDATE
  `, {
    type: QueryTypes.SELECT,
    transaction,
    replacements: { branchId },
  });
  return rows[0] || null;
}

export function publicCustomerConfig(settings) {
  const methods = settings.paymentMethods;
  const upiEnabled = settings.enabled && methods.upi &&
    (Boolean(settings.upi.id) || Boolean(settings.upi.qrImageUrl));
  return {
    brandName: "Surya Food Hub",
    orderingEnabled: settings.enabled,
    pickupEnabled: settings.enabled && settings.pickupEnabled,
    deliveryEnabled: settings.enabled && settings.deliveryEnabled && settings.deliveryRadiusKm > 0,
    paymentMethods: {
      payAtRestaurant: settings.enabled && settings.pickupEnabled && methods.payAtRestaurant,
      cashOnDelivery: settings.enabled && settings.deliveryEnabled && methods.cashOnDelivery,
      upi: upiEnabled,
    },
    upi: upiEnabled ? settings.upi : null,
    fees: {
      taxRate: settings.taxRate,
      discountPercent: settings.discountPercent,
      deliveryCharge: settings.deliveryCharge,
      minimumOrder: settings.minimumOrder,
    },
  };
}

export function distanceInKm(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(second.latitude - first.latitude);
  const longitudeDelta = radians(second.longitude - first.longitude);
  const value = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(first.latitude)) * Math.cos(radians(second.latitude)) *
    Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

export async function isMenuItemAvailableAtBranch(menuItemId, branchId, quantity, transaction) {
  const rows = await sequelize.query(`
    SELECT
      EXISTS (
        SELECT 1 FROM menu_items item
         WHERE item.id = :menuItemId
           AND item.is_active = true
           AND (item.branch_id IS NULL OR item.branch_id = :branchId)
      ) AND (
      NOT EXISTS (
        SELECT 1 FROM recipes any_recipe
         WHERE any_recipe.menu_item_id = :menuItemId
           AND any_recipe.is_archived = false
      ) OR EXISTS (
        SELECT 1
          FROM recipes recipe
          JOIN recipe_versions version
            ON version.recipe_id = recipe.id
           AND version.version = recipe.current_version
         WHERE recipe.menu_item_id = :menuItemId
           AND recipe.is_archived = false
           AND (recipe.branch_id IS NULL OR recipe.branch_id = :branchId)
           AND NOT EXISTS (
             SELECT 1
               FROM recipe_ingredients ingredient
               LEFT JOIN stock_item_branches stock
                 ON stock.stock_item_id = ingredient.stock_item_id
                AND stock.branch_id = :branchId
                AND stock.is_active = true
               LEFT JOIN stock_items stock_item
                 ON stock_item.id = ingredient.stock_item_id
              WHERE ingredient.recipe_version_id = version.id
                AND (
                  stock_item.id IS NULL
                  OR stock_item.is_active = false
                  OR stock.stock_item_id IS NULL
                  OR stock.available_balance <
                    ingredient.quantity_base * :quantity / NULLIF(version.expected_yield, 0)
                )
           )
      )) AS available
  `, {
    type: QueryTypes.SELECT,
    transaction,
    replacements: { menuItemId, branchId, quantity },
  });
  return rows[0]?.available === true;
}

export async function areMenuItemsAvailableAtBranch(items, branchId, transaction) {
  if (!items.length) return true;
  const rows = await sequelize.query(`
    WITH requested AS (
      SELECT * FROM UNNEST(
        ARRAY[:menuItemIds]::BIGINT[],
        ARRAY[:quantities]::INTEGER[]
      ) AS selected(menu_item_id, quantity)
    )
    SELECT COALESCE(BOOL_AND(
      EXISTS (
        SELECT 1
          FROM menu_items item
         WHERE item.id = requested.menu_item_id
           AND item.is_active = true
           AND (item.branch_id IS NULL OR item.branch_id = :branchId)
      ) AND (
        NOT EXISTS (
          SELECT 1 FROM recipes any_recipe
           WHERE any_recipe.menu_item_id = requested.menu_item_id
             AND any_recipe.is_archived = false
        ) OR EXISTS (
          SELECT 1
            FROM recipes recipe
            JOIN recipe_versions version
              ON version.recipe_id = recipe.id
             AND version.version = recipe.current_version
           WHERE recipe.menu_item_id = requested.menu_item_id
             AND recipe.is_archived = false
             AND (recipe.branch_id IS NULL OR recipe.branch_id = :branchId)
             AND NOT EXISTS (
               SELECT 1
                 FROM recipe_ingredients ingredient
                 LEFT JOIN stock_item_branches stock
                   ON stock.stock_item_id = ingredient.stock_item_id
                  AND stock.branch_id = :branchId
                  AND stock.is_active = true
                 LEFT JOIN stock_items stock_item
                   ON stock_item.id = ingredient.stock_item_id
                WHERE ingredient.recipe_version_id = version.id
                  AND (
                    stock_item.id IS NULL
                    OR stock_item.is_active = false
                    OR stock.stock_item_id IS NULL
                    OR stock.available_balance <
                      ingredient.quantity_base * requested.quantity / NULLIF(version.expected_yield, 0)
                  )
             )
        )
      )
    ), false) AS available
      FROM requested
  `, {
    type: QueryTypes.SELECT,
    transaction,
    replacements: {
      menuItemIds: items.map((item) => item.menuItemId),
      quantities: items.map((item) => item.quantity),
      branchId,
    },
  });
  return rows[0]?.available === true;
}

export async function getAvailableMenuItemIds(menuItemIds, branchIds) {
  if (!menuItemIds.length || !branchIds.length) return new Set();
  const rows = await sequelize.query(`
    WITH candidates AS (
      SELECT menu_item.id AS menu_item_id,
             branch_rows.candidate_branch AS branch_id,
             (
             menu_item.is_active
             AND (
             NOT EXISTS (
               SELECT 1 FROM recipes any_recipe
                WHERE any_recipe.menu_item_id = menu_item.id
                  AND any_recipe.is_archived = false
             ) OR EXISTS (
               SELECT 1
                 FROM recipes recipe
                 JOIN recipe_versions version
                   ON version.recipe_id = recipe.id
                  AND version.version = recipe.current_version
                WHERE recipe.menu_item_id = menu_item.id
                  AND recipe.is_archived = false
                  AND (recipe.branch_id IS NULL OR recipe.branch_id = branch_rows.candidate_branch)
                  AND NOT EXISTS (
                    SELECT 1
                      FROM recipe_ingredients ingredient
                      LEFT JOIN stock_item_branches stock
                        ON stock.stock_item_id = ingredient.stock_item_id
                       AND stock.branch_id = branch_rows.candidate_branch
                       AND stock.is_active = true
                      LEFT JOIN stock_items stock_item
                        ON stock_item.id = ingredient.stock_item_id
                     WHERE ingredient.recipe_version_id = version.id
                       AND (
                         stock_item.id IS NULL
                         OR stock_item.is_active = false
                         OR stock.stock_item_id IS NULL
                         OR stock.available_balance <
                           ingredient.quantity_base / NULLIF(version.expected_yield, 0)
                       )
                  )
             ))) AS available
        FROM menu_items menu_item
        CROSS JOIN UNNEST(ARRAY[:branchIds]::BIGINT[]) AS branch_rows(candidate_branch)
       WHERE menu_item.id IN (:menuItemIds)
         AND (menu_item.branch_id IS NULL OR menu_item.branch_id = branch_rows.candidate_branch)
    )
    SELECT menu_item_id
      FROM candidates
     GROUP BY menu_item_id
    HAVING BOOL_OR(available)
  `, {
    type: QueryTypes.SELECT,
    replacements: { menuItemIds, branchIds },
  });
  return new Set(rows.map((row) => String(row.menu_item_id)));
}

export async function chooseFulfillmentBranch({ settings, fulfillmentType, address, items, transaction }) {
  const branchConfigurations = settings.branches
    .filter((branch) => fulfillmentType === "pickup" ? branch.pickupEnabled : branch.deliveryEnabled)
    .sort((first, second) => first.priority - second.priority || Number(first.branchId) - Number(second.branchId));
  if (!branchConfigurations.length) {
    throw Object.assign(new Error("This order type is not configured yet."), {
      status: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });
  }

  const activeBranches = await sequelize.query(
    "SELECT id FROM branches WHERE status = 'active' AND id IN (:ids)",
    { type: QueryTypes.SELECT, transaction, replacements: { ids: branchConfigurations.map((branch) => branch.branchId) } },
  );
  const activeIds = new Set(activeBranches.map((branch) => String(branch.id)));
  const candidates = branchConfigurations.filter((branch) => activeIds.has(String(branch.branchId)));
  if (fulfillmentType === "delivery") {
    const eligibleBranches = await findEligibleBranches(
      Number(address.latitude),
      Number(address.longitude),
    );
    const eligibleIds = new Map(eligibleBranches.map((item) => [
      String(item.branch.id),
      item.distanceKm,
    ]));
    for (const candidate of candidates) {
      if (!eligibleIds.has(String(candidate.branchId))) continue;
      candidate.distance = eligibleIds.get(String(candidate.branchId));
    }
    // Unit-test and legacy deployments may not have migrated branch delivery
    // columns yet. Preserve the existing global-radius calculation as fallback.
    for (const candidate of candidates) {
      if (candidate.distance != null) continue;
      if (candidate.latitude == null || candidate.longitude == null) continue;
      candidate.distance = distanceInKm(
        { latitude: Number(candidate.latitude), longitude: Number(candidate.longitude) },
        { latitude: Number(address.latitude), longitude: Number(address.longitude) },
      );
    }
    candidates.sort((first, second) =>
      (first.distance ?? Number.POSITIVE_INFINITY) - (second.distance ?? Number.POSITIVE_INFINITY) ||
      first.priority - second.priority);
    if (!candidates.length) {
      throw Object.assign(new Error("No active delivery location is available right now."), {
        status: HTTP_STATUS.CONFLICT,
      });
    }
    const candidatesInRange = candidates.filter((candidate) =>
      candidate.distance != null &&
      (eligibleIds.has(String(candidate.branchId)) ||
        candidate.distance <= settings.deliveryRadiusKm));
    if (!candidatesInRange.length) {
      const hasLocationCoordinates = candidates.some((candidate) => candidate.distance != null);
      throw Object.assign(
        new Error(
          hasLocationCoordinates
            ? "The selected address is outside the delivery area. Please choose another address or contact the restaurant."
            : "Delivery coverage is not configured for this address. Please contact the restaurant.",
        ),
        { status: HTTP_STATUS.CONFLICT },
      );
    }
  }

  for (const candidate of candidates) {
    if (fulfillmentType === "delivery" && candidate.distance == null) continue;
    const lockedBranches = await sequelize.query(
      "SELECT id FROM branches WHERE id = :branchId AND status = 'active' FOR UPDATE",
      { type: QueryTypes.SELECT, transaction, replacements: { branchId: candidate.branchId } },
    );
    if (!lockedBranches.length) continue;
    if (candidate.maxOpenOrders > 0) {
      const openOrderRows = await sequelize.query(`
        SELECT COUNT(*)::int AS count FROM orders
         WHERE branch_id = :branchId
           AND status NOT IN ('COMPLETED','CANCELLED','completed','cancelled')
      `, { type: QueryTypes.SELECT, transaction, replacements: { branchId: candidate.branchId } });
      if (openOrderRows[0].count >= candidate.maxOpenOrders) continue;
    }
    let canFulfill = true;
    for (const item of items) {
      if (!(await isMenuItemAvailableAtBranch(item.menuItemId, candidate.branchId, item.quantity, transaction))) {
        canFulfill = false;
        break;
      }
    }
    if (canFulfill) return { branchId: candidate.branchId, distanceKm: candidate.distance ?? null };
  }
  throw Object.assign(new Error(
    fulfillmentType === "delivery"
      ? "No delivery location can fulfil all selected items right now. Please try again later or contact the restaurant."
      : "No location can fulfil the complete order right now.",
  ), {
    status: HTTP_STATUS.CONFLICT,
  });
}
