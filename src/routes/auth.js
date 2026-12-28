import { Router } from "express";
import { validate } from "../middlewares/validate.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { loginSchema, refreshSchema, registerSchema } from "../validators/auth.js";
import { login, refresh, register, logout, forgotPassword, getUsers, getUser, updateUser } from "../controllers/auth.js";
import { customerRegistrationSchema } from "../validators/customerOrdering.js";
import { registerCustomer } from "../controllers/customerAuth.js";

const router = Router();
router.post("/login", validate(loginSchema), login);
router.post("/refresh", validate(refreshSchema), refresh);
router.post("/register", validate(registerSchema), register);
router.post("/customer/register", validate(customerRegistrationSchema), registerCustomer);
router.post("/logout", authenticate, logout);
router.post("/forgot-password", forgotPassword);
router.get("/getAllUsers", authenticate, requireRoles("Admin","Manager"), getUsers);
router.get("/getUserById/:id", authenticate, requireRoles("Admin","Manager"), getUser);
router.put("/updateUser/:id", authenticate, requireRoles("Admin","Manager"), updateUser);
router.put("/updateRole/:id", authenticate, requireRoles("Admin"), async (req, res, next) => {
  req.body = { role: req.body.role };
  return updateUser(req, res, next);
});
export default router;
