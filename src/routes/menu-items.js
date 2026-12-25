import { Router } from "express";
import { Category, MenuItem, StockItem } from "../models/index.js";
import { createCrudController } from "../controllers/crud.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { publishRecordAction } from "../services/notificationService.js";
import { validate } from "../middlewares/validate.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { success } from "../utils/response.js";
import { sequelize } from "../config/database.js";
import { menuItemGroupBodySchema } from "../validators/menuItems.js";
import { requireAuthorizedBranch, requireStockItemBranch } from "../services/stockItemBranches.js";

const router = Router();
const allowedFields = ["branch_id","category_id","parent_id","name","description","sku","price","tax_percent","is_active","metadata"];
const menuItemAction = (action) => ({ record, req, changedFields }) => publishRecordAction({
  req,
  module: "menu",
  moduleLabel: "Menu item",
  entityLabel: "menu item",
  action,
  record,
  actionUrl: "/admin/production",
  details: changedFields ? { changed_fields: changedFields } : {},
});
const crud = createCrudController(MenuItem, "Menu item", allowedFields, allowedFields, {
  afterCreate: menuItemAction("created"),
  afterUpdate: menuItemAction("updated"),
  afterDelete: ({ record, req, softDeleted }) => publishRecordAction({
    req,
    module: "menu",
    moduleLabel: "Menu item",
    entityLabel: "menu item",
    action: softDeleted ? "archived" : "deleted",
    record,
    actionUrl: "/admin/production",
  }),
});
router.get("/getAllMenuItems", authenticate, requireRoles("Admin","Manager","Employee","Cashier"), crud.list);
router.get("/getMenuItemById/:id", authenticate, requireRoles("Admin","Manager","Employee","Cashier"), crud.getById);
router.post("/createMenuItem", authenticate, requireRoles("Admin","Manager"), validate(menuItemGroupBodySchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const {
      branch_id,
      category_id,
      name,
      description,
      image_url,
      display_order,
      is_vegetarian,
      price,
      fulfillment_type,
      stock_item_id,
      variants,
    } = req.body;
    const category = await Category.findOne({
      where: { id: category_id, category_type: "menu", is_active: true },
      transaction,
    });
    if (!category) {
      throw Object.assign(new Error("Active menu category not found."), { status: HTTP_STATUS.NOT_FOUND });
    }
    if (branch_id != null) await requireAuthorizedBranch(req.user, branch_id, transaction);

    const stockItemIds = variants
      .filter((variant) => variant.fulfillment_type === "stock")
      .map((variant) => variant.stock_item_id);
    if (variants.length === 0 && fulfillment_type === "stock") stockItemIds.push(stock_item_id);
    for (const stockItemId of stockItemIds) {
      const stockItem = await StockItem.findByPk(stockItemId, { transaction });
      if (!stockItem || !stockItem.is_active) {
        throw Object.assign(new Error("An active stock item is required for each stock-backed menu item or variant."), { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (branch_id != null) {
        await requireStockItemBranch(stockItem.id, branch_id, transaction);
      } else {
        throw Object.assign(new Error("A branch is required when a menu item uses stock."), { status: HTTP_STATUS.BAD_REQUEST });
      }
    }

    if (variants.length === 0) {
      const item = await MenuItem.create({
        branch_id: branch_id ?? null,
        category_id,
        name,
        description,
        price,
        tax_percent: 0,
        is_active: true,
        metadata: {
          recordType: "item",
          category: category.name,
          displayOrder: display_order,
          isVegetarian: is_vegetarian,
          imageUrl: image_url,
          fulfillmentType: fulfillment_type,
          stockItemId: stock_item_id == null ? null : String(stock_item_id),
        },
      }, { transaction });
      await transaction.commit();
      await menuItemAction("created")({
        record: item,
        req,
        changedFields: ["name", "category_id", "description", "price", "metadata"],
      });
      return success(res, HTTP_STATUS.CREATED, "Menu item created.", {
        group: null,
        variants: [item.toJSON()],
      });
    }

    const group = await MenuItem.create({
      branch_id: branch_id ?? null,
      category_id,
      name,
      description,
      price: 0,
      tax_percent: 0,
      is_active: true,
      metadata: {
        recordType: "group",
        displayOrder: display_order,
        isVegetarian: is_vegetarian,
        imageUrl: image_url,
      },
    }, { transaction });
    const groupDetails = {
      id: String(group.id),
      name,
      categoryId: String(category_id),
      category: category.name,
      displayOrder: display_order,
      isVegetarian: is_vegetarian,
      description,
      imageUrl: image_url,
    };
    const variantItems = [];

    for (const variant of variants) {
      const itemName = variant.name === "Standard" ? name : `${name} - ${variant.name}`;
      const item = await MenuItem.create({
        branch_id: branch_id ?? null,
        category_id,
        parent_id: group.id,
        name: itemName,
        description,
        price: variant.price,
        tax_percent: 0,
        is_active: true,
        metadata: {
          recordType: "variant",
          variantName: variant.name,
          imageUrl: variant.image_url,
          fulfillmentType: variant.fulfillment_type,
          stockItemId: variant.stock_item_id == null ? null : String(variant.stock_item_id),
          group: groupDetails,
        },
      }, { transaction });
      variantItems.push(item);
    }

    await transaction.commit();
    await menuItemAction("created")({
      record: group,
      req,
      changedFields: ["name", "category_id", "description", "metadata"],
    });
    return success(res, HTTP_STATUS.CREATED, "Menu item group and variants created.", {
      group: group.toJSON(),
      variants: variantItems.map((item) => item.toJSON()),
    });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});
router.put("/updateMenuItem/:id", authenticate, requireRoles("Admin","Manager"), crud.update);
router.delete("/deleteMenuItem/:id", authenticate, requireRoles("Admin"), crud.remove);
router.get("/", authenticate, requireRoles("Admin","Manager","Employee","Cashier"), crud.list);
router.get("/:id", authenticate, requireRoles("Admin","Manager","Employee","Cashier"), crud.getById);
router.post("/", authenticate, requireRoles("Admin","Manager"), crud.create);
router.put("/:id", authenticate, requireRoles("Admin","Manager"), crud.update);
router.delete("/:id", authenticate, requireRoles("Admin"), crud.remove);
export default router;
