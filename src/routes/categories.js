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
const actionUrlFor = (record) => record.category_type === "menu" ? "/admin/production" : "/admin/stock";
const publishCategoryAction = (action) => ({ record, req, changedFields }) => publishRecordAction({
  req,
  module: record.category_type === "menu" ? "menu" : "inventory",
  moduleLabel: record.category_type === "menu" ? "Menu category" : "Inventory category",
  entityLabel: "category",
  action,
  record,
  actionUrl: actionUrlFor(record),
  details: changedFields ? { changed_fields: changedFields } : {},
});
const crud = createCrudController(Category, "Category", allowedFields, allowedUpdateFields, {
  afterCreate: publishCategoryAction("created"),
  afterUpdate: publishCategoryAction("updated"),
  afterDelete: ({ record, req, softDeleted }) => publishRecordAction({
    req,
    module: record.category_type === "menu" ? "menu" : "inventory",
    moduleLabel: record.category_type === "menu" ? "Menu category" : "Inventory category",
    entityLabel: "category",
    action: softDeleted ? "archived" : "deleted",
    record,
    actionUrl: actionUrlFor(record),
  }),
});
router.get("/getAllCategories", crud.list);
router.get("/getCategoryById/:id", crud.getById);
router.post("/createCategory", authenticate, requireRoles("Admin","Manager"), validate(categoryImageUrlBodySchema), (req, res, next) => {
  if (req.body.category_type === "menu") req.body.branch_id = null;
  return crud.create(req, res, next);
});
router.put("/updateCategory/:id", authenticate, requireRoles("Admin","Manager"), validate(categoryImageUrlBodySchema), crud.update);
router.delete("/deleteCategory/:id", authenticate, requireRoles("Admin"), crud.remove);
export default router;
