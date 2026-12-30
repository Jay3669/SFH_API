import { Router } from "express";
import { QueryTypes } from "sequelize";
import crypto from "node:crypto";
import { sequelize } from "../config/database.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { validate } from "../middlewares/validate.js";
import { branchIdSchema, branchUpdateSchema } from "../validators/branches.js";
import { recipeCreateBodySchema } from "../validators/recipes.js";
import {
  evaluateStockAlert,
  evaluatePlateAvailability,
  publishBusinessEvent,
  publishRecordAction,
} from "../services/notificationService.js";
import { getNextBranchCode } from "../utils/branchCode.js";
import {
  convertQuantityToStockUnit,
  UnitConversionError,
} from "../utils/unitConversion.js";
import { createInvoiceReference } from "../services/invoiceNumberService.js";
import {
  getAuthorizedBranchIds,
  isStockItemAssignedToBranch,
  requireAuthorizedBranch,
  requireStockItemBranch,
  getStockItemBranchState,
  updateStockItemBranchState,
} from "../services/stockItemBranches.js";

const router = Router();
router.use(authenticate);

async function getNextBranchCodeFromDatabase(transaction) {
  const rows = await sequelize.query("SELECT code FROM branches", {
    type: QueryTypes.SELECT,
    transaction,
  });
  return getNextBranchCode(rows.map((row) => row.code));
}

async function findActiveUnit(unitCode, transaction) {
  const rows = await sequelize.query(
    `SELECT id, code, label, dimension, base_unit_id, factor_to_base
       FROM units
      WHERE is_active = true
        AND (lower(code) = lower(:unitCode) OR lower(label) = lower(:unitCode))
      ORDER BY (lower(code) = lower(:unitCode)) DESC
      LIMIT 1`,
    {
      replacements: { unitCode: unitCode.trim() },
      transaction,
      type: QueryTypes.SELECT,
    },
  );
  return rows[0] ?? null;
}

function isDateKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function positiveId(value) {
  return /^[1-9]\d*$/.test(String(value ?? ""));
}

function safeJsonObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  return {};
}

function allocateAmount(total, items, getWeight) {
  const totalCents = Math.round(Number(total) * 100);
  const weights = items.map(getWeight);
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  if (totalCents === 0 || weightTotal === 0) return items.map(() => 0);

  const allocations = weights.map((weight) => {
    const exactCents = totalCents * weight / weightTotal;
    return { cents: Math.floor(exactCents), remainder: exactCents % 1 };
  });
  let remainingCents = totalCents - allocations.reduce((sum, item) => sum + item.cents, 0);
  const remainderOrder = allocations
    .map((item, index) => ({ index, remainder: item.remainder }))
    .sort((left, right) => right.remainder - left.remainder);
  for (let index = 0; index < remainingCents; index += 1) {
    allocations[remainderOrder[index].index].cents += 1;
  }
  return allocations.map((item) => item.cents / 100);
}

function mapProductionSale(order, items) {
  const payment = safeJsonObject(order.payment_details);
  return {
    id: String(order.id),
    reference: order.order_number,
    productionDate: order.business_date,
    subtotal: Number(order.subtotal),
    discountAmount: Number(order.discount_amount),
    taxRate: Number(payment.taxRate ?? 0),
    taxAmount: Number(order.tax_amount),
    packingCharge: Number(payment.packingCharge ?? 0),
    totalAmount: Number(order.total_amount),
    paymentMethod: payment.method ?? "cash",
    paymentBreakdown: payment.breakdown ?? {},
    cashReceived: Number(payment.cashReceived ?? order.amount_paid),
    changeGiven: Number(payment.changeGiven ?? 0),
    additionalCharges: payment.additionalCharges ?? [],
    paymentStatus: order.status === "cancelled" ? "cancelled" : "completed",
    items,
  };
}

router.get("/branches/next-code", requireRoles("Admin"), async (req, res, next) => {
  try {
    const code = await getNextBranchCodeFromDatabase();
    return success(res, HTTP_STATUS.OK, "Next branch code generated.", { code });
  } catch (error) {
    return next(error);
  }
});

router.get("/branches", async (req,res,next) => {
  try {
    const branchIds = await getAuthorizedBranchIds(req.user);
    if (!branchIds.length) return success(res,HTTP_STATUS.OK,"Branches retrieved.",[]);
    const [rows] = await sequelize.query(
      "SELECT * FROM branches WHERE status='active' AND id IN (:branchIds) ORDER BY name",
      { replacements: { branchIds } },
    );
    return success(res,HTTP_STATUS.OK,"Branches retrieved.",rows);
  } catch(error){ return next(error); }
});
router.post("/branches", requireRoles("Admin"), async (req,res,next) => {
  const transaction = await sequelize.transaction();
  let branch;
  try {
    await sequelize.query("LOCK TABLE branches IN EXCLUSIVE MODE", { transaction });
    const code = await getNextBranchCodeFromDatabase(transaction);
    const [rows] = await sequelize.query(
      `INSERT INTO branches(code,name,address,phone,email,timezone,status,settings,
                            latitude,longitude,delivery_enabled,delivery_radius_km,
                            delivery_polygon,operating_hours,temporarily_unavailable,
                            temporary_unavailable_reason,delivery_charge,
                            free_delivery_minimum,estimated_delivery_min,estimated_delivery_max)
       VALUES(:code,:name,:address,:phone,:email,:timezone,:status,:settings,
              :latitude,:longitude,:deliveryEnabled,:deliveryRadiusKm,
              :deliveryPolygon,:operatingHours,:temporarilyUnavailable,
              :temporaryUnavailableReason,:deliveryCharge,:freeDeliveryMinimum,
              :estimatedDeliveryMin,:estimatedDeliveryMax) RETURNING *`,
      {
        replacements: {
          code,
          name: req.body.name,
          address: typeof req.body.address === "string" && req.body.address.trim() ? req.body.address.trim() : null,
          phone: typeof req.body.phone === "string" && req.body.phone.trim() ? req.body.phone.trim() : null,
          email: typeof req.body.email === "string" && req.body.email.trim() ? req.body.email.trim() : null,
          timezone: req.body.timezone || "Asia/Kolkata",
          status: req.body.status || "active",
          settings: JSON.stringify(req.body.settings || {}),
          latitude: req.body.latitude ?? null,
          longitude: req.body.longitude ?? null,
          deliveryEnabled: req.body.deliveryEnabled ?? false,
          deliveryRadiusKm: req.body.deliveryRadiusKm ?? 0,
          deliveryPolygon: req.body.deliveryPolygon ? JSON.stringify(req.body.deliveryPolygon) : null,
          operatingHours: JSON.stringify(req.body.operatingHours || {}),
          temporarilyUnavailable: req.body.temporarilyUnavailable ?? false,
          temporaryUnavailableReason: req.body.temporaryUnavailableReason ?? null,
          deliveryCharge: req.body.deliveryCharge ?? 0,
          freeDeliveryMinimum: req.body.freeDeliveryMinimum ?? 0,
          estimatedDeliveryMin: req.body.estimatedDeliveryMin ?? 30,
          estimatedDeliveryMax: req.body.estimatedDeliveryMax ?? 45,
        },
        transaction,
      },
    );
    branch = rows[0];
    await transaction.commit();
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }

  try {
    await publishRecordAction({
      req,
      module: "administration",
      moduleLabel: "Branch",
      entityLabel: "branch",
      action: "created",
      record: branch,
      actionUrl: "/admin/branches",
    });
    return success(res, HTTP_STATUS.CREATED, "Branch created.", branch);
  } catch (error) {
    return next(error);
  }
});
router.put(
  "/branches/:id",
  requireRoles("Admin"),
  validate(branchIdSchema, "params"),
  validate(branchUpdateSchema),
  async (req, res, next) => {
    try {
      const [rows] = await sequelize.query(
        `UPDATE branches
            SET name = :name,
                address = :address,
                phone = :phone,
                email = :email,
                latitude = COALESCE(:latitude, latitude),
                longitude = COALESCE(:longitude, longitude),
                delivery_enabled = COALESCE(:deliveryEnabled, delivery_enabled),
                delivery_radius_km = COALESCE(:deliveryRadiusKm, delivery_radius_km),
                delivery_polygon = COALESCE(:deliveryPolygon, delivery_polygon),
                operating_hours = COALESCE(:operatingHours, operating_hours),
                temporarily_unavailable = COALESCE(:temporarilyUnavailable, temporarily_unavailable),
                temporary_unavailable_reason = COALESCE(:temporaryUnavailableReason, temporary_unavailable_reason),
                delivery_charge = COALESCE(:deliveryCharge, delivery_charge),
                free_delivery_minimum = COALESCE(:freeDeliveryMinimum, free_delivery_minimum),
                estimated_delivery_min = COALESCE(:estimatedDeliveryMin, estimated_delivery_min),
                estimated_delivery_max = COALESCE(:estimatedDeliveryMax, estimated_delivery_max),
                updated_at = now()
          WHERE id = :id
            AND status = 'active'
          RETURNING *`,
        {
          replacements: {
            id: req.params.id,
            name: req.body.name,
            address: req.body.address,
            phone: req.body.phone,
            email: req.body.email,
            latitude: req.body.latitude ?? null,
            longitude: req.body.longitude ?? null,
            deliveryEnabled: req.body.deliveryEnabled ?? null,
            deliveryRadiusKm: req.body.deliveryRadiusKm ?? null,
            deliveryPolygon: req.body.deliveryPolygon ? JSON.stringify(req.body.deliveryPolygon) : null,
            operatingHours: req.body.operatingHours ? JSON.stringify(req.body.operatingHours) : null,
            temporarilyUnavailable: req.body.temporarilyUnavailable ?? null,
            temporaryUnavailableReason: req.body.temporaryUnavailableReason ?? null,
            deliveryCharge: req.body.deliveryCharge ?? null,
            freeDeliveryMinimum: req.body.freeDeliveryMinimum ?? null,
            estimatedDeliveryMin: req.body.estimatedDeliveryMin ?? null,
            estimatedDeliveryMax: req.body.estimatedDeliveryMax ?? null,
          },
        },
      );
      const branch = rows[0];
      if (!branch) return failure(res, HTTP_STATUS.NOT_FOUND, "Branch not found.");

      await publishRecordAction({
        req,
        module: "administration",
        moduleLabel: "Branch",
        entityLabel: "branch",
        action: "updated",
        record: branch,
        actionUrl: "/admin/branches",
      });
      return success(res, HTTP_STATUS.OK, "Branch updated.", branch);
    } catch (error) {
      return next(error);
    }
  },
);

