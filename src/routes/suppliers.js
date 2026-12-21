import { Router } from "express";
import { Supplier } from "../models/index.js";
import { createCrudController } from "../controllers/crud.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { publishRecordAction } from "../services/notificationService.js";

const router = Router();
const allowedFields = ["branch_id","name","contact_name","phone","email","address","tax_id","is_active"];
const supplierAction = (action) => ({ record, req, changedFields }) => publishRecordAction({
  req,
  module: "suppliers",
  moduleLabel: "Supplier",
  entityLabel: "supplier",
  action,
  record,
  actionUrl: "/admin/stock",
  details: changedFields ? { changed_fields: changedFields } : {},
});
const crud = createCrudController(Supplier, "Supplier", allowedFields, allowedFields, {
  afterCreate: supplierAction("created"),
  afterUpdate: supplierAction("updated"),
  afterDelete: ({ record, req, softDeleted }) => publishRecordAction({
    req,
    module: "suppliers",
    moduleLabel: "Supplier",
    entityLabel: "supplier",
    action: softDeleted ? "archived" : "deleted",
    record,
    actionUrl: "/admin/stock",
  }),
});
router.get("/getAllSuppliers", crud.list);
router.get("/getSupplierById/:id", crud.getById);
router.post("/createSupplier", authenticate, requireRoles("Admin","Manager"), crud.create);
router.put("/updateSupplier/:id", authenticate, requireRoles("Admin","Manager"), crud.update);
router.delete("/deleteSupplier/:id", authenticate, requireRoles("Admin"), crud.remove);
router.get("/", crud.list);
router.post("/", authenticate, requireRoles("Admin","Manager"), crud.create);
export default router;
