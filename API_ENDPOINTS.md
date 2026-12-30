# SFH Nexus API Endpoints

All protected endpoints require `Authorization: Bearer <access token>`. Successful responses use `{ success, message, data }`.

| Method | Route | Description | Auth |
|---|---|---|---|
| GET | `/health` | Service health | Public |
| POST | `/api/auth/login` | Login with email/phone and password; returns an access token and refresh token | Public |
| POST | `/api/auth/register` | Register user account | Public |
| POST | `/api/auth/customer/register` | Register a customer account and return access and refresh tokens | Public |
| POST | `/api/auth/refresh` | Exchange `{ "refreshToken": "..." }` for a new access and refresh token pair | Public |
| POST | `/api/auth/logout` | Logout | Protected |
| POST | `/api/auth/forgot-password` | Request password reset | Public |
| GET | `/api/auth/getAllUsers` | List/search users | Admin/Manager |
| GET | `/api/auth/getUserById/:id` | Get user | Admin/Manager |
| PUT | `/api/auth/updateUser/:id` | Update user | Admin/Manager |
| PUT | `/api/auth/updateRole/:id` | Update user role | Admin |
| GET | `/api/categories/getAllCategories?category_type=stock` | List shared stock, menu, or expense categories by type | Admin/Manager/Employee/Cashier |
| POST | `/api/categories/createCategory` | Create a shared category (`category_type` and optional `image_url`) | Admin/Manager |
| PUT | `/api/categories/updateCategory/:id` | Update category details, including optional `image_url` | Admin/Manager |
| DELETE | `/api/categories/deleteCategory/:id` | Deactivate category | Admin |
| GET | `/api/menu-categories/getAllMenuCategories` | List menu categories | Admin/Manager/Employee/Cashier |
| POST | `/api/menu-categories/createMenuCategory` | Create menu category | Admin/Manager |
| PUT | `/api/menu-categories/updateMenuCategory/:id` | Update menu category | Admin/Manager |
| DELETE | `/api/menu-categories/deleteMenuCategory/:id` | Deactivate menu category | Admin |
| GET | `/api/menu-items/getAllMenuItems` | List menu items | Admin/Manager/Employee/Cashier |
| GET | `/api/menu-items/getMenuItemById/:id` | Get menu item | Admin/Manager/Employee/Cashier |
| POST | `/api/menu-items/createMenuItem` | Create a menu item | Admin/Manager |
| PUT | `/api/menu-items/updateMenuItem/:id` | Update menu item | Admin/Manager |
| DELETE | `/api/menu-items/deleteMenuItem/:id` | Deactivate menu item | Admin |
| GET | `/api/inventory/getAllItems?branch_id=:id` | List stock items assigned to an authorized active branch (omitting `branch_id` lists items shared with any authorized branch) | Protected |
| GET | `/api/inventory/getItemById/:id` | Get stock item | Protected |
| GET | `/api/inventory/sku/preview/:categoryId` | Preview the next available SKU for a stock category or indicate that its initial SKU must be configured | Protected |
| POST | `/api/inventory/createItem` | Create stock item; accept `branch_ids` for multi-branch assignment or legacy `branch_id` for a single branch | Admin/Manager |
| PUT | `/api/inventory/updateItem/:id` | Update shared metadata, branch-specific balance/cost for `branch_id`, and synchronize assignments when `branch_ids` is supplied | Admin/Manager |
| POST | `/api/inventory/items/:id/movements` | Receive, issue, or count stock for an assigned branch (`branch_id` is optional for legacy single-branch clients); records a movement and updates on-hand balance | Admin/Manager |
| DELETE | `/api/inventory/deleteItem/:id` | Deactivate stock item | Admin |
| GET | `/api/inventory/units` | List units | Protected |
| POST | `/api/inventory/units` | Find or create a stock unit code used by inventory items | Admin/Manager |
| POST | `/api/inventory/addPurchase` | Create a purchase for an authorized branch; each stock item must be assigned there | Admin/Manager |
| GET | `/api/inventory/getAllPurchases` | List purchases | Protected |
| GET | `/api/inventory/getPurchaseById/:id` | Get purchase | Protected |
| POST | `/api/inventory/purchases/:id/receive` | Receive purchase into that branch's quantity and weighted-average cost | Admin/Manager |
| POST | `/api/inventory/purchases/:id/cancel` | Cancel draft purchase or reverse received branch stock when unconsumed; keeps reversal movements | Admin/Manager |
| POST | `/api/inventory/addUsage` | Record usage from the selected branch's quantity and record its average-cost snapshot | Admin/Manager |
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
| GET | `/api/customer/config` | Get sanitized customer ordering and payment configuration (no branch details) | Public |
| GET | `/api/customer/menu` | Get available customer menu items without branch identifiers | Public |
| POST | `/api/customer/location/detect` | Validate coordinates and reverse-geocode an address for an optional guest session | Public |
| POST | `/api/customer/location/validate` | Validate coordinate ranges | Public |
| GET | `/api/customer/location/search?q=:query` | Search for an address through the configured geocoding provider | Public |
| GET | `/api/customer/delivery/availability?latitude=:lat&longitude=:lng` | Check nearest eligible branch and delivery availability | Public |
| POST | `/api/customer/location/branches` | Return eligible branches ordered by distance | Public |
| POST | `/api/customer/delivery/branch-selection` | Select the nearest eligible branch | Public |
| GET | `/api/customer/home-banners` | Get the enabled default-banner setting and currently scheduled home campaigns | Public |
| GET | `/api/customer/home-banners/:id/image?variant=mobile` | Get a scheduled campaign's desktop image, or optional mobile image variant | Public |
| GET | `/api/home-banners/admin/list` | List home campaigns and default-banner state without image bytes | Admin |
| GET | `/api/home-banners/admin/:id/image?variant=mobile` | Preview a saved desktop or optional mobile campaign image | Admin |
| POST | `/api/home-banners/admin` | Create a festival, offer, weekend, or combo campaign with Base64 desktop artwork and optional mobile artwork | Admin |
| PUT | `/api/home-banners/admin/:id` | Edit campaign text, artwork, activation, ordering, and schedule | Admin |
| PUT | `/api/home-banners/admin/default` | Enable or hide the built-in home banner | Admin |
| DELETE | `/api/home-banners/admin/:id` | Delete a saved campaign | Admin |
| GET | `/api/customer/profile` | Get the signed-in customer's profile | Customer |
| PUT | `/api/customer/profile` | Update the signed-in customer's profile | Customer |
| GET | `/api/customer/cart` | Retrieve the signed-in customer's saved menu-item cart; cart items expire at midnight Asia/Kolkata time | Customer |
| PUT | `/api/customer/cart` | Replace the signed-in customer's saved cart (send an empty `items` array to clear it) | Customer |
| GET | `/api/customer/addresses` | List the signed-in customer's saved addresses | Customer |
| POST | `/api/customer/addresses` | Save a delivery address | Customer |
| GET | `/api/customer/addresses/:id` | Get an owned active delivery address | Customer |
| PUT | `/api/customer/addresses/:id` | Update an owned delivery address | Customer |
| PATCH | `/api/customer/addresses/:id/default` | Set an owned address as default | Customer |
| DELETE | `/api/customer/addresses/:id` | Delete an owned delivery address | Customer |
| GET | `/api/customer/orders` | List the signed-in customer's orders | Customer |
| GET | `/api/customer/orders/:id` | Get an owned customer order | Customer |
| POST | `/api/customer/orders` | Create an order with server-calculated pricing and internal branch routing; delivery orders accept optional `deliveryInstructions` (max 500 characters) | Customer |
| POST | `/api/customer/orders/:id/payment-proof` | Submit or resubmit a UPI payment screenshot for an owned order | Customer |
| POST | `/api/customer/orders/:id/cancel` | Cancel an unpaid pending order (not one with payment awaiting verification) | Customer |
| GET | `/api/customer-admin/orders` | List customer orders for authorized branches | Admin/Manager |
| GET | `/api/customer-admin/orders/:id/payment-proof` | View the latest payment proof for an authorized order | Admin/Manager |
| PATCH | `/api/customer-admin/orders/:id` | Update order or payment status and record an audit entry | Admin/Manager |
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
| GET | `/api/branches` | List active branches authorized for the signed-in user | Protected |
| POST | `/api/branches` | Create branch | Admin |
| GET | `/api/recipes?status=active\|archived\|all&branch_id=:id` | List recipes and ingredient state for the selected authorized branch (defaults to the first authorized branch) | Protected |
| POST | `/api/recipes` | Create a recipe with its first version and ingredients; compatible units are converted to each stock item's base unit | Admin/Manager |
| GET | `/api/production-days?branch_id=:id` | List production days for the selected branch | Protected |
| GET | `/api/production-days/availability?branch_id=:id&business_date=YYYY-MM-DD` | Get active daily menu, POS sales, production, and closing totals | Protected |
| POST | `/api/production-days` | Activate prepared recipe-backed menu items for the business date | Admin/Manager |
| GET | `/api/production-days/sales?branch_id=:id&from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&limit=25&payment_status=all` | List paginated bills for one branch and date range | Protected |
| GET | `/api/production-days/sales/:saleId?branch_id=:id` | Get bill details for one branch | Protected |
| POST | `/api/production-days/sales` | Complete a POS bill for active daily menu items | Admin/Manager/Employee/Cashier |
| POST | `/api/production-days/close` | Close the day from POS sales and unsold counts, deduct branch-specific recipe ingredient quantities/costs, and calculate production costs | Admin/Manager |
| POST | `/api/production-records` | Create production record | Admin/Manager |
| GET | `/api/expenses?branch_id=:id` | List expenses for the selected branch | Protected |
| POST | `/api/expenses` | Create expense | Admin/Manager |
| GET | `/api/cash-drawers?branch_id=:id` | List cash drawers for the selected branch | Protected |
| POST | `/api/cash-drawers/open` | Open cash drawer | Admin/Manager/Employee |

