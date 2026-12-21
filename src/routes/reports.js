import { Router } from "express";
import { sequelize } from "../config/database.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { success } from "../utils/response.js";

const router = Router();
router.use(authenticate, requireRoles("Admin","Manager"));
router.get("/sales", async (req,res,next) => {
  try {
    const branchId = req.query.branch_id;
    if (!/^[1-9]\d*$/.test(String(branchId ?? ""))) throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const [rows] = await sequelize.query(`SELECT branch_id, COUNT(*)::int AS order_count, COALESCE(SUM(total_amount),0) AS sales
      FROM orders WHERE status='completed' AND branch_id = :branch GROUP BY branch_id`, { replacements: { branch: branchId } });
    return success(res,HTTP_STATUS.OK,"Sales report retrieved.",rows);
  } catch(error){ return next(error); }
});
router.get("/inventory", async (req,res,next) => {
  try {
    const branchId = req.query.branch_id;
    if (!/^[1-9]\d*$/.test(String(branchId ?? ""))) throw Object.assign(new Error("A valid branch_id is required."), { status: HTTP_STATUS.BAD_REQUEST });
    const [rows] = await sequelize.query(`SELECT branch_id, COUNT(*)::int AS item_count,
      COALESCE(SUM(available_balance),0) AS balance, COALESCE(SUM(available_balance*average_unit_cost),0) AS stock_value
      FROM stock_items WHERE is_active AND branch_id = :branch GROUP BY branch_id`, { replacements: { branch: branchId } });
    return success(res,HTTP_STATUS.OK,"Inventory report retrieved.",rows);
  } catch(error){ return next(error); }
});
export default router;
