import { Router } from "express";
import { z } from "zod";
import crypto from "node:crypto";
import { QueryTypes } from "sequelize";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { validate } from "../middlewares/validate.js";
import { sequelize } from "../config/database.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import {
  publishCustomerOrderNotification,
  publishRecordAction,
} from "../services/notificationService.js";
import { deleteExpiredCustomerCartItems } from "../services/customerCartCleanup.js";
import {
  areMenuItemsAvailableAtBranch,
  chooseFulfillmentBranch,
  getAvailableMenuItemIds,
  getCustomerOrderingSettings,
  lockCustomerOrderBranch,
  publicCustomerConfig,
} from "../services/customerOrdering.js";
import {
  locationAddressSchema,
  locationDetectSchema,
  customerAddressSchema,
  customerCartSchema,
  customerOrderIdSchema,
  customerOrderSchema,
  customerPaymentProofSchema,
  customerProfileSchema,
} from "../validators/customerOrdering.js";
import {
  createGuestSessionId,
  findEligibleBranches,
  reverseGeocode,
  searchAddress,
  validateCoordinates,
} from "../services/locationService.js";
import {
  attachCampaignRedemptionToOrder,
  evaluateCampaign,
  findCampaignByCode,
  getAutomaticWelcomeOfferEligibility,
  getCustomerCampaignContext,
  releaseCampaignRedemptionsForOrder,
  reserveCampaignRedemption,
} from "../services/promotionalCampaigns.js";

const router = Router();
router.get("/config", async (req, res, next) => {
  try {
    const settings = await getCustomerOrderingSettings();
    return success(res, HTTP_STATUS.OK, "Customer ordering configuration retrieved.", publicCustomerConfig(settings));
  } catch (error) {
    return next(error);
  }
});