Category names are unique case-insensitively within their branch and `category_type`, so a stock category and a menu category may share a name.
Stock category creation requires an active branch authorized for the signed-in Admin or Manager; invalid or unauthorized branch IDs are rejected before database insertion.
Menu categories are global and shared across branches; menu items remain branch-specific.

Home banner image uploads accept JPEG, PNG, WebP, or GIF (including animated GIF) up to 5 MB per image. Campaign types include `new_offers`, `user_offers`, `festival`, `offer`, `weekend`, `combo`, and `custom`; custom campaigns must include a `customTypeLabel` (up to 48 characters). The built-in default hero is managed separately through `/api/home-banners/admin/default`. Campaign requests use JSON fields `title`, `campaignType`, `customTypeLabel`, `altText`, `displayOrder`, `isActive`, `startsAt`, `endsAt`, `contentType`, and `imageBase64`; `mobileContentType` and `mobileImageBase64` are optional. Send dates as ISO 8601 timestamps. The recommended desktop artwork is 1600 × 680 px; an optional mobile crop is recommended at 900 × 500 px and is used on narrow screens. The app preserves image proportions and cover-crops at the edges; keep important text and logos near the center safe area. Campaign start times are inclusive and end times exclusive. Omitting either date leaves that boundary open.

### Stock-item branch assignment contract

