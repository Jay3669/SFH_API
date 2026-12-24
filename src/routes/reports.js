import { Router } from "express";
import { sequelize } from "../config/database.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { success } from "../utils/response.js";
import { requireAuthorizedBranch } from "../services/stockItemBranches.js";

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
    const authorizedBranchId = await requireAuthorizedBranch(req.user, branchId);
    const [rows] = await sequelize.query(`SELECT :branch AS branch_id, COUNT(*)::int AS item_count,
      COALESCE(SUM(sib.available_balance),0) AS balance,
      COALESCE(SUM(sib.available_balance*sib.average_unit_cost),0) AS stock_value
      FROM stock_item_branches sib
      JOIN stock_items si ON si.id = sib.stock_item_id
      WHERE si.is_active AND sib.is_active AND sib.branch_id = :branch`,
    { replacements: { branch: authorizedBranchId } });
    return success(res,HTTP_STATUS.OK,"Inventory report retrieved.",rows);
  } catch(error){ return next(error); }
});
export default router;
