# SFH Nexus API Endpoints

All protected endpoints require `Authorization: Bearer <access token>`. Successful responses use `{ success, message, data }`.

| Method | Route | Description | Auth |
|---|---|---|---|
| GET | `/health` | Service health | Public |
| POST | `/api/auth/login` | Login with email/phone and password | Public |
| POST | `/api/auth/register` | Register user account | Public |
| POST | `/api/auth/logout` | Logout | Protected |
| POST | `/api/auth/forgot-password` | Request password reset | Public |
| GET | `/api/auth/getAllUsers` | List/search users | Admin/Manager |
| GET | `/api/auth/getUserById/:id` | Get user | Admin/Manager |
| PUT | `/api/auth/updateUser/:id` | Update user | Admin/Manager |
| PUT | `/api/auth/updateRole/:id` | Update user role | Admin |
| GET | `/api/categories/getAllCategories?category_type=stock` | List shared stock, menu, or expense categories by type | Public |
| POST | `/api/categories/createCategory` | Create a shared category (`category_type` and optional `image_url`) | Admin/Manager |
| PUT | `/api/categories/updateCategory/:id` | Update category details, including optional `image_url` | Admin/Manager |
| DELETE | `/api/categories/deleteCategory/:id` | Deactivate category | Admin |
| GET | `/api/menu-categories/getAllMenuCategories` | List menu categories | Public |
| POST | `/api/menu-categories/createMenuCategory` | Create menu category | Admin/Manager |
| PUT | `/api/menu-categories/updateMenuCategory/:id` | Update menu category | Admin/Manager |
| DELETE | `/api/menu-categories/deleteMenuCategory/:id` | Deactivate menu category | Admin |
| GET | `/api/menu-items/getAllMenuItems` | List menu items | Public |
| GET | `/api/menu-items/getMenuItemById/:id` | Get menu item | Public |
| POST | `/api/menu-items/createMenuItem` | Create a menu item with optional variants | Admin/Manager |
| PUT | `/api/menu-items/updateMenuItem/:id` | Update menu item | Admin/Manager |
| DELETE | `/api/menu-items/deleteMenuItem/:id` | Deactivate menu item | Admin |
| GET | `/api/inventory/getAllItems` | List stock items | Protected |
| GET | `/api/inventory/getItemById/:id` | Get stock item | Protected |
| POST | `/api/inventory/createItem` | Create stock item (optional `image_url`) | Admin/Manager |
| PUT | `/api/inventory/updateItem/:id` | Update stock item, including optional `image_url` | Admin/Manager |
| POST | `/api/inventory/items/:id/movements` | Receive, issue, or count stock; records a movement and updates on-hand balance | Admin/Manager |
| DELETE | `/api/inventory/deleteItem/:id` | Deactivate stock item | Admin |
| GET | `/api/inventory/units` | List units | Protected |
| POST | `/api/inventory/units` | Find or create a stock unit code used by inventory items | Admin/Manager |
| POST | `/api/inventory/addPurchase` | Create purchase | Admin/Manager |
| GET | `/api/inventory/getAllPurchases` | List purchases | Protected |
| GET | `/api/inventory/getPurchaseById/:id` | Get purchase | Protected |
| POST | `/api/inventory/purchases/:id/receive` | Receive purchase | Admin/Manager |
| POST | `/api/inventory/purchases/:id/cancel` | Cancel purchase | Admin/Manager |
| POST | `/api/inventory/addUsage` | Record stock usage | Admin/Manager |
| GET | `/api/inventory/getAllUsages` | List usage movements | Protected |
| GET | `/api/inventory/getUsageById/:id` | Get usage movement | Protected |
| PUT | `/api/inventory/updateUsage/:id` | Update usage reason | Admin/Manager |
| DELETE | `/api/inventory/deleteUsage/:id` | Delete usage record | Admin/Manager |
| GET | `/api/inventory/dashboard` | Inventory dashboard | Protected |
| GET | `/api/suppliers/getAllSuppliers` | List suppliers | Public |
| POST | `/api/suppliers/createSupplier` | Create supplier | Admin/Manager |
| GET | `/api/suppliers/getSupplierById/:id` | Get supplier | Public |
| PUT | `/api/suppliers/updateSupplier/:id` | Update supplier | Admin/Manager |
| DELETE | `/api/suppliers/deleteSupplier/:id` | Deactivate supplier | Admin |
| GET | `/api/notifications/vapid-public-key` | Get web-push public key | Public |
| POST | `/api/notifications/subscribe` | Subscribe device | Protected |
| GET | `/api/notifications` | List notifications | Protected |
| PATCH | `/api/notifications/:id/read` | Mark notification read | Protected |
| GET | `/orders/active?branch_id=:id` | List active orders for the selected branch | Protected |
| GET | `/orders/history?branch_id=:id` | List order history for the selected branch | Protected |
| POST | `/orders` | Create order | Admin/Manager/Employee |
| GET | `/staff` | Staff directory | Protected |
| GET | `/staff/roles` | List roles | Protected |
| GET | `/staff/drafts` | List the signed-in Admin's onboarding drafts (automatically deleted 60 days after last save) | Admin |
| POST | `/staff/drafts` | Save an onboarding draft | Admin |
| PUT | `/staff/drafts/:id` | Update an owned onboarding draft | Admin |
| DELETE | `/staff/drafts/:id` | Delete an owned onboarding draft | Admin |
| PUT | `/staff/:id/password` | Set a staff member's password (hashed; never returned) | Admin |
| POST | `/staff/attendance` | Record attendance | Admin/Manager |
| GET | `/staff/attendance` | List attendance | Protected |
| GET | `/reports/sales?branch_id=:id` | Sales report for the selected branch | Admin/Manager |
| GET | `/reports/inventory?branch_id=:id` | Inventory report for the selected branch | Admin/Manager |
| GET | `/settings` | Get settings | Protected |
| PUT | `/settings` | Update settings | Admin/Manager |
| GET | `/api/branches` | List active branches | Protected |
| POST | `/api/branches` | Create branch | Admin |
| GET | `/api/recipes?status=active\|archived\|all` | List recipes with menu items, versions, and ingredient details | Protected |
| POST | `/api/recipes` | Create a recipe with its first version and ingredients; compatible units are converted to each stock item's base unit | Admin/Manager |
| GET | `/api/production-days?branch_id=:id` | List production days for the selected branch | Protected |
| GET | `/api/production-days/availability?branch_id=:id&business_date=YYYY-MM-DD` | Get active daily menu, POS sales, production, and closing totals | Protected |
| POST | `/api/production-days` | Activate prepared recipe-backed menu items for the business date | Admin/Manager |
| GET | `/api/production-days/sales?branch_id=:id&from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&limit=25&payment_status=all` | List paginated bills for one branch and date range | Protected |
| GET | `/api/production-days/sales/:saleId?branch_id=:id` | Get bill details for one branch | Protected |
| POST | `/api/production-days/sales` | Complete a POS bill for active daily menu items | Admin/Manager/Employee/Cashier |
| POST | `/api/production-days/close` | Close the day from POS sales and unsold counts, deduct recipe ingredients, and calculate costs | Admin/Manager |
| POST | `/api/production-records` | Create production record | Admin/Manager |
| GET | `/api/expenses?branch_id=:id` | List expenses for the selected branch | Protected |
| POST | `/api/expenses` | Create expense | Admin/Manager |
| GET | `/api/cash-drawers?branch_id=:id` | List cash drawers for the selected branch | Protected |
| POST | `/api/cash-drawers/open` | Open cash drawer | Admin/Manager/Employee |