Create and update requests may provide `branch_ids: ["12", "18"]`. IDs must be unique, active, and authorized for the signed-in user. Create also accepts legacy `branch_id`; if `branch_ids` is absent, that branch becomes the sole assignment. If both are supplied, `branch_id` must be included in `branch_ids`. On create, legacy `available_balance` and `average_unit_cost` initialize only the `branch_id` (or first `branch_ids` entry); other branches start at zero. `reorder_level` remains shared item metadata.

On update, `branch_ids` replaces the assignment set; omitting it leaves assignments unchanged. `branch_id` selects the branch context for `available_balance` and `average_unit_cost` updates and must be an authorized active assignment. If omitted, the API derives the item's primary branch when authorized/assigned, otherwise the first authorized assigned branch. A branch assignment with a positive balance cannot be removed. Changing `branch_id` alone does not move an assignment.

For reads, `?branch_id=:id` selects the branch-specific state and filters to items assigned there. Without it, state is derived from the primary branch when visible, otherwise the first visible assigned branch. Responses include `branch_id` (selected state context), `primary_branch_id` (legacy primary), `branch_ids`, and `branches: [{ id, name, code, status, available_balance, average_unit_cost }]`; top-level `available_balance` and `average_unit_cost` match `branch_id`. `reorder_level` stays shared. Branch-scoped stock operations should send their selected `branch_id` where supported; the item must be actively assigned to that branch.

`GET /api/branches` returns only active authorized branches; clients do not need to filter inactive branches. The current backend schema has no organization entity or organization key, so authorization presently uses active user-branch role assignments; a global Admin is treated as authorized for every active branch. Organization-level isolation cannot be guaranteed until organization membership is represented in the backend schema.

New stock items receive a category-scoped SKU. Existing category sequences are backfilled from numeric SKU suffixes without changing item SKUs. For a category with no configured sequence, the first create request must provide a unique SKU ending in digits (for example, `VEG-001`); that prefix, padding, and next number are persisted. Subsequent SKUs are allocated transactionally by the API. SKU values are unique across stock items, and existing item SKUs cannot be changed through the update endpoint.