router.get("/menu", async (req, res, next) => {
  try {
    const settings = await getCustomerOrderingSettings();
    const categories = await sequelize.query(`
      SELECT id, name, sort_order
        FROM categories
       WHERE category_type = 'menu' AND is_active = true
       ORDER BY sort_order, name
    `, { type: QueryTypes.SELECT });
    const menuItems = await sequelize.query(`
      SELECT id, category_id, name, description, price, metadata
        FROM menu_items
       WHERE is_active = true
         AND (metadata->>'recordType' IS DISTINCT FROM 'group')
          AND (metadata->>'recordType' IS DISTINCT FROM 'variant')
          AND parent_id IS NULL
       ORDER BY category_id, COALESCE((metadata->>'displayOrder')::integer, 0), name
    `, { type: QueryTypes.SELECT });
    const enabledRouting = settings.branches
      .filter((branch) => branch.pickupEnabled || branch.deliveryEnabled)
      .map((branch) => branch.branchId);
    let branchIds = [];
    if (enabledRouting.length) {
      const activeBranches = await sequelize.query(
        "SELECT id FROM branches WHERE status = 'active' AND id IN (:ids)",
        { type: QueryTypes.SELECT, replacements: { ids: enabledRouting } },
      );
      branchIds = activeBranches.map((branch) => String(branch.id));
    }
    const availableItems = branchIds.length
      ? await getAvailableMenuItemIds(menuItems.map((item) => item.id), branchIds)
      : enabledRouting.length
        ? new Set()
        : new Set(menuItems.map((item) => String(item.id)));
    const categoriesWithItems = new Map(categories.map((category) => [
      String(category.id),
      {
        id: String(category.id),
        name: category.name,
        items: [],
      },
    ]));
    for (const item of menuItems) {
      const category = categoriesWithItems.get(String(item.category_id));
      if (!category) continue;
      const metadata = item.metadata || {};
      const isVegetarian = metadata.isVegetarian ?? metadata.group?.isVegetarian;
      const foodType = ["VEG", "NON_VEG", "EGG"].includes(metadata.foodType)
        ? metadata.foodType
        : typeof isVegetarian === "boolean"
          ? (isVegetarian ? "VEG" : "NON_VEG")
          : null;
      category.items.push({
        id: String(item.id),
        name: metadata.group?.name || item.name,
        description: item.description,
        price: Number(item.price),
        categoryId: String(item.category_id),
        foodType,
        imageUrl: metadata.imageUrl || metadata.group?.imageUrl || null,
        recommended: metadata.recommended === true,
        bestseller: metadata.bestseller === true,
        special: metadata.special === true,
        customizations: Array.isArray(metadata.customizations)
          ? metadata.customizations.filter((option) =>
            option && typeof option.name === "string" &&
            typeof option.price === "number" && Number.isFinite(option.price) && option.price >= 0)
          : [],
        available: availableItems.has(String(item.id)),
      });
    }
    return success(res, HTTP_STATUS.OK, "Customer menu retrieved.", {
      categories: [...categoriesWithItems.values()].filter((category) => category.items.length > 0),
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/location/detect", validate(locationDetectSchema), async (req, res, next) => {
  try {
    const { latitude, longitude, accuracy, timestamp } = req.body;
    if (!validateCoordinates(latitude, longitude)) {
      return failure(res, HTTP_STATUS.BAD_REQUEST, "Invalid GPS coordinates.");
    }
    let address = null;
    try {
      address = await reverseGeocode(latitude, longitude);
    } catch (error) {
      address = null;
    }
    return success(res, HTTP_STATUS.OK, "Location detected.", {
      guestSessionId: createGuestSessionId(),
      coordinates: {
        latitude,
        longitude,
        accuracy: accuracy ?? null,
        timestamp: timestamp ?? new Date().toISOString(),
      },
      address,
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/location/validate", validate(locationDetectSchema), async (req, res, next) => {
  try {
    const { latitude, longitude } = req.body;
    return success(res, HTTP_STATUS.OK, "Location coordinates are valid.", {
      valid: validateCoordinates(latitude, longitude),
      latitude,
      longitude,
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/location/search", validate(z.object({
  q: z.string().trim().min(3).max(255),
}), "query"), async (req, res, next) => {
  try {
    const results = await searchAddress(res.locals.validatedQuery.q);
    return success(res, HTTP_STATUS.OK, "Address search results retrieved.", { results });
  } catch (error) {
    return next(error);
  }
});

router.get("/delivery/availability", validate(z.object({
  latitude: z.coerce.number().finite().min(-90).max(90),
  longitude: z.coerce.number().finite().min(-180).max(180),
  addressId: z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]).optional(),
}), "query"), async (req, res, next) => {
  try {
    const query = res.locals.validatedQuery;
    const eligible = await findEligibleBranches(query.latitude, query.longitude);
    if (!eligible.length) {
      return success(res, HTTP_STATUS.OK, "No branch currently serves this location.", {
        available: false,
        branch: null,
        reason: "We are not delivering to this location right now.",
      });
    }
    const selected = eligible[0];
    const subtotal = 0;
    const deliveryCharge = subtotal < selected.freeDeliveryMinimum ? selected.deliveryCharge : 0;
    return success(res, HTTP_STATUS.OK, "Delivery availability retrieved.", {
      available: true,
      branch: {
        id: String(selected.branch.id),
        name: selected.branch.name,
        code: selected.branch.code,
        distanceKm: Number(selected.distanceKm.toFixed(3)),
        deliveryCharge: deliveryFee,
        estimatedDeliveryMin: selected.estimatedDeliveryMin,
        estimatedDeliveryMax: selected.estimatedDeliveryMax,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/location/branches", validate(locationDetectSchema), async (req, res, next) => {
  try {
    const eligible = await findEligibleBranches(req.body.latitude, req.body.longitude);
    if (!eligible.length) {
      return success(res, HTTP_STATUS.OK, "No eligible delivery branch found.", {
        available: false,
        branches: [],
        branch: null,
      });
    }
    const branches = eligible.map((item) => ({
      id: String(item.branch.id),
      name: item.branch.name,
      code: item.branch.code,
      distanceKm: Number(item.distanceKm.toFixed(3)),
      deliveryCharge: item.deliveryCharge,
      estimatedDeliveryMin: item.estimatedDeliveryMin,
      estimatedDeliveryMax: item.estimatedDeliveryMax,
    }));
    return success(res, HTTP_STATUS.OK, "Eligible branches retrieved.", {
      available: true,
      branches,
      branch: branches[0],
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/delivery/branch-selection", validate(locationDetectSchema), async (req, res, next) => {
  try {
    const eligible = await findEligibleBranches(req.body.latitude, req.body.longitude);
    if (!eligible.length) {
      return success(res, HTTP_STATUS.OK, "No eligible delivery branch found.", {
        available: false,
        branch: null,
        reason: "We are not delivering to this location right now.",
      });
    }
    const selected = eligible[0];
    return success(res, HTTP_STATUS.OK, "Nearest eligible branch selected.", {
      available: true,
      branch: {
        id: String(selected.branch.id),
        name: selected.branch.name,
        code: selected.branch.code,
        distanceKm: Number(selected.distanceKm.toFixed(3)),
        deliveryCharge: selected.deliveryCharge,
        estimatedDeliveryMin: selected.estimatedDeliveryMin,
        estimatedDeliveryMax: selected.estimatedDeliveryMax,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.use(authenticate, requireRoles("Customer"));

router.get("/profile", async (req, res) => {
  return success(res, HTTP_STATUS.OK, "Customer profile retrieved.", {
    id: String(req.user.id),
    first_name: req.user.first_name,
    last_name: req.user.last_name,
    email: req.user.email,
    phone_number: req.user.phone_number,
    birth_date: req.user.birth_date,
  });
});

router.get("/cart", async (req, res, next) => {
  try {
    await deleteExpiredCustomerCartItems(req.user.id);
    const items = await sequelize.query(`
      SELECT menu_item_id, quantity
        FROM customer_cart_items
       WHERE user_id = :userId
       ORDER BY updated_at DESC, menu_item_id
    `, { type: QueryTypes.SELECT, replacements: { userId: req.user.id } });
    return success(res, HTTP_STATUS.OK, "Customer cart retrieved.", {
      items: items.map((item) => ({
        menuItemId: String(item.menu_item_id),
        quantity: Number(item.quantity),
      })),
    });
  } catch (error) {
    return next(error);
  }
});

router.put("/cart", validate(customerCartSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    await sequelize.query(
      "SELECT id FROM users WHERE id = :userId FOR UPDATE",
      { type: QueryTypes.SELECT, replacements: { userId: req.user.id }, transaction },
    );
    const menuItemIds = req.body.items.map((item) => String(item.menuItemId));
    if (menuItemIds.length) {
      const orderableItems = await sequelize.query(`
        SELECT item.id, item.category_id, item.price
          FROM menu_items item
          JOIN categories category ON category.id = item.category_id
         WHERE item.id IN (:menuItemIds)
           AND item.is_active = true
           AND category.is_active = true
           AND category.category_type = 'menu'
           AND item.metadata->>'recordType' IS DISTINCT FROM 'group'
           AND item.metadata->>'recordType' IS DISTINCT FROM 'variant'
           AND item.parent_id IS NULL
         FOR SHARE OF item, category
      `, { type: QueryTypes.SELECT, replacements: { menuItemIds }, transaction });
      if (orderableItems.length !== menuItemIds.length) {
        throw Object.assign(new Error("One or more cart items are inactive or no longer orderable."), { status: HTTP_STATUS.CONFLICT });
      }
      const settings = await getCustomerOrderingSettings(transaction);
      if (req.body.fulfillmentType && (
        !settings.enabled ||
        (req.body.fulfillmentType === "pickup" && !settings.pickupEnabled) ||
        (req.body.fulfillmentType === "delivery" && !settings.deliveryEnabled)
      )) {
        throw Object.assign(new Error("This order type is not available right now."), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
      }
      const requestedItems = req.body.items.map((item) => {
        const menuItem = orderableItems.find((row) => String(row.id) === String(item.menuItemId));
        return {
          menuItemId: String(menuItem.id),
          categoryId: String(menuItem.category_id),
          price: Number(menuItem.price),
          quantity: item.quantity,
        };
      });
      const branchConfigurations = settings.branches.filter((branch) => {
        if (req.body.fulfillmentType === "pickup") return branch.pickupEnabled;
        if (req.body.fulfillmentType === "delivery") return branch.deliveryEnabled;
        return branch.pickupEnabled || branch.deliveryEnabled;
      });
      const hasRoutingConfiguration = settings.branches.some((branch) =>
        branch.pickupEnabled || branch.deliveryEnabled);
      if (req.body.fulfillmentType && !branchConfigurations.length) {
        throw Object.assign(new Error("This order type is not configured at any location."), { status: HTTP_STATUS.CONFLICT });
      }
      if (hasRoutingConfiguration) {
        const activeBranches = await sequelize.query(
          "SELECT id FROM branches WHERE status = 'active' AND id IN (:ids)",
          {
            type: QueryTypes.SELECT,
            replacements: { ids: branchConfigurations.map((branch) => branch.branchId) },
            transaction,
          },
        );
        if (!activeBranches.length) {
          throw Object.assign(new Error("No active location can fulfil this cart right now."), { status: HTTP_STATUS.CONFLICT });
        }
        if (req.body.fulfillmentType === "pickup" ||
            (req.body.fulfillmentType === "delivery" && req.body.addressId)) {
          let address = null;
          if (req.body.fulfillmentType === "delivery") {
            const [addressRow] = await sequelize.query(`
              SELECT latitude, longitude FROM customer_addresses
               WHERE id = :addressId AND user_id = :userId
            `, {
              type: QueryTypes.SELECT,
              replacements: { addressId: req.body.addressId, userId: req.user.id },
              transaction,
            });
            if (!addressRow) {
              throw Object.assign(new Error("Choose a saved delivery address for this cart."), { status: HTTP_STATUS.BAD_REQUEST });
            }
            address = addressRow;
          }
          await chooseFulfillmentBranch({
            settings,
            fulfillmentType: req.body.fulfillmentType,
            address,
            items: requestedItems,
            transaction,
          });
        } else {
          const availableBranches = [];
          for (const branch of activeBranches) {
            if (await areMenuItemsAvailableAtBranch(requestedItems, branch.id, transaction)) {
              availableBranches.push(branch.id);
              break;
            }
          }
          if (!availableBranches.length) {
            throw Object.assign(new Error("No active location can fulfil all selected cart items right now."), { status: HTTP_STATUS.CONFLICT });
          }
        }
      }
    }
    await sequelize.query(
      "DELETE FROM customer_cart_items WHERE user_id = :userId",
      { replacements: { userId: req.user.id }, transaction },
    );
    for (const item of req.body.items) {
      await sequelize.query(`
        INSERT INTO customer_cart_items(user_id, menu_item_id, quantity, updated_at)
        VALUES(:userId, :menuItemId, :quantity, now())
      `, {
        replacements: {
          userId: req.user.id,
          menuItemId: item.menuItemId,
          quantity: item.quantity,
        },
        transaction,
      });
    }
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Customer cart updated.", { items: req.body.items });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.put("/profile", validate(customerProfileSchema), async (req, res, next) => {
  try {
    const values = {
      first_name: req.body.first_name,
      last_name: req.body.last_name,
      email: req.body.email?.toLowerCase() || null,
      phone_number: req.body.phone_number || null,
      birth_date: req.body.birth_date || null,
    };
    await req.user.update(values);
    return success(res, HTTP_STATUS.OK, "Customer profile updated.", {
      id: String(req.user.id),
      ...values,
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/addresses", async (req, res, next) => {
  try {
    const addresses = await sequelize.query(`
      SELECT id, label, address_type, recipient_name, phone_number, address_line_1,
             address_line_2, building_name, landmark, area, district, city, state,
             country, postal_code, latitude, longitude, location_accuracy,
             location_timestamp, is_default, is_active
        FROM customer_addresses
       WHERE user_id = :userId AND is_active = true
       ORDER BY is_default DESC, id
    `, { type: QueryTypes.SELECT, replacements: { userId: req.user.id } });
    return success(res, HTTP_STATUS.OK, "Customer addresses retrieved.", { addresses });
  } catch (error) {
    return next(error);
  }
});

router.get("/addresses/:id", validate(customerOrderIdSchema, "params"), async (req, res, next) => {
  try {
    const rows = await sequelize.query(`
      SELECT id, label, address_type, recipient_name, phone_number, address_line_1,
             address_line_2, building_name, landmark, area, district, city, state,
             country, postal_code, latitude, longitude, location_accuracy,
             location_timestamp, is_default, is_active
        FROM customer_addresses
       WHERE id = :id AND user_id = :userId AND is_active = true
    `, {
      type: QueryTypes.SELECT,
      replacements: { id: req.params.id, userId: req.user.id },
    });
    if (!rows[0]) return failure(res, HTTP_STATUS.NOT_FOUND, "Customer address not found.");
    return success(res, HTTP_STATUS.OK, "Customer address retrieved.", rows[0]);
  } catch (error) {
    return next(error);
  }
});

router.post("/addresses", validate(customerAddressSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const countRows = await sequelize.query(
      "SELECT COUNT(*)::int AS count FROM customer_addresses WHERE user_id = :userId",
      { type: QueryTypes.SELECT, replacements: { userId: req.user.id }, transaction },
    );
    const isDefault = body.is_default === true || countRows[0].count === 0;
    if (isDefault) {
      await sequelize.query(
        "UPDATE customer_addresses SET is_default = false, updated_at = now() WHERE user_id = :userId",
        { replacements: { userId: req.user.id }, transaction },
      );
    }
    const rows = await sequelize.query(`
      INSERT INTO customer_addresses(
        user_id, label, address_type, recipient_name, phone_number, address_line_1, address_line_2,
        building_name, landmark, area, district, city, state, country, postal_code,
        latitude, longitude, location_accuracy, location_timestamp, is_default
      ) VALUES (
        :userId, :label, :addressType, :recipientName, :phoneNumber, :addressLine1, :addressLine2,
        :buildingName, :landmark, :area, :district, :city, :state, :country, :postalCode,
        :latitude, :longitude, :locationAccuracy, :locationTimestamp, :isDefault
      )
      RETURNING id, label, address_type, recipient_name, phone_number, address_line_1, address_line_2,
                building_name, landmark, area, district, city, state, country, postal_code,
                latitude, longitude, location_accuracy, location_timestamp, is_default, is_active
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        userId: req.user.id,
        label: body.label,
        addressType: body.address_type || "home",
        recipientName: body.recipient_name,
        phoneNumber: body.phone_number,
        addressLine1: body.address_line_1,
        addressLine2: body.address_line_2 || null,
        buildingName: body.building_name || null,
        landmark: body.landmark || null,
        area: body.area || null,
        district: body.district || null,
        city: body.city,
        state: body.state,
        country: body.country || "India",
        postalCode: body.postal_code,
        latitude: body.latitude,
        longitude: body.longitude,
        locationAccuracy: body.location_accuracy ?? null,
        locationTimestamp: body.location_timestamp ?? null,
        isDefault,
      },
      transaction,
    });
    await transaction.commit();
    return success(res, HTTP_STATUS.CREATED, "Customer address created.", rows[0]);
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.put("/addresses/:id", validate(customerOrderIdSchema, "params"), validate(customerAddressSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const targetRows = await sequelize.query(`
      SELECT id FROM customer_addresses
       WHERE id = :id AND user_id = :userId
       FOR UPDATE
    `, {
      type: QueryTypes.SELECT,
      replacements: { id: req.params.id, userId: req.user.id },
      transaction,
    });
    if (!targetRows[0]) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Customer address not found.");
    }
    if (body.is_default === true) {
      await sequelize.query(
        "UPDATE customer_addresses SET is_default = false, updated_at = now() WHERE user_id = :userId",
        { replacements: { userId: req.user.id }, transaction },
      );
    }
    const rows = await sequelize.query(`
      UPDATE customer_addresses
         SET label = :label, address_type = :addressType, recipient_name = :recipientName,
             phone_number = :phoneNumber, address_line_1 = :addressLine1,
             address_line_2 = :addressLine2, building_name = :buildingName,
             landmark = :landmark, area = :area, district = :district,
             city = :city, state = :state, country = :country,
             postal_code = :postalCode, latitude = :latitude, longitude = :longitude,
             location_accuracy = :locationAccuracy, location_timestamp = :locationTimestamp,
             is_default = :isDefault, updated_at = now()
       WHERE id = :id AND user_id = :userId
      RETURNING id, label, address_type, recipient_name, phone_number, address_line_1, address_line_2,
                building_name, landmark, area, district, city, state, country, postal_code,
                latitude, longitude, location_accuracy, location_timestamp, is_default, is_active
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        ...body,
        id: req.params.id,
        userId: req.user.id,
        addressType: body.address_type || "home",
        recipientName: body.recipient_name,
        phoneNumber: body.phone_number,
        addressLine1: body.address_line_1,
        addressLine2: body.address_line_2 || null,
        buildingName: body.building_name || null,
        landmark: body.landmark || null,
        area: body.area || null,
        district: body.district || null,
        country: body.country || "India",
        postalCode: body.postal_code,
        locationAccuracy: body.location_accuracy ?? null,
        locationTimestamp: body.location_timestamp ?? null,
        isDefault: body.is_default === true,
      },
      transaction,
    });
    if (!rows[0]) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Customer address not found.");
    }
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Customer address updated.", rows[0]);
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.patch("/addresses/:id/default", validate(customerOrderIdSchema, "params"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const target = await sequelize.query(`
      SELECT id FROM customer_addresses
       WHERE id = :id AND user_id = :userId AND is_active = true
       FOR UPDATE
    `, {
      type: QueryTypes.SELECT,
      replacements: { id: req.params.id, userId: req.user.id },
      transaction,
    });
    if (!target[0]) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Customer address not found.");
    }
    await sequelize.query(
      "UPDATE customer_addresses SET is_default = false, updated_at = now() WHERE user_id = :userId",
      { replacements: { userId: req.user.id }, transaction },
    );
    await sequelize.query(
      "UPDATE customer_addresses SET is_default = true, updated_at = now() WHERE id = :id AND user_id = :userId",
      { replacements: { id: req.params.id, userId: req.user.id }, transaction },
    );
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Default customer address updated.", { id: String(req.params.id) });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.delete("/addresses/:id", validate(customerOrderIdSchema, "params"), async (req, res, next) => {
  try {
    const rows = await sequelize.query(
      `UPDATE customer_addresses
          SET is_active = false, is_default = false, updated_at = now()
        WHERE id = :id AND user_id = :userId AND is_active = true
      RETURNING id`,
      { type: QueryTypes.SELECT, replacements: { id: req.params.id, userId: req.user.id } },
    );
    if (!rows[0]) return failure(res, HTTP_STATUS.NOT_FOUND, "Customer address not found.");
    return success(res, HTTP_STATUS.OK, "Customer address deleted.", {});
  } catch (error) {
    return next(error);
  }
});

async function loadCustomerOrder(orderId, userId) {
  const orders = await sequelize.query(`
    SELECT order_row.id, order_row.order_number, order_row.status,
           order_row.fulfillment_type, order_row.payment_status, order_row.payment_method,
           order_row.subtotal, order_row.discount_amount, order_row.tax_amount,
           order_row.delivery_charge, order_row.delivery_discount_amount, order_row.total_amount, order_row.amount_due,
           order_row.delivery_address_snapshot, order_row.payment_details, order_row.scheduled_at, order_row.created_at, order_row.updated_at,
           proof.transaction_reference,
           COALESCE(
             jsonb_agg(jsonb_build_object(
               'menuItemId', line.menu_item_id,
               'name', line.name_snapshot,
               'price', line.unit_price_snapshot,
               'quantity', line.quantity,
               'subtotal', line.line_subtotal,
               'tax', line.line_tax,
               'total', line.line_total
             ) ORDER BY line.id) FILTER (WHERE line.id IS NOT NULL),
             '[]'::jsonb
           ) AS items
      FROM orders order_row
      LEFT JOIN order_items line ON line.order_id = order_row.id
      LEFT JOIN LATERAL (
        SELECT transaction_reference FROM customer_payment_proofs
         WHERE order_id = order_row.id
         ORDER BY submitted_at DESC, id DESC LIMIT 1
      ) proof ON true
     WHERE order_row.id = :orderId
       AND order_row.customer_user_id = :userId
     GROUP BY order_row.id, proof.transaction_reference
  `, {
    type: QueryTypes.SELECT,
    replacements: { orderId, userId },
  });
  return orders[0] || null;
}

function publicOrder(order) {
  if (!order) return null;
  return {
    id: String(order.id),
    orderNumber: order.order_number,
    orderStatus: order.status,
    fulfillmentType: order.fulfillment_type,
    paymentStatus: order.payment_status,
    paymentMethod: order.payment_method,
    subtotal: Number(order.subtotal),
    discountAmount: Number(order.discount_amount),
    taxAmount: Number(order.tax_amount),
    deliveryCharge: Number(order.delivery_charge),
    deliveryDiscountAmount: Number(order.delivery_discount_amount || 0),
    welcomeOffer: order.payment_details?.welcomeCampaignId
      ? {
          id: String(order.payment_details.welcomeCampaignId),
          name: order.payment_details.welcomeCampaignName || "Welcome offer",
        }
      : null,
    totalAmount: Number(order.total_amount),
    amountDue: Number(order.amount_due),
    deliveryAddress: order.delivery_address_snapshot,
    scheduledAt: order.scheduled_at,
    transactionReference: order.transaction_reference,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    items: order.items,
  };
}

router.get("/orders", async (req, res, next) => {
  try {
    const rows = await sequelize.query(
      "SELECT id FROM orders WHERE customer_user_id = :userId ORDER BY created_at DESC LIMIT 100",
      { type: QueryTypes.SELECT, replacements: { userId: req.user.id } },
    );
    const orders = await Promise.all(rows.map((row) => loadCustomerOrder(row.id, req.user.id)));
    return success(res, HTTP_STATUS.OK, "Customer orders retrieved.", {
      orders: orders.filter(Boolean).map(publicOrder),
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/orders/:id", validate(customerOrderIdSchema, "params"), async (req, res, next) => {
  try {
    const order = await loadCustomerOrder(req.params.id, req.user.id);
    if (!order) return failure(res, HTTP_STATUS.NOT_FOUND, "Customer order not found.");
    return success(res, HTTP_STATUS.OK, "Customer order retrieved.", { order: publicOrder(order) });
  } catch (error) {
    return next(error);
  }
});

router.post("/orders", validate(customerOrderSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const settings = await getCustomerOrderingSettings(transaction);
    if (!settings.enabled) {
      throw Object.assign(new Error("Online ordering is not available right now."), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
    }
    if (body.fulfillmentType === "pickup" && !settings.pickupEnabled) {
      throw Object.assign(new Error("Pickup ordering is not available right now."), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
    }
    if (body.fulfillmentType === "delivery" &&
        (!settings.deliveryEnabled || settings.deliveryRadiusKm <= 0)) {
      throw Object.assign(new Error("Delivery ordering is not available right now."), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
    }
    if (body.paymentMethod === "pay_at_restaurant" &&
        (!body.fulfillmentType || !settings.paymentMethods.payAtRestaurant)) {
      throw Object.assign(new Error("Pay at restaurant is not currently available."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (body.paymentMethod === "cash_on_delivery" && !settings.paymentMethods.cashOnDelivery) {
      throw Object.assign(new Error("Cash on delivery is not currently available."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (body.paymentMethod === "upi" &&
        (!settings.paymentMethods.upi || (!settings.upi.id && !settings.upi.qrImageUrl))) {
      throw Object.assign(new Error("UPI payment is not currently configured."), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
    }

    const requestHash = crypto.createHash("sha256")
      .update(JSON.stringify({
        userId: String(req.user.id),
        fulfillmentType: body.fulfillmentType,
        paymentMethod: body.paymentMethod,
        addressId: body.addressId || null,
        deliveryInstructions: body.deliveryInstructions || "",
        scheduledAt: body.scheduledAt || null,
        campaignCode: body.campaignCode || null,
        welcomeCampaignId: body.welcomeCampaignId || null,
        items: body.items,
      }))
      .digest("hex");
    await sequelize.query(
      "SELECT pg_advisory_xact_lock(hashtext(:lockKey))",
      {
        replacements: { lockKey: `${req.user.id}:${body.idempotencyKey}` },
        transaction,
      },
    );
    const prior = await sequelize.query(`
      SELECT id, request_hash FROM orders
       WHERE customer_user_id = :userId AND idempotency_key = :key
    `, {
      type: QueryTypes.SELECT,
      replacements: { userId: req.user.id, key: body.idempotencyKey },
      transaction,
    });
    if (prior[0]) {
      if (prior[0].request_hash !== requestHash) {
        throw Object.assign(new Error("This checkout key was already used for a different order."), { status: HTTP_STATUS.CONFLICT });
      }
      const existing = await loadCustomerOrder(prior[0].id, req.user.id);
      await transaction.commit();
      return success(res, HTTP_STATUS.OK, "Existing order retrieved.", { order: publicOrder(existing) });
    }

    let address = null;
    if (body.fulfillmentType === "delivery") {
      const addressRows = await sequelize.query(`
        SELECT id, label, recipient_name, phone_number, address_line_1, address_line_2,
               city, state, postal_code, latitude, longitude
          FROM customer_addresses
         WHERE id = :addressId AND user_id = :userId
      `, {
        type: QueryTypes.SELECT,
        replacements: { addressId: body.addressId, userId: req.user.id },
        transaction,
      });
      if (!addressRows[0]) {
        throw Object.assign(new Error("The selected delivery address was not found."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      address = addressRows[0];
      address.delivery_instructions = body.deliveryInstructions || "";
    }

    const itemIds = [...new Set(body.items.map((item) => String(item.menuItemId)))];
    const catalog = await sequelize.query(`
      SELECT item.id, item.name, item.price, item.tax_percent, item.category_id,
             item.metadata, category.name AS category_name
        FROM menu_items item
        JOIN categories category ON category.id = item.category_id
       WHERE item.id IN (:itemIds)
         AND item.is_active = true
         AND category.category_type = 'menu'
         AND category.is_active = true
       FOR SHARE OF item, category
    `, {
      type: QueryTypes.SELECT,
      replacements: { itemIds },
      transaction,
    });
    const catalogById = new Map(catalog.map((item) => [String(item.id), item]));
    if (catalogById.size !== itemIds.length) {
      throw Object.assign(new Error("One or more menu items are no longer available."), { status: HTTP_STATUS.CONFLICT });
    }
    const normalizedItems = body.items.map((item) => {
      const catalogItem = catalogById.get(String(item.menuItemId));
      return {
        menuItemId: String(catalogItem.id),
        name: catalogItem.name,
        price: Number(catalogItem.price),
        taxPercent: settings.taxRate,
        quantity: item.quantity,
        categoryId: String(catalogItem.category_id),
      };
    });
    const subtotal = Math.round(normalizedItems.reduce((sum, item) => sum + item.price * item.quantity, 0) * 100) / 100;
    if (subtotal < settings.minimumOrder) {
      throw Object.assign(new Error(`The minimum order amount is ₹${settings.minimumOrder.toFixed(2)}.`), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const { branchId } = await chooseFulfillmentBranch({
      settings,
      fulfillmentType: body.fulfillmentType,
      address,
      items: normalizedItems,
      transaction,
    });
    let branchDeliveryCharge = settings.deliveryCharge;
    if (body.fulfillmentType === "delivery") {
      const [branchDeliveryConfig] = await sequelize.query(`
        SELECT delivery_charge, free_delivery_minimum
          FROM branches
         WHERE id = :branchId
      `, {
        type: QueryTypes.SELECT,
        replacements: { branchId },
        transaction,
      });
      if (branchDeliveryConfig) {
        branchDeliveryCharge = subtotal >= Number(branchDeliveryConfig.free_delivery_minimum || 0)
          ? 0
          : Number(branchDeliveryConfig.delivery_charge || 0);
      }
    }
    const generalDiscountAmount = Math.round(subtotal * settings.discountPercent) / 100;
    const deliveryFee = body.fulfillmentType === "delivery" ? branchDeliveryCharge : 0;
    let campaign = null;
    let campaignDiscountAmount = 0;
    let campaignIdempotencyKey = null;
    if (body.campaignCode) {
      campaign = await findCampaignByCode(body.campaignCode, transaction, true);
      if (!campaign) {
        throw Object.assign(new Error("Offer code was not found."), { status: HTTP_STATUS.NOT_FOUND });
      }
      if (campaign.configuration?.automaticApplication === true) {
        throw Object.assign(new Error("This welcome offer is applied automatically and does not require a code."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      const customerContext = await getCustomerCampaignContext(req.user.id, transaction);
      const collectedRows = await sequelize.query(`
        SELECT id FROM campaign_customer_collections
         WHERE campaign_id = :campaignId AND customer_id = :customerId
      `, {
        type: QueryTypes.SELECT,
        replacements: { campaignId: campaign.id, customerId: req.user.id },
        transaction,
      });
      const eligibility = evaluateCampaign(campaign, {
        ...customerContext,
        isCollected: collectedRows.length > 0,
        scheduledAt: body.scheduledAt,
        fulfillmentType: body.fulfillmentType,
        branchId,
        items: normalizedItems,
        subtotal,
      });
      if (!eligibility.eligible) {
        throw Object.assign(new Error(eligibility.reason), { status: HTTP_STATUS.BAD_REQUEST });
      }
      campaignIdempotencyKey = crypto.createHash("sha256")
        .update(`${req.user.id}:${campaign.id}:${body.idempotencyKey}`)
        .digest("hex");
      campaignDiscountAmount = await reserveCampaignRedemption({
        campaign,
        customerId: req.user.id,
        orderId: null,
        idempotencyKey: campaignIdempotencyKey,
        discountAmount: eligibility.configuration.allowWithGeneralDiscount
          ? Math.min(subtotal, generalDiscountAmount + eligibility.discountAmount)
          : eligibility.discountAmount,
        transaction,
      });
    }
    let discountAmount = campaign ? campaignDiscountAmount : generalDiscountAmount;
    let deliveryDiscountAmount = 0;
    let welcomeSubtotalDiscountAmount = 0;
    let welcomeCampaign = null;
    let welcomeCampaignIdempotencyKey = null;
    let welcomeOfferIdentityHash = null;
    if (body.fulfillmentType === "delivery") {
      const welcomeEligibility = await getAutomaticWelcomeOfferEligibility({
        customerId: req.user.id,
        fulfillmentType: body.fulfillmentType,
        branchId,
        items: normalizedItems,
        subtotal,
        deliveryFee,
        scheduledAt: body.scheduledAt,
        transaction,
      });
      const availableOffers = welcomeEligibility.offers.filter((offer) => offer.eligible);
      welcomeCampaign = body.welcomeCampaignId
        ? availableOffers.find((offer) => String(offer.campaign.id) === String(body.welcomeCampaignId))?.campaign || null
        : availableOffers.find((offer) =>
          !campaign || (
            offer.configuration.allowWithOtherCampaign &&
            campaign.configuration.allowWithOtherCampaign
          ))?.campaign || null;
      if (body.welcomeCampaignId && !welcomeCampaign) {
        throw Object.assign(new Error(welcomeEligibility.reason || "The selected welcome offer is no longer eligible."), { status: HTTP_STATUS.CONFLICT });
      }
      if (welcomeCampaign && campaign && (
        !welcomeCampaign.configuration.allowWithOtherCampaign ||
        !campaign.configuration.allowWithOtherCampaign
      )) {
        throw Object.assign(new Error("This welcome offer cannot be combined with another campaign."), { status: HTTP_STATUS.CONFLICT });
      }
      if (welcomeCampaign) {
        const offerConfig = welcomeCampaign.configuration;
        const eligibility = evaluateCampaign(welcomeCampaign, {
          ...welcomeEligibility.context,
          identityVerified: true,
          fulfillmentType: body.fulfillmentType,
          branchId,
          items: normalizedItems,
          subtotal,
          deliveryFee,
          scheduledAt: body.scheduledAt,
          isCollected: false,
        });
        if (!eligibility.eligible) {
          throw Object.assign(new Error(eligibility.reason), { status: HTTP_STATUS.CONFLICT });
        }
        welcomeOfferIdentityHash = welcomeEligibility.identityHash;
        welcomeCampaignIdempotencyKey = crypto.createHash("sha256")
          .update(`${req.user.id}:${welcomeCampaign.id}:${body.idempotencyKey}:welcome`)
          .digest("hex");
        if (offerConfig.discountTarget === "delivery_fee") {
          deliveryDiscountAmount = Math.max(0, Math.min(
            deliveryFee - (campaign?.configuration?.discountTarget === "delivery_fee" ? campaignDiscountAmount : 0),
            eligibility.discountAmount,
          ));
        } else {
          const availableSubtotal = Math.max(0, subtotal - (campaign ? discountAmount : 0));
          welcomeSubtotalDiscountAmount = Math.min(availableSubtotal, eligibility.discountAmount);
        }
        if (welcomeSubtotalDiscountAmount > 0 && !campaign) {
          discountAmount = offerConfig.allowWithGeneralDiscount
            ? Math.min(subtotal, discountAmount + welcomeSubtotalDiscountAmount)
            : welcomeSubtotalDiscountAmount;
        } else if (welcomeSubtotalDiscountAmount > 0 && campaign) {
          discountAmount = Math.min(subtotal, discountAmount + welcomeSubtotalDiscountAmount);
        }
        deliveryDiscountAmount = await reserveCampaignRedemption({
          campaign: welcomeCampaign,
          customerId: req.user.id,
          orderId: null,
          idempotencyKey: welcomeCampaignIdempotencyKey,
          discountAmount: offerConfig.discountTarget === "delivery_fee"
            ? deliveryDiscountAmount
            : welcomeSubtotalDiscountAmount,
          identityHash: welcomeOfferIdentityHash,
          transaction,
        });
        if (offerConfig.discountTarget !== "delivery_fee") deliveryDiscountAmount = 0;
      }
    } else if (body.welcomeCampaignId) {
      throw Object.assign(new Error("First-delivery welcome offers can only be used on delivery orders."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const taxAmount = Math.round((subtotal - discountAmount) * settings.taxRate) / 100;
    const total = Math.round((subtotal - discountAmount + taxAmount + deliveryFee - deliveryDiscountAmount) * 100) / 100;
    const branch = await lockCustomerOrderBranch(branchId, transaction);
    if (!branch) {
      throw Object.assign(new Error("The selected pickup location is no longer available."), {
        status: HTTP_STATUS.CONFLICT,
      });
    }

    const paymentStatus = body.paymentMethod === "upi" ? "PENDING" : "PENDING";
    const paymentDetails = {
      source: "customer_app",
      paymentMethod: body.paymentMethod,
      fulfillmentType: body.fulfillmentType,
      paymentStatus,
      taxRate: settings.taxRate,
      discountPercent: campaign || welcomeCampaign ? null : settings.discountPercent,
      ...(campaign ? {
        campaignId: String(campaign.id),
        campaignCode: campaign.code,
      } : {}),
      ...(welcomeCampaign ? {
        welcomeCampaignId: String(welcomeCampaign.id),
        welcomeCampaignCode: welcomeCampaign.code,
        welcomeCampaignName: welcomeCampaign.name,
        deliveryDiscountAmount,
      } : {}),
      ...(body.scheduledAt ? { scheduledAt: body.scheduledAt } : {}),
    };
    const orderRows = await sequelize.query(`
      INSERT INTO orders(
        branch_id, order_number, order_type, status, customer_name, subtotal,
        discount_amount, tax_amount, total_amount, amount_paid, amount_due, business_date,
        idempotency_key, request_hash, created_by, customer_user_id,
        fulfillment_type, payment_status, payment_method, delivery_charge, delivery_discount_amount, scheduled_at,
        delivery_address_snapshot, payment_details
      ) VALUES (
        :branchId, :orderNumber, 'takeaway', 'PENDING', :customerName, :subtotal,
        :discountAmount, :taxAmount, :total, 0, :total, :businessDate,
        :idempotencyKey, :requestHash, :userId, :userId,
        :fulfillmentType, :paymentStatus, :paymentMethod, :deliveryCharge, :deliveryDiscountAmount, :scheduledAt,
        CAST(:addressSnapshot AS jsonb), CAST(:paymentDetails AS jsonb)
      )
      RETURNING id
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        branchId,
        orderNumber: `WEB-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        customerName: [req.user.first_name, req.user.last_name].filter(Boolean).join(" "),
        subtotal,
        discountAmount,
        taxAmount,
        total,
        businessDate: branch.business_date,
        idempotencyKey: body.idempotencyKey,
        requestHash,
        userId: req.user.id,
        fulfillmentType: body.fulfillmentType,
        paymentStatus,
        paymentMethod: body.paymentMethod,
        deliveryCharge,
        deliveryDiscountAmount,
        scheduledAt: body.scheduledAt || null,
        addressSnapshot: JSON.stringify(address || {}),
        paymentDetails: JSON.stringify(paymentDetails),
      },
      transaction,
    });
    const orderId = orderRows[0].id;
    if (campaign) {
      await attachCampaignRedemptionToOrder(
        req.user.id,
        campaignIdempotencyKey,
        orderId,
        transaction,
      );
    }
    if (welcomeCampaign) {
      await attachCampaignRedemptionToOrder(
        req.user.id,
        welcomeCampaignIdempotencyKey,
        orderId,
        transaction,
      );
    }
    for (const item of normalizedItems) {
      const lineSubtotal = Math.round(item.price * item.quantity * 100) / 100;
      const lineTax = Math.round(lineSubtotal * settings.taxRate) / 100;
      await sequelize.query(`
        INSERT INTO order_items(
          order_id, branch_id, menu_item_id, name_snapshot, unit_price_snapshot,
          quantity, tax_percent_snapshot, line_subtotal, line_tax, line_total,
          metadata
        ) VALUES (
          :orderId, :branchId, :menuItemId, :name, :price,
          :quantity, :taxRate, :subtotal, :tax, :lineTotal,
          CAST(:metadata AS jsonb)
        )
      `, {
        replacements: {
          orderId,
          branchId,
          menuItemId: item.menuItemId,
          name: item.name,
          price: item.price,
          quantity: item.quantity,
          taxRate: settings.taxRate,
          subtotal: lineSubtotal,
          tax: lineTax,
          lineTotal: lineSubtotal + lineTax,
          metadata: JSON.stringify({ categoryId: item.categoryId }),
        },
        transaction,
      });
    }
    await sequelize.query(
      "DELETE FROM customer_cart_items WHERE user_id = :userId",
      { replacements: { userId: req.user.id }, transaction },
    );
    await sequelize.query(`
      INSERT INTO audit_logs(branch_id, actor_user_id, entity_type, entity_id, action, changes)
      VALUES(:branchId, :userId, 'customer_order', :orderId, 'customer_order_created', CAST(:changes AS jsonb))
    `, {
      replacements: {
        branchId,
        userId: req.user.id,
        orderId,
        changes: JSON.stringify({
          status: "PENDING",
          fulfillment_type: body.fulfillmentType,
          payment_method: body.paymentMethod,
          total_amount: total,
        }),
      },
      transaction,
    });
    await transaction.commit();
    const order = await loadCustomerOrder(orderId, req.user.id);
    await publishRecordAction({
      req,
      module: "orders",
      moduleLabel: "Customer order",
      entityLabel: "customer order",
      action: "created",
      record: { id: orderId, branch_id: branchId, order_number: order.order_number },
      actionUrl: "/admin/customer-orders",
      details: { order_number: order.order_number, total_amount: total },
    });
    await publishCustomerOrderNotification({
      userId: req.user.id,
      branchId,
      orderId,
      orderNumber: order.order_number,
      orderStatus: "PENDING",
      paymentStatus,
    });
    return success(res, HTTP_STATUS.CREATED, "Customer order created.", { order: publicOrder(order) });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.post("/orders/:id/payment-proof", validate(customerOrderIdSchema, "params"), validate(customerPaymentProofSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const orderRows = await sequelize.query(`
      SELECT id, branch_id, order_number, payment_method, payment_status, status
        FROM orders
       WHERE id = :id AND customer_user_id = :userId
       FOR UPDATE
    `, {
      type: QueryTypes.SELECT,
      replacements: { id: req.params.id, userId: req.user.id },
      transaction,
    });
    const order = orderRows[0];
    if (!order) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Customer order not found.");
    }
    if (order.payment_method !== "upi" || order.status === "CANCELLED" ||
        !["PENDING", "FAILED"].includes(order.payment_status)) {
      throw Object.assign(new Error("A UPI payment proof cannot be submitted for this order."), { status: HTTP_STATUS.CONFLICT });
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body.imageBase64)) {
      throw Object.assign(new Error("The payment screenshot is not valid base64 data."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const proof = Buffer.from(body.imageBase64, "base64");
    if (!proof.length || proof.length > 5 * 1024 * 1024) {
      throw Object.assign(new Error("The payment screenshot must be smaller than 5 MB."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const validSignature = body.contentType === "image/jpeg"
      ? proof.length >= 3 && proof[0] === 0xff && proof[1] === 0xd8 && proof[2] === 0xff
      : body.contentType === "image/png"
        ? proof.length >= 8 && proof.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : proof.length >= 12 && proof.toString("ascii", 0, 4) === "RIFF" &&
          proof.toString("ascii", 8, 12) === "WEBP";
    if (!validSignature) {
      throw Object.assign(new Error("The uploaded file does not match the selected image type."), { status: HTTP_STATUS.BAD_REQUEST });
    }
    await sequelize.query(`
      INSERT INTO customer_payment_proofs(
        order_id, transaction_reference, content_type, proof, submitted_by, status
      ) VALUES ($1, $2, $3, $4, $5, 'PENDING_VERIFICATION')
    `, {
      bind: [order.id, body.transactionReference || null, body.contentType, proof, req.user.id],
      transaction,
    });
    await sequelize.query(`
      UPDATE orders
         SET payment_status = 'PENDING_VERIFICATION',
             payment_details = jsonb_set(
               COALESCE(payment_details, '{}'::jsonb),
               '{paymentStatus}',
               '"PENDING_VERIFICATION"'::jsonb,
               true
             ),
             updated_at = now()
       WHERE id = :id
    `, { replacements: { id: order.id }, transaction });
    await transaction.commit();
    await publishCustomerOrderNotification({
      userId: req.user.id,
      branchId: order.branch_id,
      orderId: order.id,
      orderNumber: order.order_number,
      orderStatus: order.status,
      paymentStatus: "PENDING_VERIFICATION",
    });
    return success(res, HTTP_STATUS.CREATED, "Payment proof submitted for verification.", {
      orderId: String(order.id),
      paymentStatus: "PENDING_VERIFICATION",
    });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.post("/orders/:id/cancel", validate(customerOrderIdSchema, "params"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const orders = await sequelize.query(`
      SELECT id, branch_id, order_number, status, payment_status
        FROM orders
       WHERE id = :id
         AND customer_user_id = :userId
       FOR UPDATE
    `, {
      type: QueryTypes.SELECT,
      replacements: { id: req.params.id, userId: req.user.id },
      transaction,
    });
    const order = orders[0];
    if (!order) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Customer order not found.");
    }
    if (order.status !== "PENDING" || !["PENDING", "FAILED"].includes(order.payment_status)) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.CONFLICT, "Only pending orders without a payment awaiting verification can be cancelled in the app.");
    }
    await sequelize.query(`
      UPDATE orders
         SET status = 'CANCELLED', cancelled_at = now(), updated_at = now()
       WHERE id = :id
    `, {
      replacements: { id: order.id },
      transaction,
    });
    await sequelize.query(`
      INSERT INTO audit_logs(branch_id, actor_user_id, entity_type, entity_id, action, changes)
      VALUES(:branchId, :userId, 'customer_order', :orderId, 'customer_order_cancelled', CAST(:changes AS jsonb))
    `, {
      replacements: {
        branchId: order.branch_id,
        userId: req.user.id,
        orderId: order.id,
        changes: JSON.stringify({ status: { from: order.status, to: "CANCELLED" } }),
      },
      transaction,
    });
    await releaseCampaignRedemptionsForOrder(order.id, transaction);
    await transaction.commit();
    await publishCustomerOrderNotification({
      userId: req.user.id,
      branchId: order.branch_id,
      orderId: order.id,
      orderNumber: order.order_number,
      orderStatus: "CANCELLED",
      paymentStatus: order.payment_status,
    });
    return success(res, HTTP_STATUS.OK, "Customer order cancelled.", {});
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

export default router;