router.get("/recipes", async (req,res,next) => {
  try {
    const status = req.query.status ?? "active";
    if (!["active", "archived", "all"].includes(status)) {
      throw Object.assign(new Error("status must be active, archived, or all."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const branchIds = await getAuthorizedBranchIds(req.user);
    if (!branchIds.length) return success(res,HTTP_STATUS.OK,"Recipes retrieved.",[]);
    const branchId = req.query.branch_id === undefined
      ? branchIds[0]
      : await requireAuthorizedBranch(req.user, req.query.branch_id);
    const archiveCondition = status === "all" ? "" : "AND r.is_archived = :isArchived";
    const replacements = status === "all"
      ? { branchId }
      : { isArchived: status === "archived", branchId };
    const rows = await sequelize.query(
      `SELECT
         r.id AS recipe_id,
         r.name AS recipe_name,
         r.current_version,
         r.is_archived,
         mi.id AS menu_item_id,
         mi.branch_id AS menu_item_branch_id,
         mi.category_id AS menu_item_category_id,
         mi.parent_id AS menu_item_parent_id,
         mi.name AS menu_item_name,
         mi.description AS menu_item_description,
         mi.sku AS menu_item_sku,
         mi.price AS menu_item_price,
         mi.is_active AS menu_item_is_active,
         mi.metadata AS menu_item_metadata,
         mc.name AS menu_item_category,
         rv.id AS version_id,
         rv.version AS version_number,
         rv.base_quantity,
         base_unit.code AS base_unit_code,
         rv.expected_yield,
         serving_unit.code AS serving_unit_code,
         rv.wastage_percent AS version_wastage_percent,
         rv.instructions AS version_instructions,
         rv.cooking_time_minutes,
         ri.id AS ingredient_id,
         ri.stock_item_id,
         ri.quantity_base AS ingredient_quantity,
         ingredient_unit.code AS ingredient_unit_code,
         ri.wastage_percent AS ingredient_wastage_percent,
         ri.preparation_notes AS ingredient_preparation_notes,
         si.name AS stock_item_name,
         si.sku AS stock_item_sku,
         si.image_url AS stock_item_image_url,
         si.category_id AS stock_item_category_id,
         sc.name AS stock_item_category,
         stock_unit.code AS stock_item_unit_code,
         stock_branch_state.available_balance AS stock_item_available_balance,
         si.reorder_level AS stock_item_reorder_level,
         stock_branch_state.average_unit_cost AS stock_item_average_unit_cost,
         si.is_active AS stock_item_is_active,
         si.created_at AS stock_item_created_at,
         si.updated_at AS stock_item_updated_at
       FROM recipes r
       JOIN menu_items mi ON mi.id = r.menu_item_id
       LEFT JOIN categories mc ON mc.id = mi.category_id
       LEFT JOIN recipe_versions rv ON rv.recipe_id = r.id
       LEFT JOIN units base_unit ON base_unit.id = rv.base_unit_id
       LEFT JOIN units serving_unit ON serving_unit.id = rv.serving_unit_id
       LEFT JOIN recipe_ingredients ri ON ri.recipe_version_id = rv.id
       LEFT JOIN units ingredient_unit ON ingredient_unit.id = ri.unit_id
       LEFT JOIN stock_items si ON si.id = ri.stock_item_id
       LEFT JOIN stock_item_branches stock_branch_state
         ON stock_branch_state.stock_item_id = si.id
        AND stock_branch_state.branch_id = :branchId
        AND stock_branch_state.is_active = true
       LEFT JOIN categories sc ON sc.id = si.category_id
       LEFT JOIN units stock_unit ON stock_unit.id = si.base_unit_id
       WHERE (r.branch_id = :branchId OR
         (r.branch_id IS NULL AND (mi.branch_id = :branchId OR mi.branch_id IS NULL)))
       AND (
         si.id IS NULL OR stock_branch_state.stock_item_id IS NOT NULL
       )
       AND NOT EXISTS (
         SELECT 1
           FROM recipe_versions checked_rv
           JOIN recipe_ingredients checked_ri ON checked_ri.recipe_version_id = checked_rv.id
          WHERE checked_rv.recipe_id = r.id
            AND NOT EXISTS (
              SELECT 1 FROM stock_item_branches checked_sib
              WHERE checked_sib.stock_item_id = checked_ri.stock_item_id
                AND checked_sib.is_active = true
                AND checked_sib.branch_id = :branchId
            )
       )
       ${archiveCondition}
       ORDER BY r.name, rv.version DESC, ri.id`,
      { replacements, type: QueryTypes.SELECT },
    );
    const recipes = new Map();
    for (const row of rows) {
      let recipe = recipes.get(String(row.recipe_id));
      if (!recipe) {
        recipe = {
          id: String(row.recipe_id),
          name: row.recipe_name,
          current_version: row.current_version,
          is_archived: row.is_archived,
          branch_id: String(branchId),
          menu_item: {
            id: String(row.menu_item_id),
            branch_id: row.menu_item_branch_id == null ? null : String(row.menu_item_branch_id),
            category_id: row.menu_item_category_id == null ? null : String(row.menu_item_category_id),
            parent_id: row.menu_item_parent_id == null ? null : String(row.menu_item_parent_id),
            name: row.menu_item_name,
            description: row.menu_item_description,
            sku: row.menu_item_sku,
            price: row.menu_item_price,
            is_active: row.menu_item_is_active,
            metadata: row.menu_item_metadata,
            category: row.menu_item_category,
          },
          versions: [],
        };
        recipes.set(String(row.recipe_id), recipe);
      }

      if (row.version_id == null) continue;
      let version = recipe.versions.find((candidate) => String(candidate.id) === String(row.version_id));
      if (!version) {
        version = {
          id: String(row.version_id),
          version: row.version_number,
          base_quantity: row.base_quantity,
          base_unit_code: row.base_unit_code,
          expected_yield: row.expected_yield,
          serving_unit_code: row.serving_unit_code,
          wastage_percent: row.version_wastage_percent,
          instructions: row.version_instructions,
          ingredients: [],
        };
        recipe.versions.push(version);
      }

      if (row.ingredient_id == null) continue;
      version.ingredients.push({
        id: String(row.ingredient_id),
        stock_item_id: String(row.stock_item_id),
        quantity_base: row.ingredient_quantity,
        unit_code: row.ingredient_unit_code,
        wastage_percent: row.ingredient_wastage_percent,
        preparation_notes: row.ingredient_preparation_notes,
        stock_item: {
          id: String(row.stock_item_id),
          branch_id: branchId,
          name: row.stock_item_name,
          sku: row.stock_item_sku,
          image_url: row.stock_item_image_url,
          category_id: row.stock_item_category_id == null ? null : String(row.stock_item_category_id),
          category: row.stock_item_category,
          base_unit_code: row.stock_item_unit_code,
          available_balance: row.stock_item_available_balance,
          reorder_level: row.stock_item_reorder_level,
          average_unit_cost: row.stock_item_average_unit_cost,
          is_active: row.stock_item_is_active,
          created_at: row.stock_item_created_at,
          updated_at: row.stock_item_updated_at,
        },
      });
    }
    return success(res,HTTP_STATUS.OK,"Recipes retrieved.",Array.from(recipes.values()));
  } catch(error){ return next(error); }
});
router.post("/recipes", requireRoles("Admin","Manager"), validate(recipeCreateBodySchema), async (req,res,next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const menuItems = await sequelize.query(
      `SELECT id, branch_id, parent_id, name, metadata
         FROM menu_items
        WHERE id = :menuItemId AND is_active = true`,
      {
        replacements: { menuItemId: body.menu_item_id },
        transaction,
        type: QueryTypes.SELECT,
      },
    );
    const menuItem = menuItems[0];
    if (!menuItem) {
      throw Object.assign(new Error("An active menu item is required for this recipe."), { status: HTTP_STATUS.NOT_FOUND });
    }
    if (menuItem.metadata?.recordType === "group" || menuItem.metadata?.fulfillmentType === "stock") {
      throw Object.assign(new Error("Recipes can only be created for prepared menu items, not groups or stock-backed items."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (body.branch_id != null && menuItem.branch_id != null && String(body.branch_id) !== String(menuItem.branch_id)) {
      throw Object.assign(new Error("The recipe branch must match the menu item's branch."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const branchId = body.branch_id ?? menuItem.branch_id ?? null;
    if (branchId != null) await requireAuthorizedBranch(req.user, branchId, transaction);

    const existingRecipes = await sequelize.query(
      "SELECT id FROM recipes WHERE menu_item_id = :menuItemId LIMIT 1",
      {
        replacements: { menuItemId: body.menu_item_id },
        transaction,
        type: QueryTypes.SELECT,
      },
    );
    if (existingRecipes.length) {
      throw Object.assign(new Error("A recipe already exists for this menu item."), { status: HTTP_STATUS.CONFLICT });
    }

    const baseUnit = await findActiveUnit(body.base_unit, transaction);
    if (!baseUnit) {
      throw Object.assign(new Error(`The recipe batch unit "${body.base_unit}" is not available in the backend.`), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const ingredients = [];
    const ingredientIds = new Set();
    for (const ingredient of body.ingredients) {
      const stockItemId = String(ingredient.stock_item_id);
      if (ingredientIds.has(stockItemId)) {
        throw Object.assign(new Error("A stock item can only be listed once in a recipe version."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      ingredientIds.add(stockItemId);

      const stockItems = await sequelize.query(
        `SELECT si.id, si.branch_id, si.base_unit_id, si.is_active,
                unit.code AS base_unit_code, unit.dimension AS base_unit_dimension,
                unit.base_unit_id AS conversion_base_unit_id,
                unit.factor_to_base AS base_unit_factor_to_base
           FROM stock_items si
           LEFT JOIN units unit ON unit.id = si.base_unit_id
          WHERE si.id = :stockItemId`,
        {
          replacements: { stockItemId },
          transaction,
          type: QueryTypes.SELECT,
        },
      );
      const stockItem = stockItems[0];
      if (!stockItem || !stockItem.is_active || stockItem.base_unit_id == null) {
        throw Object.assign(new Error("Each recipe ingredient must reference an active stock item with a base unit."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (branchId != null) {
        await requireStockItemBranch(stockItem.id, branchId, transaction);
      } else {
        const authorizedBranchIds = await getAuthorizedBranchIds(req.user, transaction);
        const matchingBranches = await Promise.all(authorizedBranchIds.map((id) =>
          isStockItemAssignedToBranch(stockItem.id, id, transaction)));
        if (!matchingBranches.some(Boolean)) {
          throw Object.assign(new Error("Recipe ingredients must be assigned to an active branch authorized for your account."), { status: HTTP_STATUS.FORBIDDEN });
        }
      }

      const ingredientUnit = await findActiveUnit(ingredient.unit, transaction);
      if (!ingredientUnit) {
        throw Object.assign(new Error(`The ingredient unit "${ingredient.unit}" is not available in the backend.`), { status: HTTP_STATUS.BAD_REQUEST });
      }
      let quantityInStockUnit;
      try {
        quantityInStockUnit = convertQuantityToStockUnit(
          ingredient.quantity,
          ingredientUnit,
          {
            id: stockItem.base_unit_id,
            code: stockItem.base_unit_code,
            dimension: stockItem.base_unit_dimension,
            base_unit_id: stockItem.conversion_base_unit_id,
            factor_to_base: stockItem.base_unit_factor_to_base,
          },
        );
      } catch (error) {
        if (!(error instanceof UnitConversionError)) throw error;
        throw Object.assign(new Error(error.message), { status: HTTP_STATUS.BAD_REQUEST });
      }
      ingredients.push({ ...ingredient, quantity: quantityInStockUnit, stockItem });
    }

    const [recipeRows] = await sequelize.query(
      `INSERT INTO recipes(branch_id,menu_item_id,name,current_version,is_archived,created_by,updated_by)
       VALUES(:branch,:menu,:name,1,false,:user,:user) RETURNING *`,
      {
        replacements: {
          branch: branchId,
          menu: body.menu_item_id,
          name: body.name,
          user: req.user.id,
        },
        transaction,
      },
    );
    const recipe = recipeRows[0];
    const [versionRows] = await sequelize.query(
      `INSERT INTO recipe_versions(
         recipe_id,version,base_quantity,base_unit_id,expected_yield,serving_unit_id,
         wastage_percent,instructions,cooking_time_minutes,created_by
       )
       VALUES(:recipe,1,:baseQuantity,:baseUnit,:expectedYield,NULL,:wastage,:instructions,:cookingTime,:user)
       RETURNING id`,
      {
        replacements: {
          recipe: recipe.id,
          baseQuantity: body.base_quantity,
          baseUnit: baseUnit.id,
          expectedYield: body.expected_yield,
          wastage: body.wastage_percent,
          instructions: body.instructions ?? null,
          cookingTime: body.cooking_time_minutes ?? null,
          user: req.user.id,
        },
        transaction,
      },
    );
    const versionId = versionRows[0].id;
    for (const ingredient of ingredients) {
      await sequelize.query(
        `INSERT INTO recipe_ingredients(
           recipe_version_id,stock_item_id,unit_id,quantity_base,wastage_percent,preparation_notes
         )
         VALUES(:version,:stockItem,:unit,:quantity,:wastage,:notes)`,
        {
          replacements: {
            version: versionId,
            stockItem: ingredient.stockItem.id,
            unit: ingredient.stockItem.base_unit_id,
            quantity: ingredient.quantity,
            wastage: ingredient.wastage_percent,
            notes: ingredient.preparation_notes,
          },
          transaction,
        },
      );
    }
    await transaction.commit();
    await publishRecordAction({
      req,
      module: "production",
      moduleLabel: "Recipe",
      entityLabel: "recipe",
      action: "created",
      record: recipe,
      actionUrl: "/admin/recipes",
    });
    return success(res,HTTP_STATUS.CREATED,"Recipe created.",{
      id: String(recipe.id),
      name: recipe.name,
      current_version: recipe.current_version,
    });
  } catch(error){
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.get("/production-days", async (req,res,next) => {
  try {
    const branchId = req.query.branch_id;
    if (!positiveId(branchId)) throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const [rows] = await sequelize.query("SELECT * FROM production_days WHERE branch_id = :branch ORDER BY business_date DESC", {
      replacements: { branch: branchId },
    });
    return success(res,HTTP_STATUS.OK,"Production days retrieved.",rows);
  } catch(error){ return next(error); }
});
router.get("/production-days/availability", async (req,res,next) => {
  try {
    const { branch_id: branchId, business_date: businessDate } = req.query;
    if (!positiveId(branchId) || !isDateKey(businessDate)) {
      throw Object.assign(new Error("A valid branch_id and business_date are required."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const days = await sequelize.query(
      "SELECT * FROM production_days WHERE branch_id = :branch AND business_date = :date",
      { replacements: { branch: branchId, date: businessDate }, type: QueryTypes.SELECT },
    );
    const day = days[0] ?? null;
    const totals = safeJsonObject(day?.totals);
    const activeMenuItemIds = Array.isArray(totals.daily_menu_item_ids)
      ? totals.daily_menu_item_ids.map(String)
      : [];
    if (activeMenuItemIds.length === 0) {
      return success(res, HTTP_STATUS.OK, "Daily menu retrieved.", {
        productionDate: businessDate,
        isClosed: day?.status === "closed",
        activeMenuItemIds: [],
        summary: { producedPlates: 0, soldPlates: 0, unsoldPlates: 0, availablePlates: 0, productionCost: 0, wastageCost: 0, expectedSales: 0, actualSales: 0 },
        items: [],
      });
    }

    const menuItems = await sequelize.query(
      `SELECT mi.id, mi.name, mi.price, mi.metadata, mi.is_active,
              mc.id AS category_id, mc.name AS category, mc.image_url
         FROM menu_items mi
         LEFT JOIN categories mc ON mc.id = mi.category_id
        WHERE mi.branch_id = :branch
          AND mi.id IN (:menuItemIds)
          AND mi.is_active = true
        ORDER BY mi.name`,
      { replacements: { branch: branchId, menuItemIds: activeMenuItemIds.map(Number) }, type: QueryTypes.SELECT },
    );
    const sales = await sequelize.query(
      `SELECT oi.menu_item_id, SUM(oi.quantity) AS sold_plates,
              SUM(oi.line_total) AS sales_revenue
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
        WHERE o.branch_id = :branch
          AND o.business_date = :date
          AND o.status = 'completed'
          AND oi.menu_item_id IN (:menuItemIds)
        GROUP BY oi.menu_item_id`,
      { replacements: { branch: branchId, date: businessDate, menuItemIds: activeMenuItemIds.map(Number) }, type: QueryTypes.SELECT },
    );
    const productions = await sequelize.query(
      `SELECT menu_item_id,
              SUM(COALESCE(actual_yield, expected_yield)) AS produced_plates,
              SUM(total_cost) AS production_cost
         FROM production_records
        WHERE production_day_id = :day
          AND status = 'confirmed'
        GROUP BY menu_item_id`,
      { replacements: { day: day?.id ?? 0 }, type: QueryTypes.SELECT },
    );
    const closingSnapshot = safeJsonObject(day?.closing_snapshot);
    const closingByMenu = new Map(
      (Array.isArray(closingSnapshot.items) ? closingSnapshot.items : [])
        .map((item) => [String(item.menuItemId), item]),
    );
    const saleByMenu = new Map(sales.map((row) => [String(row.menu_item_id), row]));
    const productionByMenu = new Map(productions.map((row) => [String(row.menu_item_id), row]));
    const items = menuItems.map((item) => {
      const id = String(item.id);
      const sale = saleByMenu.get(id);
      const production = productionByMenu.get(id);
      const closingItem = closingByMenu.get(id);
      const soldPlates = Number(sale?.sold_plates ?? 0);
      const producedPlates = Number(production?.produced_plates ?? 0);
      return {
        menuItemId: id,
        name: item.name,
        category: item.category ?? "",
        categoryId: item.category_id == null ? "" : String(item.category_id),
        imageUrl: item.image_url ?? null,
        price: item.price,
        isDailyActive: true,
        soldPlates,
        producedPlates,
        unsoldPlates: Math.max(0, producedPlates - soldPlates),
        availablePlates: day?.status === "closed" ? Math.max(0, producedPlates - soldPlates) : null,
        productionCost: Number(production?.production_cost ?? 0),
        wastageCost: Number(closingItem?.wastageCost ?? 0),
        expectedSales: Number(item.price) * producedPlates,
        salesRevenue: Number(sale?.sales_revenue ?? 0),
        fulfillmentType: item.metadata?.fulfillmentType ?? "prepared",
        stockUnit: null,
      };
    });
    const summary = items.reduce((result, item) => ({
      producedPlates: result.producedPlates + item.producedPlates,
      soldPlates: result.soldPlates + item.soldPlates,
      unsoldPlates: result.unsoldPlates + item.unsoldPlates,
      availablePlates: result.availablePlates + Number(item.availablePlates ?? 0),
      productionCost: result.productionCost + item.productionCost,
      wastageCost: result.wastageCost + item.wastageCost,
      expectedSales: result.expectedSales + item.expectedSales,
      actualSales: result.actualSales + item.salesRevenue,
    }), { producedPlates: 0, soldPlates: 0, unsoldPlates: 0, availablePlates: 0, productionCost: 0, wastageCost: 0, expectedSales: 0, actualSales: 0 });
    return success(res, HTTP_STATUS.OK, "Daily menu retrieved.", {
      productionDate: businessDate,
      isClosed: day?.status === "closed",
      activeMenuItemIds,
      summary,
      items,
    });
  } catch(error){ return next(error); }
});
router.post("/production-days", requireRoles("Admin","Manager"), async (req,res,next) => {
  try {
    const { branch_id: branchId, business_date: businessDate, active_menu_item_ids: activeMenuItemIds } = req.body;
    if (!positiveId(branchId) || !isDateKey(businessDate) || !Array.isArray(activeMenuItemIds)) {
      throw Object.assign(new Error("A valid branch_id, business_date and active_menu_item_ids list are required."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const menuIds = [...new Set(activeMenuItemIds.map(String))];
    if (menuIds.some((id) => !positiveId(id))) {
      throw Object.assign(new Error("Every active menu item ID must be a positive integer."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (menuIds.length) {
      const eligibleItems = await sequelize.query(
        `SELECT mi.id
           FROM menu_items mi
           JOIN recipes r ON r.menu_item_id = mi.id AND r.is_archived = false
          WHERE mi.branch_id = :branch
            AND mi.id IN (:menuItemIds)
            AND mi.is_active = true
            AND COALESCE(mi.metadata->>'fulfillmentType', 'prepared') = 'prepared'
            AND COALESCE(mi.metadata->>'recordType', '') <> 'group'`,
        { replacements: { branch: branchId, menuItemIds: menuIds.map(Number) }, type: QueryTypes.SELECT },
      );
      if (eligibleItems.length !== menuIds.length) {
        throw Object.assign(new Error("Select only active prepared menu items that have an active recipe."), { status: HTTP_STATUS.BAD_REQUEST });
      }
    }
    const [rows] = await sequelize.query(
      `INSERT INTO production_days(branch_id,business_date,status,totals,remarks)
       VALUES(:branch,:date,'open',jsonb_build_object('daily_menu_item_ids',CAST(:menuIds AS jsonb)),:remarks)
       ON CONFLICT(branch_id,business_date) DO UPDATE
         SET totals = jsonb_set(production_days.totals, '{daily_menu_item_ids}', CAST(:menuIds AS jsonb), true),
             remarks = EXCLUDED.remarks,
             updated_at = now()
       WHERE production_days.status <> 'closed'
       RETURNING *`,
      { replacements: { branch: branchId, date: businessDate, menuIds: JSON.stringify(menuIds), remarks: req.body.remarks || null } },
    );
    if (!rows[0]) {
      throw Object.assign(new Error("This production day is already closed and cannot be changed."), { status: HTTP_STATUS.CONFLICT });
    }
    await publishRecordAction({
      req,
      module: "production",
      moduleLabel: "Production day",
      entityLabel: "production day",
      action: "saved",
      record: rows[0],
      actionUrl: "/admin/daily-production",
      dedupeKey: `production-day:${rows[0].branch_id}:${rows[0].business_date}:${rows[0].updated_at}`,
    });
    return success(res,HTTP_STATUS.OK,"Production day saved.",rows[0]);
  } catch(error){ return next(error); }
});
router.get("/production-days/sales", async (req,res,next) => {
  try {
    const { branch_id: branchId, from, to, search = "", payment_status: paymentStatus = "all" } = req.query;
    const page = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 25);
    if (!positiveId(branchId) || !isDateKey(from) || !isDateKey(to) || from > to ||
        !Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !["all", "completed", "cancelled"].includes(paymentStatus) ||
        typeof search !== "string" || search.length > 80) {
      throw Object.assign(new Error("Provide a valid branch, date range, status, page, and page size for bill history."), { status: HTTP_STATUS.BAD_REQUEST });
    }

    const replacements = {
      branch: branchId,
      from,
      to,
      search: `%${search.trim()}%`,
      offset: (page - 1) * limit,
      limit,
      ...(paymentStatus === "all" ? {} : { status: paymentStatus }),
    };
    const statusFilter = paymentStatus === "all" ? "" : "AND o.status = :status";
    const searchFilter = search.trim()
      ? `AND (
           o.order_number ILIKE :search OR EXISTS (
             SELECT 1 FROM order_items matching_item
              WHERE matching_item.order_id = o.id
                AND matching_item.name_snapshot ILIKE :search
           )
         )`
      : "";
    const countRows = await sequelize.query(
      `SELECT COUNT(*)::int AS total
         FROM orders o
        WHERE o.branch_id = :branch
          AND o.business_date BETWEEN :from AND :to
          AND o.status IN ('completed', 'cancelled')
          ${statusFilter}
          ${searchFilter}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const orders = await sequelize.query(
      `SELECT o.*
         FROM orders o
        WHERE o.branch_id = :branch
          AND o.business_date BETWEEN :from AND :to
          AND o.status IN ('completed', 'cancelled')
          ${statusFilter}
          ${searchFilter}
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    const orderIds = orders.map((order) => order.id);
    const items = orderIds.length
      ? await sequelize.query(
        `SELECT id, order_id, menu_item_id, name_snapshot, quantity,
                unit_price_snapshot, line_total, metadata
           FROM order_items
          WHERE order_id IN (:orderIds)
          ORDER BY id`,
        { replacements: { orderIds }, type: QueryTypes.SELECT },
      )
      : [];
    const itemsByOrder = new Map(orders.map((order) => [String(order.id), []]));
    for (const item of items) {
      itemsByOrder.get(String(item.order_id)).push({
        id: String(item.id),
        menuItemId: item.menu_item_id == null ? "" : String(item.menu_item_id),
        menuItemName: item.name_snapshot,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unit_price_snapshot),
        discountAmount: Number(safeJsonObject(item.metadata).discountAmount ?? 0),
        totalPrice: Number(item.line_total),
      });
    }
    return success(res, HTTP_STATUS.OK, "Bill history retrieved.", {
      rows: orders.map((order) => mapProductionSale(order, itemsByOrder.get(String(order.id)))),
      pagination: {
        page,
        limit,
        total: countRows[0].total,
        pages: Math.max(1, Math.ceil(countRows[0].total / limit)),
      },
    });
  } catch(error){ return next(error); }
});
router.get("/production-days/sales/:saleId", async (req,res,next) => {
  try {
    const { branch_id: branchId } = req.query;
    if (!positiveId(branchId) || !positiveId(req.params.saleId)) {
      throw Object.assign(new Error("A valid branch_id and bill ID are required."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const orders = await sequelize.query(
      `SELECT * FROM orders
        WHERE id = :id AND branch_id = :branch
          AND status IN ('completed', 'cancelled')`,
      { replacements: { id: req.params.saleId, branch: branchId }, type: QueryTypes.SELECT },
    );
    const order = orders[0];
    if (!order) throw Object.assign(new Error("Bill not found for the selected branch."), { status: HTTP_STATUS.NOT_FOUND });
    const items = await sequelize.query(
      `SELECT id, menu_item_id, name_snapshot, quantity,
              unit_price_snapshot, line_total, metadata
         FROM order_items
        WHERE order_id = :order
        ORDER BY id`,
      { replacements: { order: order.id }, type: QueryTypes.SELECT },
    );
    const saleItems = items.map((item) => ({
      id: String(item.id),
      menuItemId: item.menu_item_id == null ? "" : String(item.menu_item_id),
      menuItemName: item.name_snapshot,
      quantity: Number(item.quantity),
      unitPrice: Number(item.unit_price_snapshot),
      discountAmount: Number(safeJsonObject(item.metadata).discountAmount ?? 0),
      totalPrice: Number(item.line_total),
    }));
    return success(res, HTTP_STATUS.OK, "Bill details retrieved.", {
      ...mapProductionSale(order, saleItems),
      orderType: order.order_type,
      corrections: [],
    });
  } catch(error){ return next(error); }
});
router.post("/production-days/sales", requireRoles("Admin","Manager","Employee","Cashier"), async (req,res,next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    if (!positiveId(body.branch_id) || !isDateKey(body.business_date) ||
        typeof body.idempotency_key !== "string" || !body.idempotency_key.trim() || body.idempotency_key.length > 120 ||
        !Array.isArray(body.items) || body.items.length === 0) {
      throw Object.assign(new Error("A branch, business date, idempotency key and at least one sale item are required."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (!["dine_in", "takeaway"].includes(body.order_type)) {
      throw Object.assign(new Error("Select a valid order type."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const requestHash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");

    await sequelize.query("SELECT pg_advisory_xact_lock(hashtext(:key))", {
      replacements: { key: `${body.branch_id}:${body.idempotency_key}` },
      transaction,
    });
    const priorOrders = await sequelize.query(
      "SELECT * FROM orders WHERE branch_id = :branch AND idempotency_key = :key",
      { replacements: { branch: body.branch_id, key: body.idempotency_key }, type: QueryTypes.SELECT, transaction },
    );
    if (priorOrders[0]) {
      if (priorOrders[0].request_hash !== requestHash) {
        throw Object.assign(new Error("This idempotency key was already used for a different bill."), { status: HTTP_STATUS.CONFLICT });
      }
      const priorItems = await sequelize.query(
        `SELECT id, menu_item_id, name_snapshot, quantity, unit_price_snapshot, line_total, metadata
           FROM order_items WHERE order_id = :order`,
        { replacements: { order: priorOrders[0].id }, type: QueryTypes.SELECT, transaction },
      );
      await transaction.commit();
      return success(res, HTTP_STATUS.OK, "Bill already completed.", mapProductionSale(
        priorOrders[0],
        priorItems.map((item) => ({
          id: String(item.id),
          menuItemId: String(item.menu_item_id),
          menuItemName: item.name_snapshot,
          quantity: item.quantity,
          unitPrice: item.unit_price_snapshot,
          discountAmount: Number(safeJsonObject(item.metadata).discountAmount ?? 0),
          totalPrice: item.line_total,
        })),
      ));
    }

    const days = await sequelize.query(
      "SELECT * FROM production_days WHERE branch_id = :branch AND business_date = :date FOR UPDATE",
      { replacements: { branch: body.branch_id, date: body.business_date }, type: QueryTypes.SELECT, transaction },
    );
    const day = days[0];
    if (!day) {
      throw Object.assign(new Error("Activate a daily menu before billing."), { status: HTTP_STATUS.CONFLICT });
    }
    const activeIds = Array.isArray(day?.totals?.daily_menu_item_ids)
      ? day.totals.daily_menu_item_ids.map(String)
      : [];
    if (day.status === "closed") {
      throw Object.assign(new Error("The daily menu is not open for billing."), { status: HTTP_STATUS.CONFLICT });
    }
    const saleIds = body.items.map((item) => String(item?.menu_item_id ?? ""));
    if (saleIds.some((id) => !positiveId(id) || !activeIds.includes(id)) ||
        new Set(saleIds).size !== saleIds.length ||
        body.items.some((item) => !item || typeof item !== "object")) {
      throw Object.assign(new Error("Bills may include each active daily menu item only once."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    for (const item of body.items) {
      if (!Number.isInteger(Number(item.quantity)) || Number(item.quantity) < 1) {
        throw Object.assign(new Error("Each bill item quantity must be a positive whole number."), { status: HTTP_STATUS.BAD_REQUEST });
      }
    }

    const menuItems = await sequelize.query(
      `SELECT mi.id, mi.name, mi.price, mi.tax_percent, mi.metadata
         FROM menu_items mi
        WHERE mi.branch_id = :branch
          AND mi.id IN (:menuItemIds)
          AND mi.is_active = true`,
      { replacements: { branch: body.branch_id, menuItemIds: saleIds.map(Number) }, type: QueryTypes.SELECT, transaction },
    );
    if (menuItems.length !== body.items.length) {
      throw Object.assign(new Error("One or more selected daily menu items are no longer active."), { status: HTTP_STATUS.CONFLICT });
    }
    const menuById = new Map(menuItems.map((item) => [String(item.id), item]));
    const rawLineItems = body.items.map((requested) => {
      const menu = menuById.get(String(requested.menu_item_id));
      const quantity = Number(requested.quantity);
      const price = Number(menu.price);
      const subtotal = price * quantity;
      return {
        menuItemId: String(menu.id),
        name: menu.name,
        quantity,
        price,
        subtotal,
      };
    });
    const subtotal = rawLineItems.reduce((sum, item) => sum + item.subtotal, 0);
    const requestedDiscount = Number(body.discount_amount ?? 0);
    if (!Number.isFinite(requestedDiscount) || requestedDiscount < 0 || requestedDiscount > subtotal) {
      throw Object.assign(new Error("Discount must be a valid amount no greater than the bill subtotal."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const discountAmount = Math.round(requestedDiscount * 100) / 100;
    const settingRows = await sequelize.query(
      `SELECT key, value, branch_id
         FROM restaurant_settings
        WHERE key IN ('billing', 'payments')
          AND (branch_id = :branch OR branch_id IS NULL)
        ORDER BY branch_id NULLS FIRST`,
      { replacements: { branch: body.branch_id }, type: QueryTypes.SELECT, transaction },
    );
    const settings = {};
    for (const setting of settingRows) settings[setting.key] = safeJsonObject(setting.value);
    const billing = safeJsonObject(settings.billing);
    const payments = safeJsonObject(settings.payments);
    const tax = safeJsonObject(billing.tax);
    const packingSettings = safeJsonObject(billing.packingCharge);
    const enabledMethods = safeJsonObject(payments.enabledMethods);
    const taxEnabled = tax.enabled === true;
    const taxRate = taxEnabled ? Number(tax.rate ?? 0) : 0;
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      throw Object.assign(new Error("Billing tax settings are invalid."), { status: HTTP_STATUS.CONFLICT });
    }
    const packingEnabled = packingSettings.enabled === true && body.order_type === "takeaway";
    const packingCharge = packingEnabled
      ? packingSettings.mode === "custom"
        ? Number(body.packing_charge ?? 0)
        : Number(packingSettings.amount ?? 0)
      : 0;
    if (!Number.isFinite(packingCharge) || packingCharge < 0) {
      throw Object.assign(new Error("Packing charge must be a valid non-negative amount."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const discountedSubtotal = subtotal - discountAmount;
    const taxAmount = Math.round(discountedSubtotal * taxRate) / 100;
    const additionalCharges = (Array.isArray(billing.additionalCharges) ? billing.additionalCharges : [])
      .filter((charge) => charge?.enabled === true)
      .map((charge) => {
        const configuredAmount = Number(charge.amount);
        const amount = charge.calculationType === "percentage"
          ? Math.round(discountedSubtotal * configuredAmount) / 100
          : configuredAmount;
        if (!Number.isFinite(amount) || amount < 0) {
          throw Object.assign(new Error("An additional charge setting is invalid."), { status: HTTP_STATUS.CONFLICT });
        }
        return {
          id: String(charge.id ?? ""),
          name: String(charge.name ?? ""),
          calculationType: charge.calculationType === "percentage" ? "percentage" : "fixed",
          configuredAmount,
          amount,
        };
      });
    const additionalChargeTotal = additionalCharges.reduce((sum, charge) => sum + charge.amount, 0);
    const totalAmount = Math.round((discountedSubtotal + taxAmount + packingCharge + additionalChargeTotal) * 100) / 100;
    const lineDiscounts = allocateAmount(discountAmount, rawLineItems, (item) => item.subtotal);
    const discountedLineAmounts = rawLineItems.map((item, index) => item.subtotal - lineDiscounts[index]);
    const lineTaxes = allocateAmount(taxAmount, discountedLineAmounts, (amount) => amount);
    const lineItems = rawLineItems.map((item, index) => {
      const lineTaxableAmount = discountedLineAmounts[index];
      return {
        ...item,
        discountAmount: lineDiscounts[index],
        taxAmount: lineTaxes[index],
        taxRate,
        total: lineTaxableAmount + lineTaxes[index],
      };
    });
    const paymentMethod = body.payment_method;
    if (!["cash", "card", "upi", "split"].includes(paymentMethod)) {
      throw Object.assign(new Error("Select a valid payment method."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (paymentMethod !== "split" && enabledMethods[paymentMethod] === false) {
      throw Object.assign(new Error(`The ${paymentMethod} payment method is disabled in billing settings.`), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const paymentBreakdown = safeJsonObject(body.payment_breakdown);
    if (paymentMethod === "split") {
      if (payments.allowSplit === false) {
        throw Object.assign(new Error("Split payments are disabled in billing settings."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      const tenderAmounts = ["cash", "card", "upi"].map((tender) => Number(paymentBreakdown[tender] ?? 0));
      const tenderTotal = tenderAmounts.reduce((sum, amount) => sum + amount, 0);
      if (tenderAmounts.some((amount) => !Number.isFinite(amount) || amount < 0) ||
          tenderAmounts.filter((amount) => amount > 0).length < 2 ||
          ["cash", "card", "upi"].some((tender) => Number(paymentBreakdown[tender] ?? 0) > 0 && enabledMethods[tender] === false) ||
          Math.abs(tenderTotal - totalAmount) > 0.01) {
        throw Object.assign(new Error("Split payment amounts must equal the bill total."), { status: HTTP_STATUS.BAD_REQUEST });
      }
    } else {
      paymentBreakdown[paymentMethod] = totalAmount;
    }
    const cashTender = Number(paymentBreakdown.cash ?? 0);
    const cashReceived = Number(body.cash_received ?? cashTender);
    if (!Number.isFinite(cashReceived) || cashReceived < cashTender) {
      throw Object.assign(new Error("Cash received must cover the cash portion of the bill."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const changeGiven = Math.max(0, cashReceived - cashTender);
    const reference = await createInvoiceReference({
      invoicePrefix: billing.invoicePrefix,
      userId: req.user.id,
      transaction,
    });
    const paymentDetails = {
      method: paymentMethod,
      breakdown: paymentBreakdown,
      cashReceived,
      changeGiven,
      taxRate,
      packingCharge,
      additionalCharges,
    };
    const [orderRows] = await sequelize.query(
      `INSERT INTO orders(
         branch_id,order_number,order_type,status,subtotal,discount_amount,tax_amount,
         total_amount,amount_paid,amount_due,idempotency_key,request_hash,served_by,
         created_by,completed_at,business_date,payment_details
       )
       VALUES(:branch,:reference,:orderType,'completed',:subtotal,:discount,:tax,
              :total,:paid,0,:idempotencyKey,:requestHash,:servedBy,:createdBy,now(),
              :businessDate,CAST(:paymentDetails AS jsonb))
       RETURNING *`,
      {
        replacements: {
          branch: body.branch_id,
          reference,
          orderType: body.order_type === "takeaway" ? "takeaway" : "dine_in",
          subtotal,
          discount: discountAmount,
          tax: taxAmount,
          total: totalAmount,
          paid: totalAmount,
          idempotencyKey: body.idempotency_key,
          requestHash,
          servedBy: req.user.id,
          createdBy: req.user.id,
          businessDate: body.business_date,
          paymentDetails: JSON.stringify(paymentDetails),
        },
        transaction,
      },
    );
    const order = orderRows[0];
    const savedItems = [];
    for (const item of lineItems) {
      const [rows] = await sequelize.query(
        `INSERT INTO order_items(
           order_id,branch_id,menu_item_id,name_snapshot,unit_price_snapshot,quantity,
           tax_percent_snapshot,line_subtotal,line_tax,line_total,metadata
         )
         VALUES(:order,:branch,:menu,:name,:price,:quantity,:taxRate,:subtotal,:tax,:total,CAST(:metadata AS jsonb))
         RETURNING id`,
        {
          replacements: {
            order: order.id,
            branch: body.branch_id,
            menu: item.menuItemId,
            name: item.name,
            price: item.price,
            quantity: item.quantity,
            taxRate: item.taxRate,
            subtotal: item.subtotal,
            tax: item.taxAmount,
            total: item.total,
            metadata: JSON.stringify({ discountAmount: item.discountAmount }),
          },
          transaction,
        },
      );
      savedItems.push({
        id: String(rows[0].id),
        menuItemId: item.menuItemId,
        menuItemName: item.name,
        quantity: item.quantity,
        unitPrice: item.price,
        totalPrice: item.total,
        discountAmount: item.discountAmount,
      });
    }
    await transaction.commit();
    const sale = mapProductionSale(order, savedItems);
    await publishRecordAction({
      req,
      module: "orders",
      moduleLabel: "Bill",
      entityLabel: "bill",
      action: "completed",
      record: order,
      actionUrl: `/admin/production/bills?billId=${encodeURIComponent(order.id)}`,
      details: { order_number: reference, total_amount: totalAmount },
    });
    return success(res, HTTP_STATUS.CREATED, "Bill completed.", sale);
  } catch(error){
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});
router.post("/production-days/close", requireRoles("Admin","Manager"), async (req,res,next) => {
  const transaction = await sequelize.transaction();
  try {
    const { branch_id: branchId, business_date: businessDate, unsold_items: unsoldItems } = req.body;
    if (!positiveId(branchId) || !isDateKey(businessDate) || !Array.isArray(unsoldItems)) {
      throw Object.assign(new Error("A valid branch_id, business_date and unsold_items list are required."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    await requireAuthorizedBranch(req.user, branchId, transaction);
    const days = await sequelize.query(
      "SELECT * FROM production_days WHERE branch_id = :branch AND business_date = :date FOR UPDATE",
      { replacements: { branch: branchId, date: businessDate }, type: QueryTypes.SELECT, transaction },
    );
    const day = days[0];
    if (!day) throw Object.assign(new Error("Activate a daily menu before closing production."), { status: HTTP_STATUS.NOT_FOUND });
    if (day.status === "closed") {
      await transaction.commit();
      return success(res, HTTP_STATUS.OK, "Production day was already closed.", day.closing_snapshot);
    }
    const totals = safeJsonObject(day.totals);
    const activeMenuItemIds = Array.isArray(totals.daily_menu_item_ids)
      ? totals.daily_menu_item_ids.map(String)
      : [];
    const unsoldByMenu = new Map();
    for (const item of unsoldItems) {
      const menuItemId = String(item?.menu_item_id ?? "");
      const quantity = Number(item?.quantity);
      if (!activeMenuItemIds.includes(menuItemId) || unsoldByMenu.has(menuItemId) ||
          !Number.isInteger(quantity) || quantity < 0) {
        throw Object.assign(new Error("Enter a non-negative whole-number unsold quantity for each active menu item."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      unsoldByMenu.set(menuItemId, quantity);
    }
    if (activeMenuItemIds.some((id) => !unsoldByMenu.has(id))) {
      throw Object.assign(new Error("Unsold quantities are required for all active menu items."), { status: HTTP_STATUS.BAD_REQUEST });
    }

    const soldRows = await sequelize.query(
      `SELECT oi.menu_item_id, SUM(oi.quantity) AS quantity
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
        WHERE o.branch_id = :branch AND o.business_date = :date
          AND o.status = 'completed' AND oi.menu_item_id IN (:menuItemIds)
        GROUP BY oi.menu_item_id`,
      { replacements: { branch: branchId, date: businessDate, menuItemIds: activeMenuItemIds.map(Number) }, type: QueryTypes.SELECT, transaction },
    );
    const soldByMenu = new Map(soldRows.map((row) => [String(row.menu_item_id), Number(row.quantity)]));
    const closingItems = [];
    const stockAlertStates = new Map();

    for (const menuItemId of activeMenuItemIds) {
      const soldPlates = soldByMenu.get(menuItemId) ?? 0;
      const unsoldPlates = unsoldByMenu.get(menuItemId);
      const producedPlates = soldPlates + unsoldPlates;
      if (producedPlates === 0) {
        closingItems.push({ menuItemId, soldPlates, unsoldPlates, producedPlates, productionCost: 0, wastageCost: 0 });
        continue;
      }

      const recipes = await sequelize.query(
        `SELECT r.id AS recipe_id, rv.id AS recipe_version_id, rv.base_quantity,
                rv.base_unit_id, base_unit.code AS base_unit_code,
                rv.expected_yield, rv.wastage_percent AS recipe_wastage_percent,
                ri.stock_item_id, ri.quantity_base, ri.wastage_percent AS ingredient_wastage_percent,
                ri.preparation_notes, si.name AS stock_item_name,
                stock_branch_state.available_balance,
                stock_branch_state.average_unit_cost, si.base_unit_id AS stock_unit_id,
                si.reorder_level AS stock_item_reorder_level,
                stock_unit.code AS stock_unit_code,
                si.is_active AS stock_item_is_active,
                stock_branch_state.is_active AS stock_item_assigned
           FROM recipes r
           JOIN recipe_versions rv ON rv.recipe_id = r.id AND rv.version = r.current_version
           JOIN units base_unit ON base_unit.id = rv.base_unit_id
           JOIN recipe_ingredients ri ON ri.recipe_version_id = rv.id
           JOIN stock_items si ON si.id = ri.stock_item_id
           LEFT JOIN stock_item_branches stock_branch_state
             ON stock_branch_state.stock_item_id = si.id
            AND stock_branch_state.branch_id = :branch
           JOIN units stock_unit ON stock_unit.id = si.base_unit_id
          WHERE r.menu_item_id = :menuItem AND r.is_archived = false
          ORDER BY ri.id`,
        { replacements: { menuItem: menuItemId, branch: branchId }, type: QueryTypes.SELECT, transaction },
      );
      if (recipes.length === 0) {
        throw Object.assign(new Error(`An active recipe with ingredients is required for menu item ${menuItemId}.`), { status: HTTP_STATUS.CONFLICT });
      }
      if (recipes.some((ingredient) => !ingredient.stock_item_assigned || !ingredient.stock_item_is_active)) {
        throw Object.assign(new Error("Every recipe ingredient must be active and assigned to the production branch."), { status: HTTP_STATUS.CONFLICT });
      }
      const recipe = recipes[0];
      const expectedYield = Number(recipe.expected_yield);
      const recipeWastageRate = Number(recipe.recipe_wastage_percent) / 100;
      if (!(expectedYield > 0) || recipeWastageRate < 0 || recipeWastageRate >= 1) {
        throw Object.assign(new Error(`Recipe ${recipe.recipe_id} has invalid yield or wastage settings.`), { status: HTTP_STATUS.CONFLICT });
      }
      const batchScale = producedPlates / expectedYield;
      const baseProductionQuantity = Number(recipe.base_quantity) * batchScale / (1 - recipeWastageRate);
      const ingredientSnapshots = [];
      let productionCost = 0;
      let ingredientWastageCost = 0;
      const recordReference = `PROD-${day.id}-${menuItemId}`;
      const idempotencyKey = `daily-close:${day.id}:${menuItemId}`;
      const [recordRows] = await sequelize.query(
        `INSERT INTO production_records(
           branch_id,production_day_id,menu_item_id,recipe_version_id,reference,
           idempotency_key,request_hash,production_quantity,production_unit_id,
           expected_yield,actual_yield,ingredients_snapshot,additional_costs,
           ingredient_cost,total_cost,cost_per_serving,status,notes,prepared_by
         )
         VALUES(:branch,:day,:menu,:recipeVersion,:reference,:idempotencyKey,:requestHash,
                :quantity,:unit,:yield,:actual,'{}','[]',0,0,0,'confirmed',
                'Generated from POS sales and end-of-day unsold count.',:user)
         RETURNING id`,
        {
          replacements: {
            branch: branchId,
            day: day.id,
            menu: menuItemId,
            recipeVersion: recipe.recipe_version_id,
            reference: recordReference,
            idempotencyKey,
            requestHash: crypto.createHash("sha256").update(`${day.id}:${menuItemId}:${producedPlates}`).digest("hex"),
            quantity: baseProductionQuantity,
            unit: recipe.base_unit_id,
            yield: producedPlates,
            actual: producedPlates,
            user: req.user.id,
          },
          transaction,
        },
      );
      const productionRecordId = recordRows[0].id;

      for (const ingredient of recipes) {
        const stockRows = await sequelize.query(
          `SELECT sib.available_balance, sib.average_unit_cost
             FROM stock_item_branches sib
             JOIN stock_items si ON si.id = sib.stock_item_id
            WHERE sib.stock_item_id = :id AND sib.branch_id = :branch
              AND sib.is_active = true AND si.is_active = true
            FOR UPDATE OF sib, si`,
          { replacements: { id: ingredient.stock_item_id, branch: branchId }, type: QueryTypes.SELECT, transaction },
        );
        const stock = stockRows[0];
        if (!stock) {
          throw Object.assign(new Error(`Stock item ${ingredient.stock_item_name} is no longer active.`), { status: HTTP_STATUS.CONFLICT });
        }
        await requireStockItemBranch(ingredient.stock_item_id, branchId, transaction);
        const theoreticalQuantity = Number(ingredient.quantity_base) * batchScale;
        const recipeWastageQuantity = theoreticalQuantity / (1 - recipeWastageRate) - theoreticalQuantity;
        const quantityAfterRecipeWastage = theoreticalQuantity + recipeWastageQuantity;
        const ingredientWastage = quantityAfterRecipeWastage * Number(ingredient.ingredient_wastage_percent) / 100;
        const totalWastageQuantity = recipeWastageQuantity + ingredientWastage;
        const quantityDeducted = Number((theoreticalQuantity + totalWastageQuantity).toFixed(3));
        if (quantityDeducted < 0.001) {
          throw Object.assign(new Error(`The required ${ingredient.stock_unit_code} for ${ingredient.stock_item_name} is below inventory precision.`), { status: HTTP_STATUS.CONFLICT });
        }
        const unitCost = Number(stock.average_unit_cost);
        const ingredientCost = Number((quantityDeducted * unitCost).toFixed(2));
        const ingredientWasteCost = Number((totalWastageQuantity * unitCost).toFixed(2));
        if (Number(stock.available_balance) < quantityDeducted) {
          throw Object.assign(new Error(`Insufficient ${ingredient.stock_unit_code} stock for ${ingredient.stock_item_name} while closing production.`), { status: HTTP_STATUS.CONFLICT });
        }
        const updatedState = await updateStockItemBranchState(
          ingredient.stock_item_id,
          branchId,
          { available_balance: Number(stock.available_balance) - quantityDeducted },
          transaction,
        );
        await sequelize.query(
          `INSERT INTO stock_movements(
             branch_id,stock_item_id,production_record_id,movement_type,quantity_delta,
             unit_id,idempotency_key,unit_cost_snapshot,reason,created_by
           )
           VALUES(:branch,:stock,:record,'production',:delta,:unit,:key,:unitCost,:reason,:user)`,
          {
            replacements: {
              branch: branchId,
              stock: ingredient.stock_item_id,
              record: productionRecordId,
              delta: -quantityDeducted,
              unit: ingredient.stock_unit_id,
              key: `${idempotencyKey}:${ingredient.stock_item_id}`,
              unitCost,
              reason: `Production for ${producedPlates} plates on ${businessDate}`,
              user: req.user.id,
            },
            transaction,
          },
        );
        productionCost += ingredientCost;
        ingredientWastageCost += ingredientWasteCost;
        ingredientSnapshots.push({
          stockItemId: String(ingredient.stock_item_id),
          ingredientName: ingredient.stock_item_name,
          theoreticalQuantity: Number(theoreticalQuantity.toFixed(3)),
          wastageQuantity: Number(totalWastageQuantity.toFixed(3)),
          quantityDeducted,
          unit: ingredient.stock_unit_code,
          unitCost,
          totalCost: ingredientCost,
          balanceAfter: Number(updatedState.available_balance),
          preparationNotes: ingredient.preparation_notes,
        });
        stockAlertStates.set(String(ingredient.stock_item_id), {
          name: ingredient.stock_item_name,
          branch_id: branchId,
          available_balance: updatedState.available_balance,
          average_unit_cost: updatedState.average_unit_cost,
          reorder_level: ingredient.stock_item_reorder_level,
          is_active: ingredient.stock_item_is_active,
        });
      }

      productionCost = Number(productionCost.toFixed(2));
      const unsoldFoodCost = producedPlates > 0
        ? Math.max(0, productionCost - ingredientWastageCost) * unsoldPlates / producedPlates
        : 0;
      const wastageCost = Number((ingredientWastageCost + unsoldFoodCost).toFixed(2));
      await sequelize.query(
        `UPDATE production_records
            SET ingredients_snapshot = CAST(:snapshot AS jsonb),
                ingredient_cost = :cost, total_cost = :cost,
                cost_per_serving = CASE WHEN :yield > 0 THEN :cost / :yield ELSE 0 END,
                updated_at = now()
          WHERE id = :id`,
        {
          replacements: {
            snapshot: JSON.stringify(ingredientSnapshots),
            cost: productionCost,
            yield: producedPlates,
            id: productionRecordId,
          },
          transaction,
        },
      );
      closingItems.push({ menuItemId, soldPlates, unsoldPlates, producedPlates, productionCost, wastageCost });
    }

    const summary = closingItems.reduce((result, item) => ({
      soldPlates: result.soldPlates + item.soldPlates,
      unsoldPlates: result.unsoldPlates + item.unsoldPlates,
      producedPlates: result.producedPlates + item.producedPlates,
      productionCost: result.productionCost + item.productionCost,
      wastageCost: result.wastageCost + item.wastageCost,
    }), { soldPlates: 0, unsoldPlates: 0, producedPlates: 0, productionCost: 0, wastageCost: 0 });
    const closingSnapshot = { businessDate, items: closingItems, summary };
    await sequelize.query(
      `UPDATE production_days
          SET status = 'closed', closing_snapshot = CAST(:snapshot AS jsonb),
              submitted_by = :user, submitted_at = now(), updated_at = now()
        WHERE id = :id`,
      { replacements: { snapshot: JSON.stringify(closingSnapshot), user: req.user.id, id: day.id }, transaction },
    );
    await transaction.commit();
    for (const [stockItemId, stockState] of stockAlertStates) {
      await evaluateStockAlert({ id: stockItemId, ...stockState }, req.user);
    }
    return success(res, HTTP_STATUS.OK, "Production day closed and ingredient stock reconciled.", closingSnapshot);
  } catch(error){
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});
router.post("/production-records", requireRoles("Admin","Manager"), async (req,res,next) => {
  const transaction = await sequelize.transaction();
  try {
    const b=req.body;
    if (!b.branch_id || !b.production_day_id || !b.menu_item_id || !b.recipe_version_id || !b.production_quantity) throw Object.assign(new Error("branch, production day, menu item, recipe version and quantity are required."),{status:HTTP_STATUS.BAD_REQUEST});
    const [rows] = await sequelize.query(
      `INSERT INTO production_records(branch_id,production_day_id,menu_item_id,recipe_version_id,reference,idempotency_key,request_hash,production_quantity,production_unit_id,expected_yield,actual_yield,ingredients_snapshot,additional_costs,ingredient_cost,total_cost,cost_per_serving,status,notes,prepared_by)
       VALUES(:branch,:day,:menu,:recipe,:reference,:idem,:hash,:quantity,:unit,:yield,:actual,:ingredients,:costs,:ingredientCost,:totalCost,:costPerServing,'confirmed',:notes,:prepared) RETURNING *`,
      { transaction,replacements:{
        branch:b.branch_id,day:b.production_day_id,menu:b.menu_item_id,recipe:b.recipe_version_id,
        reference:b.reference||`PROD-${Date.now()}`,idem:b.idempotency_key||crypto.randomUUID(),
        hash:crypto.createHash("sha256").update(JSON.stringify(b)).digest("hex"),quantity:b.production_quantity,
        unit:b.production_unit_id, yield:b.expected_yield||b.production_quantity,actual:b.actual_yield||null,
        ingredients:JSON.stringify(b.ingredients_snapshot||[]),costs:JSON.stringify(b.additional_costs||[]),
        ingredientCost:b.ingredient_cost||0,totalCost:b.total_cost||0,costPerServing:b.cost_per_serving||0,
        notes:b.notes||null,prepared:req.user.id,
      } },
    );
    await transaction.commit();
    const record = rows[0];
    await publishRecordAction({
      req,
      module: "production",
      moduleLabel: "Production",
      entityLabel: "production record",
      action: "created",
      record,
      actionUrl: `/admin/daily-production?branchId=${encodeURIComponent(record.branch_id)}&productionDayId=${encodeURIComponent(record.production_day_id)}`,
    });
    if (record.actual_yield !== null && record.actual_yield !== undefined) {
      const actualYield = Number(record.actual_yield);
      const expectedYield = Number(record.expected_yield);
      const achieved = actualYield >= expectedYield;
      await publishBusinessEvent({
        type: achieved ? "production_target_achieved" : "production_target_not_met",
        module: "production",
        title: achieved ? "Production target achieved" : "Production target not met",
        body: `${achieved ? "Actual yield met" : "Actual yield was below"} the target for production record ${record.reference}: ${actualYield} of ${expectedYield}.`,
        branchId: record.branch_id,
        actorUserId: req.user.id,
        actorName: [req.user.first_name, req.user.last_name].filter(Boolean).join(" "),
        entityId: record.id,
        actionUrl: `/admin/daily-production?branchId=${encodeURIComponent(record.branch_id)}&productionDayId=${encodeURIComponent(record.production_day_id)}`,
        data: { actual_yield: actualYield, expected_yield: expectedYield, production_record_id: String(record.id) },
        dedupeKey: `production-target:${record.id}`,
        severity: achieved ? "success" : "warning",
      });
    }
    await evaluatePlateAvailability({
      branchId: record.branch_id,
      menuItemId: record.menu_item_id,
      actor: req.user,
    });
    return success(res,HTTP_STATUS.CREATED,"Production record created.",rows[0]);
  } catch(error){ await transaction.rollback(); return next(error); }
});

router.get("/expenses", async (req,res,next) => {
  try {
    const branchId = req.query.branch_id;
    if (!positiveId(branchId)) throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const [rows] = await sequelize.query("SELECT * FROM expenses WHERE branch_id = :branch ORDER BY expense_date DESC", {
      replacements: { branch: branchId },
    });
    return success(res,HTTP_STATUS.OK,"Expenses retrieved.",rows);
  } catch(error){ return next(error); }
});
router.post("/expenses", requireRoles("Admin","Manager"), async (req,res,next) => {
  try {
    const b=req.body;
    if (!b.branch_id || !b.description || !b.amount) throw Object.assign(new Error("branch_id, description and amount are required."),{status:HTTP_STATUS.BAD_REQUEST});
    const [rows] = await sequelize.query(
      `INSERT INTO expenses(branch_id,category_id,expense_date,reference,description,amount,amount_paid,status,receipt_metadata,created_by)
       VALUES(:branch,:category,:date,:reference,:description,:amount,0,'pending',:metadata,:user) RETURNING *`,
      { replacements:{branch:b.branch_id,category:b.category_id||null,date:b.expense_date||new Date().toISOString().slice(0,10),reference:b.reference||null,description:b.description,amount:b.amount,metadata:JSON.stringify(b.receipt_metadata||{}),user:req.user.id} },
    );
    await publishRecordAction({
      req,
      module: "expenses",
      moduleLabel: "Expense",
      entityLabel: "expense",
      action: "created",
      record: rows[0],
      actionUrl: "/admin/expenses",
    });
    return success(res,HTTP_STATUS.CREATED,"Expense created.",rows[0]);
  } catch(error){ return next(error); }
});

router.get("/cash-drawers", async (req,res,next) => {
  try {
    const branchId = req.query.branch_id;
    if (!positiveId(branchId)) throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const [rows] = await sequelize.query("SELECT * FROM cash_drawers WHERE branch_id = :branch ORDER BY opened_at DESC", {
      replacements: { branch: branchId },
    });
    return success(res,HTTP_STATUS.OK,"Cash drawers retrieved.",rows);
  } catch(error){ return next(error); }
});
router.post("/cash-drawers/open", requireRoles("Admin","Manager","Employee"), async (req,res,next) => {
  try {
    if (!req.body.branch_id || !req.body.drawer_code) throw Object.assign(new Error("branch_id and drawer_code are required."),{status:HTTP_STATUS.BAD_REQUEST});
    const [rows] = await sequelize.query(
      `INSERT INTO cash_drawers(branch_id,drawer_code,opened_by,opening_float,status,notes)
       VALUES(:branch,:code,:user,:float,'open',:notes) RETURNING *`,
      { replacements:{branch:req.body.branch_id,code:req.body.drawer_code,user:req.user.id,float:req.body.opening_float||0,notes:req.body.notes||null} },
    );
    await publishRecordAction({
      req,
      module: "cash_drawer",
      moduleLabel: "Cash drawer",
      entityLabel: "cash drawer",
      action: "opened",
      record: rows[0],
      actionUrl: "/admin/cash-drawer",
    });
    return success(res,HTTP_STATUS.CREATED,"Cash drawer opened.",rows[0]);
  } catch(error){ return next(error); }
});

export default router;
