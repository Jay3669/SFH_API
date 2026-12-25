import { Router } from "express";
import { sequelize } from "../config/database.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { publishBusinessEvent } from "../services/notificationService.js";
import { customerOrderingSettingsSchema } from "../validators/customerOrdering.js";

const router = Router();
router.use(authenticate);
router.get("/", requireRoles("Admin","Manager","Employee","Cashier"), async (req,res,next) => {
  try {
    const [rows] = await sequelize.query("SELECT branch_id, key, value, version, updated_at FROM restaurant_settings ORDER BY key");
    return success(res,HTTP_STATUS.OK,"Settings retrieved.",rows);
  } catch(error){ return next(error); }
});
router.put("/", requireRoles("Admin","Manager"), async (req,res,next) => {
  try {
    if (req.body?.customerOrdering !== undefined) {
      const parsed = customerOrderingSettingsSchema.safeParse(req.body.customerOrdering);
      if (!parsed.success) {
        return failure(res, HTTP_STATUS.BAD_REQUEST, parsed.error.issues[0]?.message || "Customer ordering settings are invalid.");
      }
      req.body.customerOrdering = parsed.data;
    }
    const branchId = req.body?.branch_id || null;
    const entries = Object.entries(req.body || {}).filter(([key]) => key !== "branch_id");
    for (const [key,value] of entries) {
      await sequelize.query(`INSERT INTO restaurant_settings(branch_id,key,value,updated_by)
        VALUES(:branch,:key,:value,:user)
        ON CONFLICT(branch_id,key) DO UPDATE SET value=EXCLUDED.value, version=restaurant_settings.version+1, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        { replacements:{branch:branchId,key,value:JSON.stringify(value),user:req.user.id} });
    }
    if (entries.length) {
      const actor = [req.user.first_name, req.user.last_name].filter(Boolean).join(" ");
      await publishBusinessEvent({
        type: "restaurant_settings_updated",
        module: "administration",
        title: "Restaurant settings updated",
        body: `${actor || "An administrator"} updated ${entries.length} restaurant setting${entries.length === 1 ? "" : "s"}.`,
        branchId,
        actorUserId: req.user.id,
        actorName: actor,
        actionUrl: "/admin/settings",
        data: { updated_keys: entries.map(([key]) => key) },
        dedupeKey: `settings:${branchId || "global"}:${entries.map(([key]) => key).sort().join(",")}:${Date.now()}`,
      });
    }
    return success(res,HTTP_STATUS.OK,"Settings updated.",req.body);
  } catch(error){ return next(error); }
});
export default router;
