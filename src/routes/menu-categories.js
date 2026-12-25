import { Router } from "express";
import { Category } from "../models/index.js";
import { createCrudController } from "../controllers/crud.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { publishRecordAction } from "../services/notificationService.js";
import { validate } from "../middlewares/validate.js";
import { categoryImageUrlBodySchema } from "../validators/categories.js";

const router = Router();
const allowedFields = ["branch_id","category_type","name","description","image_url","parent_id","sort_order","is_active"];
const allowedUpdateFields = ["name","description","image_url","parent_id","sort_order","is_active"];
const menuCategoryAction = (action) => ({ record, req, changedFields }) => publishRecordAction({
  req,
  module: "menu",
  moduleLabel: "Menu category",
  entityLabel: "category",
  action,
  record,
  actionUrl: "/admin/production",
  details: changedFields ? { changed_fields: changedFields } : {},
});
const base = createCrudController(Category, "Menu category", allowedFields, allowedUpdateFields, {
  afterCreate: menuCategoryAction("created"),
  afterUpdate: menuCategoryAction("updated"),
  afterDelete: ({ record, req, softDeleted }) => publishRecordAction({
    req,
    module: "menu",
    moduleLabel: "Menu category",
    entityLabel: "category",
    action: softDeleted ? "archived" : "deleted",
    record,
    actionUrl: "/admin/production",
  }),
});
router.get("/getAllMenuCategories", authenticate, requireRoles("Admin","Manager","Employee","Cashier"), async (req, res, next) => {
  req.query.category_type = "menu";
  return base.list(req, res, next);
});
router.post("/createMenuCategory", authenticate, requireRoles("Admin","Manager"), validate(categoryImageUrlBodySchema), async (req, res, next) => {
  req.body.category_type = "menu";
  req.body.branch_id = null;
  return base.create(req, res, next);
});
router.put("/updateMenuCategory/:id", authenticate, requireRoles("Admin","Manager"), validate(categoryImageUrlBodySchema), base.update);
router.delete("/deleteMenuCategory/:id", authenticate, requireRoles("Admin"), base.remove);
export default router;
