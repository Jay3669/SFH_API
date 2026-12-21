# SFH Backend V2: schema review and revised proposal

## Approval gate

The original review proposed 30 application-owned tables. The requested,
user-approved persistent staff-onboarding draft workflow adds one dedicated
table; its migration and owner-scoped API are implemented. No database was
connected to or changed during this implementation.

The revised design now has exactly **31 application-owned tables**, including
`schema_migrations`. It preserves the reference repository's essential branch,
inventory, production, billing, expense, cash, notification, and staff
workflows while adding normalized unit conversion, push subscription,
expense-category support, and persisted staff-onboarding drafts.

## Review findings and proposed changes

The change log identifies each issue and the revised fields/relationships.
Exact PostgreSQL types, nullability, constraints, and indexes are specified in
the numbered table definitions below.

| Existing table/workflow | Issue or missing functionality | Proposed modification | Required fields/relationships | Reason |
|---|---|---|---|---|
| `users.role_id` and `user_branch_roles.role_id` | The same user can have two competing role sources; a global admin has no natural branch row. | Remove `users.role_id`; rename the join table to `user_role_assignments` and allow a null branch for global roles. | `user_role_assignments(user_id FK users, branch_id nullable FK branches, role_id FK roles, effective_from, effective_to, is_active, is_primary)`. Separate partial unique indexes for global and branch assignments and one active primary role per scope. | One authoritative source for global and branch-scoped roles, multiple branch memberships, and valid RBAC foreign keys. User creation must transactionally ensure at least one role assignment. |
| `roles.permissions` and `users.permission_overrides` | JSONB has no FK to a permission catalogue, so typos or unsupported permission keys are possible. A permission catalogue plus role/user joins would exceed the approved table count. | Retain JSONB permission sets, validate every key against a versioned application permission registry, validate role/user updates with Zod, and audit changes. | `roles.permissions JSONB`; `users.permission_overrides JSONB`; role and user FKs remain relational. | Avoids separate permission catalogue tables and supports managed roles/overrides without pretending arbitrary JSON keys have database-level FKs. Only supported API actions can be granted. |
| `users.push_subscriptions` and notifications | A JSON array of device subscriptions is not independently addressable, uniquely constrained, or safely revoked per device. The earlier draft also had no low-stock alert de-duplication. | Remove push subscription JSON from users; add `push_subscriptions`. Extend `notifications` with stock-alert reference, dedupe key, resolution, and push state. | Subscription `user_id FK`, unique `endpoint_hash`, encrypted endpoint/auth secret, keys, expiry/revocation. Notification optional `stock_item_id FK`, `dedupe_key`, `resolved_at`, `push_delivery_state`. | Supports multiple devices, unsubscribe/expiry, per-user delivery, alert history and safe retry/de-duplication without creating a delivery-attempt table. |
| Separate `menu_categories` and `stock_categories`; expense category is free text | Same category concepts are duplicated and expense-category CRUD cannot be safely relational. | Merge into `categories`, with `category_type` values `menu`, `stock`, or `expense`; use type-constrained composite FKs from items/expenses. Preserve category names as transaction snapshots where history requires them. | `categories(category_type, branch_id, name, code, image_url, display_order, is_active)`, unique by type/name/scope; `menu_items` and `stock_items` reference `(category_id, category_type)` with a constant-type CHECK; `expenses.category_id` references an expense category. | Removes two duplicate tables while supporting all three category workflows, type-safe foreign keys, and historical expense labels. Existing category APIs filter by type. |
| `menu_item_variants` | A dedicated variants table consumes a table while variants and sub-items need the same menu-item fields, price, category, recipe, and availability. | Remove the variants table. Represent a standard item, variant, or sub-item as a `menu_items` row with a self-FK `parent_item_id` and `item_type`. | `menu_items.parent_item_id FK menu_items`, `item_type`, independent SKU/name/price/availability, parent/name uniqueness; reject self-parenting and cycles. `order_items` references the selected child item and snapshots its name/price. | Supports multiple menu items, sizes/types, and sub-items without duplicating menu structures. Parent-child scope and cycle rules are validated by the service. |
| `stock_items.unit`, `purchase_items.unit`, `recipe_ingredients.unit` | Free-text units permit incompatible arithmetic; purchase units can differ from recipe/consumption units, and a later unit edit can corrupt history. | Add a shared `units` catalogue. Inventory is held in each item's base unit; conversions between compatible global units use `units`, while item-specific packaging conversions are stored on stock items and snapshotted per purchase line. | `units(code, label, dimension, base_unit_id self-FK, factor_to_base, is_active)`; `stock_items(base_unit_id, default_purchase_unit_id, purchase_to_base_factor)`; purchase line stores both units and `conversion_to_base`; recipes/stock movements use the stock item's base unit. | Prevents mass/volume/count conversion errors and preserves historical conversion and cost values after settings change. No separate unit-conversion table is needed. |
| `inventory_batches` vs `purchase_items`/movement batch fields | The earlier draft implied batch/expiry data but did not make purchase receipt lots addressable for FIFO/FEFO consumption. Existing local models already have batches and purchase lines, creating duplicate representations if both are kept. | Do not add a separate batch table. Make each received purchase-item lot addressable by `purchase_items`; stock movements reference the purchase line/lot. Derive lot balance from the movement ledger. | Purchase line has `batch_code`, `expiry_date`, received quantities and unit-conversion snapshots; each movement has optional `purchase_item_id` FK and base-unit delta. Index non-null expiry dates. | Retains expiry/batch traceability without duplicate batch balances. Lot balances are derived from immutable movements and the purchase line. |
| `stock_items.quantity_on_hand` and `stock_movements` | The balance is duplicated in the item row and movement history; a plain FK does not ensure the movement's branch/unit matches its stock item. The old draft also allowed `direction` to contradict movement type. | Treat quantity/cost on hand as a transactionally maintained projection; make signed `quantity_delta` the only source of movement direction, enforce branch/base-unit composite FKs, and use append-only reversals instead of edit/delete. | `stock_items.quantity_on_hand >= 0`; `stock_movements.quantity_delta`, `movement_group_id`, `business_date`, `unit_id`, optional lot and purchase/production references; composite FKs `(stock_item_id, branch_id)` and `(stock_item_id, unit_id)`. | Prevents lost updates and cross-branch/unit errors. Updates lock the stock item, validate sufficient stock, insert ledger rows, and update the balance in one transaction. |
| POS inventory deduction and production availability | The first draft did not connect sold order lines to prepared production batches or direct recipe-ingredient stock deductions. That could allow overselling prepared plates or leaving sold stock unaccounted for. | Add an optional production batch link on each order line and an optional order-line link on stock movements. Use the same movement journal for direct recipe stock deduction; production-backed sales reserve/decrement the referenced production batch under a row lock. | `order_items.production_record_id` composite FK to `(production_records.id, branch_id)`; `stock_movements.order_item_id` composite FK to `(order_items.id, branch_id)`; movement type supports order consumption/reversal. A line fulfilled from multiple batches is split into linked allocations at persistence time. | Preserves production-based selling and direct stock-linked sales without another allocation table; makes stock consumption and menu availability reconcilable. |
| Daily usage, adjustments, wastage, damage, transfer | There was no usage batch/date identifier, count snapshot, or specific damaged-item operation. A generic mutable CRUD record would erase audit history. | Use `stock_movements` for all stock-affecting actions; group one request with `movement_group_id`, retain business date/reason, support count snapshots and transfer pairs. Correct an old event with a reversal and replacement. | Types include `opening_balance`, `purchase_receipt`, `daily_usage`, `production_use`, `adjustment`, `stock_count`, `wastage`, `damage`, `transfer_in`, `transfer_out`, `purchase_return`, `reversal`; `counted_quantity` for counts; `related_branch_id`/destination item for transfers. | Provides durable daily usage and purchase history, supports adjustments and damaged/wasted stock, and prevents silent historical edits. |
| Low-stock dashboard/alerts | A reorder threshold existed, but there was no designed event/deduplication behavior. | Calculate dashboard low stock from `quantity_on_hand <= reorder_level`; on threshold crossing, create per-recipient notification rows with a stable cycle dedupe key; resolve them after replenishment. | `stock_items.reorder_level`; `notifications.stock_item_id`, `dedupe_key`, `resolved_at`, and unique `(user_id, dedupe_key)` when non-null. | No separate alert table; avoids repeated alerts while preserving notification history and branch recipients. |
| `sales` and order APIs | A completed sale row alone does not model active order states. Storing both orders and sales would duplicate bill totals and item lines. | Use one `orders`/`order_items` pair for the full lifecycle and billing. `order_status` handles active/history; bill snapshots and financial transactions handle checkout. | `orders.order_status` (`draft`, `placed`, `accepted`, `preparing`, `ready`, `completed`, `cancelled`), totals, order type, bill/order numbers and customer/cashier refs; `order_items` with item/variant snapshots. | Preserves billing and supports active/history order endpoints without duplicating sales tables. Existing POS paths can be aliases over these records. |
| `cash_ledger_entries`, order totals, purchase/expense `paid_amount` | The earlier generic ledger required a payment method for non-payment drawer events, omitted correction FK, and duplicated paid amounts in business headers. | Rename to `financial_transactions`; make payment method nullable for drawer-only entries and link each transaction to its order/purchase/expense/correction or drawer. Remove cached paid amounts from purchases/expenses; calculate payment state from the ledger. | `transaction_type`, signed direction, amount, optional payment method, branch-scoped source FKs, drawer FK, reversal FK, idempotency key, status, actor/approval refs. Orders keep only bill totals; tenders/refunds are rows. | One source of truth for split payments, partial supplier/expense payments, reversals, corrections, cash movement and investment recovery. Avoids paid-amount drift. |
| `cash_drawers` and financial records | Drawer state and money movement are distinct, but the prior association did not enforce same-branch source links or distinguish pending adjustments from completed money movement. | Keep one `cash_drawers` session per branch/date and `financial_transactions` for actual movements. Pending adjustments do not affect expected cash until approved; cash-only entries change the drawer projection. | Unique `(branch_id, business_date)`; financial transactions use composite `(cash_drawer_id, branch_id)` FK and `pending/completed/reversed/rejected` status. | Keeps closing counts/handover separate from immutable money events and protects reconciliation. |
| Purchases, purchase history, supplier payments | Purchase records lacked a normalized purchase header/lines structure in the reference; the local model duplicates supplier/item names per purchase row and stores `paid_amount`. | Use `purchases` as header and `purchase_items` as lines/lots; keep supplier/item name snapshots for history; payments are financial transactions. | Purchase item has purchase/unit/base-unit quantities, conversion snapshot, unit cost, batch/expiry; composite branch FKs to purchase and stock item. | Supports multiple items, partial receiving, historical costs, expiry, split batches and partial/reversed payments without duplicating current supplier/item names as the source of truth. |
| Local preparation plans, inventory cost history, purchase payment and POS tender models | Preparation plan/entry rows duplicate production drafts; cost history is already reconstructible from movement snapshots; purchase-payment and POS-tender tables duplicate payment data. | Use `production_days` plus draft `production_records` for preparation plans; derive next-day requirements/shortages from draft recipes; compute historical unit costs from stock movement snapshots; place all tenders/payments in `financial_transactions`. | `production_records.status='draft'`, recipe version and planned quantities; stock movement cost snapshots; transaction type and optional order/purchase/expense FKs. | Retains preparation, cost, purchase-history, and split-payment workflows without the local project's duplicate model tables. |
| `expenses` and expense settings | Free-text categories and JSON attachments without category identity; no separate attachment table is needed under the cap. | Reference `categories` with type `expense`; keep receipt metadata/object keys as JSONB; payments in `financial_transactions`; approval/change history in `audit_logs`; limits in `restaurant_settings`. | `category_id FK`, `category_name_snapshot`, `attachments JSONB`, approval actor/timestamps/status, optional supplier/vendor, request key. | Supports reference expense CRUD, receipts, approvals, partial payment, reports, audit, and branch limits without separate category/payment/attachment tables. |
| Production closing and reports | JSONB close snapshots alone could be mistaken for the reporting source; there is no separate per-day item table in the cap. | Keep authoritative normalized production/order/stock records; `production_days.totals` and `closing_snapshot` are immutable close snapshots only. Store transitions in `audit_logs`; calculate reports from normalized records. | Branch/date unique key, workflow actor/timestamp columns; production records link to day, recipe version and stock movements. | Preserves close/approval/reopen workflow without adding production-day item, closing-event, carry-forward, or report tables. |
| Shared/branch catalog and multi-tenant relationships | Simple FKs did not ensure that a branch-scoped stock item, purchase, drawer, order, or movement belonged to the same branch. Shared menu/category catalogs also need a valid global-or-same-branch rule. | Add composite unique keys and composite FKs wherever both parent and child are branch-scoped. Validate shared (`branch_id IS NULL`) catalog references and global suppliers in services. | Examples: `(stock_item_id, branch_id) -> stock_items(id, branch_id)`; `(purchase_id, branch_id) -> purchases(id, branch_id)`; `(order_id, branch_id) -> orders(id, branch_id)`; analogous drawer, expense, day, and category keys. | Prevents cross-branch data leakage and invalid foreign relationships at the database layer where the relationship is branch-specific. |
| Migration bookkeeping | Sequelize CLI would create an additional `SequelizeMeta` table beyond the proposed cap. | Use one explicit `schema_migrations` table with version/checksum and a migration runner that rejects drift and counts tables before/after. Never call `sequelize.sync()`. | `schema_migrations(version PK, checksum, applied_at)`; no `SequelizeMeta`. | Includes migration metadata in the approved table count and avoids accidental table creation. |

## Decisions on table reuse and removal

- **Merge** `menu_categories` and `stock_categories` into `categories`, also
  using it for expense categories.
- **Remove** `menu_item_variants`; use self-referencing `menu_items` rows for
  variants and sub-items.
- **Add** `units` and `push_subscriptions`; both were missing from the first
  draft and are required for conversion correctness and safe web push.
- **Remove** `push_subscriptions` JSONB from `users`; use one row per device.
- **Remove** `users.role_id`; `user_role_assignments` is the authoritative role
  source for both global and branch contexts.
- **Unify** sales and active orders in `orders`/`order_items`; do not store
  duplicate bills in a separate sales table.
- **Unify** payment and cash movement records in `financial_transactions`;
  remove duplicated purchase/expense paid totals and derive them from ledger
  rows.
- **Reuse** `purchase_items` as received batch/expiry lots and
  `stock_movements` as batch allocation/cost history; do not add
  `inventory_batches`, production-batch-allocation, or cost-history tables.
- **Reuse** draft production records for preparation plans, shortages, and
  purchase suggestions; these are computed workflows, not separate persisted
  plan or report tables.
- **Add** `staff_onboarding_drafts` for bounded, resumable onboarding form state,
  scoped to its creating Admin.
- **Do not create** separate tables for menu/stock/expense category types,
  permissions, customers, units conversions, inventory batches, daily usage,
  stock adjustments, wastage, notification recipients, production-day items,
  reports, settings groups, expense payments/approvals/attachments, drawer
  transaction subtypes, production-plan entries, cost history, standalone POS
  tenders/purchase payments, or migration metadata beyond the one ledger table.
  Their semantics are handled by the listed normalized tables, immutable
  movement/payment/audit rows, and narrowly scoped JSONB snapshots.

## Conventions and integrity rules

- All IDs are `BIGINT GENERATED BY DEFAULT AS IDENTITY`, except UUID event
  grouping/idempotency values. All persisted instants are `TIMESTAMPTZ`.
  Money is `NUMERIC(14,2)` (unit prices/costs may use `NUMERIC(14,4)`).
  Quantities are `NUMERIC(14,3)`.
- `?` means nullable. Every table below has the listed primary key. Unless
  stated otherwise, mutable tables have `created_at TIMESTAMPTZ NOT NULL
  DEFAULT now()` and `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Append-only
  tables have `created_at` only.
- Historic transaction rows are restricted from hard deletion. Users,
  branches, categories, menu items, suppliers, and stock items with history are
  deactivated, not deleted.
- JSONB is limited to bounded configuration, event snapshots, permission
  arrays, receipt metadata, and validated onboarding draft state. It is not the
  source of truth for inventory balances, order lines, payment amounts, or
  device subscriptions.
- All branch-owned records carry `branch_id`; use composite FKs to the
  corresponding `(id, branch_id)` unique keys where feasible. Shared catalog
  items/categories and global suppliers (`branch_id IS NULL`) are validated
  by services because a nullable shared-scope relationship cannot be expressed
  by a single ordinary FK.
- Inventory writes lock the affected stock-item row, validate unit and
  available balance, then insert movement rows and update the cached balance
  inside one Sequelize transaction. Ledger rows are immutable; edits/cancels
  create reversals. The movement ledger is authoritative and balances are
  reconciled against it. `average_unit_cost` is another cached projection,
  recalculated from received/returned/reversed lot costs in that same
  transaction. Lot balances (including opening stock) are sums of movements
  by purchase lot or the movement's batch/expiry snapshots.
- Purchase/recipe quantities are converted to the stock item's base unit
  before movements or recipe consumption are written. A purchase line retains
  the conversion factor and unit-cost snapshot used at receipt.
- Role permission keys are validated against the supported permission
  registry; unsupported keys are rejected. Permission changes are audited.
- Reports and dashboards are queries over indexed operational tables, not
  additional persisted tables.
- `cash_drawers.expected_amount` is a projection of completed cash
  `financial_transactions` plus the opening float; pending/rejected and
  non-cash entries do not change it. Drawer verification and cash changes are
  committed with their ledger event.
- `financial_transactions.direction` is `1` for an inflow to the affected
  account/drawer and `-1` for an outflow; transaction type constrains the
  allowed sign. Refunds, change, returns, expense/purchase payments, and
  investment recovery are outflows. Corrections/adjustments are validated
  against their approved snapshot.
- VAPID keys and database/email secrets are configuration, not rows in
  `restaurant_settings`; only the public VAPID key is returned by the public
  key endpoint.

## Revised schema: exactly 31 tables

### 1. `schema_migrations`

Purpose: applied migration ledger; replaces Sequelize's otherwise additional
`SequelizeMeta`.

Columns: `version VARCHAR(160) PRIMARY KEY NOT NULL`, `checksum CHAR(64) NOT
NULL`, `applied_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

Relationships: none. Index/unique: primary key on `version`.

### 2. `branches`

Purpose: restaurant locations and branch-scoped operations.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `name
VARCHAR(120) NOT NULL`, `code VARCHAR(24) NOT NULL`, `address TEXT?`, `phone
VARCHAR(32)?`, `timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata'`,
`is_active BOOLEAN NOT NULL DEFAULT true`, common timestamps.

Relationships: parent of user assignments, settings, categories, inventory,
purchases, production, orders, expenses, cash drawers, financial transactions,
attendance, notifications and audit entries.

Indexes/uniques: unique `code`; index `(is_active, name)`.

### 3. `roles`

Purpose: supported role definitions and permission sets.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `name
VARCHAR(48) NOT NULL`, `description VARCHAR(255)?`, `permissions JSONB NOT
NULL DEFAULT '[]' CHECK (jsonb_typeof(permissions) = 'array')`, `is_system
BOOLEAN NOT NULL DEFAULT false`, common timestamps.

Relationships: parent of `user_role_assignments`.

Indexes/uniques: unique `name`; GIN index on `permissions` only if permission
membership queries are required.

### 4. `users`

Purpose: authentication accounts, staff profiles, and registered customer
accounts.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`first_name VARCHAR(80) NOT NULL`, `last_name VARCHAR(80)?`, `email
VARCHAR(254)?`, `phone VARCHAR(32)?`, `password_hash VARCHAR(255) NOT NULL`,
`status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN
('active','inactive','locked'))`, `email_verified_at TIMESTAMPTZ?`,
`employee_id VARCHAR(40)?`, `profile_address TEXT?`, `department
VARCHAR(100)?`, `designation VARCHAR(100)?`, `joining_date DATE?`, `salary
NUMERIC(12,2)?`, `date_of_birth DATE?`, `permission_overrides JSONB NOT NULL
DEFAULT '{}' CHECK (jsonb_typeof(permission_overrides) = 'object')`, common
timestamps.

Relationships: parent of `user_role_assignments`, `auth_sessions`,
`push_subscriptions`, notifications, attendance and financial/audit actors.
Customer orders optionally reference `users.id`; guest orders retain customer
name/phone snapshots.

Indexes/uniques: unique case-insensitive email where not null; unique phone
where not null; unique employee ID where not null; index `(status,
last_name, first_name)`.

### 5. `user_role_assignments`

Purpose: global roles and branch-specific user membership/roles.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `user_id
BIGINT NOT NULL`, `branch_id BIGINT?`, `role_id BIGINT NOT NULL`,
`is_primary BOOLEAN NOT NULL DEFAULT false`, `effective_from DATE NOT NULL
DEFAULT CURRENT_DATE`, `effective_to DATE?`, `is_active BOOLEAN NOT NULL
DEFAULT true`, `created_by BIGINT?`, common timestamps.

Relationships/FKs: `user_id -> users.id ON DELETE CASCADE`; `branch_id ->
branches.id ON DELETE RESTRICT` (null means global); `role_id -> roles.id ON
DELETE RESTRICT`; `created_by -> users.id ON DELETE SET NULL`.

Indexes/uniques: unique `(user_id, role_id) WHERE branch_id IS NULL`;
unique `(user_id, branch_id, role_id) WHERE branch_id IS NOT NULL`; partial
unique `(user_id) WHERE branch_id IS NULL AND is_primary AND is_active`;
partial unique `(user_id, branch_id) WHERE branch_id IS NOT NULL AND is_primary
AND is_active`; CHECK `effective_to IS NULL OR effective_to >= effective_from`;
index `(branch_id, is_active, role_id)`.

### 6. `auth_sessions`

Purpose: hashed refresh tokens and single-use verification/reset tokens.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `user_id
BIGINT NOT NULL`, `purpose VARCHAR(24) NOT NULL CHECK (purpose IN
('refresh','email_verification','password_reset'))`, `token_hash CHAR(64) NOT
NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `consumed_at TIMESTAMPTZ?`,
`revoked_at TIMESTAMPTZ?`, `last_used_at TIMESTAMPTZ?`, `user_agent_hash
CHAR(64)?`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at
TIMESTAMPTZ NOT NULL DEFAULT now()`.

Relationships/FKs: `user_id -> users.id ON DELETE CASCADE`.

Indexes/uniques: unique `token_hash`; indexes `(user_id, purpose, expires_at)`
and `(expires_at)`.

### 7. `push_subscriptions`

Purpose: per-device web-push subscription lifecycle.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `user_id
BIGINT NOT NULL`, `endpoint_hash CHAR(64) NOT NULL`, `endpoint_ciphertext
BYTEA NOT NULL`, `p256dh_key VARCHAR(255) NOT NULL`, `auth_secret_ciphertext
BYTEA NOT NULL`, `expires_at TIMESTAMPTZ?`, `last_success_at TIMESTAMPTZ?`,
`revoked_at TIMESTAMPTZ?`, common timestamps.

Relationships/FKs: `user_id -> users.id ON DELETE CASCADE`. Endpoint and auth
secret are encrypted at rest by the application; endpoint hash supports
uniqueness without indexing the encrypted value.

Indexes/uniques: unique `endpoint_hash`; index `(user_id, revoked_at)`.

### 8. `restaurant_settings`

Purpose: global or per-branch billing, payment, operational, investment, and
expense-limit settings.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT?`, `setting_key VARCHAR(100) NOT NULL`, `setting_value JSONB NOT NULL`,
`updated_by BIGINT?`, common timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`;
`updated_by -> users.id ON DELETE SET NULL`.

Indexes/uniques: unique `(setting_key) WHERE branch_id IS NULL`; unique
`(branch_id, setting_key) WHERE branch_id IS NOT NULL`.

### 9. `notifications`

Purpose: in-app notification history and web-push delivery status, including
low-stock alert lifecycle.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `user_id
BIGINT NOT NULL`, `branch_id BIGINT?`, `category VARCHAR(32) NOT NULL DEFAULT
'general'`, `title VARCHAR(160) NOT NULL`, `body TEXT NOT NULL`, `action_url
VARCHAR(500)?`, `data JSONB NOT NULL DEFAULT '{}'`, `stock_item_id BIGINT?`,
`dedupe_key VARCHAR(180)?`, `push_delivery_state JSONB NOT NULL DEFAULT
'{}'`, `read_at TIMESTAMPTZ?`, `resolved_at TIMESTAMPTZ?`, `created_by
BIGINT?`, common timestamps.

Relationships/FKs: `user_id -> users.id ON DELETE CASCADE`; `branch_id ->
branches.id ON DELETE SET NULL`; `(stock_item_id, branch_id) ->
stock_items(id, branch_id) ON DELETE SET NULL` for stock alerts;
`created_by -> users.id ON DELETE SET NULL`.

Indexes/uniques: index `(user_id, read_at, created_at DESC)`; index
`(branch_id, created_at DESC)`; unique `(user_id, dedupe_key)` where
`dedupe_key IS NOT NULL`; index `(stock_item_id, resolved_at)` where
`stock_item_id IS NOT NULL`.

### 10. `categories`

Purpose: menu, stock, and expense categories using one type-discriminated
catalogue.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT?`, `category_type VARCHAR(16) NOT NULL CHECK (category_type IN
('menu','stock','expense'))`, `name VARCHAR(100) NOT NULL`, `code
VARCHAR(40)?`, `description TEXT?`, `image_url VARCHAR(2048)?`,
`display_order INTEGER NOT NULL DEFAULT 0`, `is_active BOOLEAN NOT NULL
DEFAULT true`, common timestamps.

The deployed schema adds `image_url VARCHAR(2048)` through migration
`202612190002_category_image_urls.js`; stock and menu category APIs read and
write this field on the same `categories` records.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`;
`UNIQUE(id, category_type)` supports child composite FKs. Null branch means
shared category.

Indexes/uniques: unique case-insensitive `(category_type, name) WHERE
branch_id IS NULL`; unique case-insensitive `(branch_id, category_type, name)
WHERE branch_id IS NOT NULL`; index `(branch_id, category_type, is_active,
display_order)`.

### 11. `menu_items`

Purpose: sellable menu items, item types, variants and sub-items.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT?`, `category_id BIGINT NOT NULL`, `category_type VARCHAR(16) NOT NULL
DEFAULT 'menu' CHECK (category_type = 'menu')`, `parent_item_id BIGINT?`,
`item_type VARCHAR(16) NOT NULL DEFAULT 'item' CHECK (item_type IN
('item','variant','sub_item'))`, `code VARCHAR(40)?`, `name VARCHAR(160) NOT
NULL`, `description TEXT?`, `price NUMERIC(12,2) NOT NULL CHECK (price >= 0)`,
`food_type VARCHAR(16) NOT NULL DEFAULT 'unspecified' CHECK (food_type IN
('veg','non_veg','unspecified'))`, `image_url VARCHAR(2048)?`,
`display_order INTEGER NOT NULL DEFAULT 0`, `is_sellable BOOLEAN NOT NULL
DEFAULT true`, `is_active BOOLEAN NOT NULL DEFAULT true`, common timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`;
`(category_id, category_type) -> categories(id, category_type) ON DELETE
RESTRICT`; `parent_item_id -> menu_items.id ON DELETE RESTRICT`. Parent
catalog scope must be global or equal to child scope. Standard items have no
parent; variants/sub-items have one. Service validation rejects parent cycles
and invalid item-type nesting. CHECK `(item_type = 'item' AND parent_item_id
IS NULL) OR (item_type IN ('variant','sub_item') AND parent_item_id IS NOT
NULL)`; also CHECK `parent_item_id IS NULL OR parent_item_id <> id`.

Indexes/uniques: unique `(code) WHERE branch_id IS NULL AND code IS NOT NULL`;
unique `(branch_id, code) WHERE branch_id IS NOT NULL AND code IS NOT NULL`;
unique case-insensitive `(parent_item_id, name)` for children; index
`(branch_id, category_id, is_active, display_order)`; index `(name)`.

### 12. `stock_items`

Purpose: branch inventory item, base-unit balance, default purchase conversion,
cost, and reorder threshold.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `category_id BIGINT NOT NULL`, `category_type VARCHAR(16)
NOT NULL DEFAULT 'stock' CHECK (category_type = 'stock')`, `sku VARCHAR(40)
NOT NULL`, `name VARCHAR(160) NOT NULL`, `base_unit_id BIGINT NOT NULL`,
`default_purchase_unit_id BIGINT?`, `purchase_to_base_factor NUMERIC(14,6)
NOT NULL DEFAULT 1 CHECK (purchase_to_base_factor > 0)`,
`quantity_on_hand NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (quantity_on_hand
>= 0)`, `reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (reorder_level
>= 0)`, `average_unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK
(average_unit_cost >= 0)`, `is_perishable BOOLEAN NOT NULL DEFAULT false`,
`is_active BOOLEAN NOT NULL DEFAULT true`, `archived_at TIMESTAMPTZ?`,
common timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`;
`(category_id, category_type) -> categories(id, category_type) ON DELETE
RESTRICT`; `base_unit_id -> units.id ON DELETE RESTRICT`;
`default_purchase_unit_id -> units.id ON DELETE RESTRICT`. Add unique keys
`(id, branch_id)` and `(id, base_unit_id)` for composite movement/purchase/
recipe FKs. Category branch must be global or equal to item branch.

Indexes/uniques: unique `(branch_id, sku)`; unique case-insensitive
`(branch_id, category_id, name)`; index `(branch_id, is_active, name)`; index
`(branch_id, quantity_on_hand, reorder_level)`.

### 13. `suppliers`

Purpose: shared or branch-local supplier and expense-vendor directory.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT?`, `name VARCHAR(160) NOT NULL`, `contact_person VARCHAR(160)?`,
`phone VARCHAR(40)?`, `email VARCHAR(254)?`, `address TEXT?`,
`payment_terms VARCHAR(100)?`, `is_active BOOLEAN NOT NULL DEFAULT true`,
common timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`; purchases
and expenses reference supplier. Supplier scope must be global or equal to
transaction branch.

Indexes/uniques: unique case-insensitive `(name) WHERE branch_id IS NULL`;
unique case-insensitive `(branch_id, name) WHERE branch_id IS NOT NULL`;
index `(branch_id, is_active, name)`.

### 14. `purchases`

Purpose: purchase order/history header and receiving lifecycle.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `supplier_id BIGINT NOT NULL`, `supplier_name_snapshot
VARCHAR(160) NOT NULL`, `purchase_number VARCHAR(48) NOT NULL`,
`invoice_reference VARCHAR(120)?`, `ordered_at TIMESTAMPTZ NOT NULL`,
`received_at TIMESTAMPTZ?`, `status VARCHAR(20) NOT NULL CHECK (status IN
('draft','ordered','partially_received','received','cancelled'))`,
`subtotal NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0)`,
`tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0)`,
`total_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0)`,
`notes TEXT?`, `created_by BIGINT NOT NULL`, `cancelled_by BIGINT?`,
`cancelled_at TIMESTAMPTZ?`, `cancellation_reason TEXT?`, common timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`;
`supplier_id -> suppliers.id ON DELETE RESTRICT`; `created_by -> users.id ON
DELETE RESTRICT`; `cancelled_by -> users.id ON DELETE SET NULL`. Add
`UNIQUE(id, branch_id)` for purchase-line and financial-transaction composite
FKs.

Indexes/uniques: unique `(branch_id, purchase_number)`; partial unique
`(branch_id, supplier_id, invoice_reference)` when invoice is not null; index
`(branch_id, status, ordered_at DESC)`.

### 15. `purchase_items`

Purpose: purchase lines and received inventory lots, including purchase/base
unit and cost snapshots.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`purchase_id BIGINT NOT NULL`, `branch_id BIGINT NOT NULL`, `line_number
INTEGER NOT NULL`, `stock_item_id BIGINT NOT NULL`, `item_name_snapshot
VARCHAR(160) NOT NULL`, `quantity_ordered NUMERIC(14,3) NOT NULL CHECK
(quantity_ordered > 0)`, `quantity_received NUMERIC(14,3) NOT NULL DEFAULT 0
CHECK (quantity_received >= 0 AND quantity_received <= quantity_ordered)`,
`purchase_unit_id BIGINT NOT NULL`, `base_unit_id BIGINT NOT NULL`,
`conversion_to_base NUMERIC(14,6) NOT NULL CHECK (conversion_to_base > 0)`,
`unit_cost NUMERIC(14,4) NOT NULL CHECK (unit_cost >= 0)`, `batch_code
VARCHAR(100)?`, `expiry_date DATE?`, `received_at TIMESTAMPTZ?`, common
timestamps.

Relationships/FKs: `(purchase_id, branch_id) -> purchases(id, branch_id) ON
DELETE RESTRICT`; `(stock_item_id, branch_id) -> stock_items(id, branch_id)
ON DELETE RESTRICT`; `(stock_item_id, base_unit_id) -> stock_items(id,
base_unit_id) ON DELETE RESTRICT`; `purchase_unit_id -> units.id ON DELETE
RESTRICT`. One row is one order line/lot; split deliveries/batches use
additional lines and retain their own receipt snapshots.

Indexes/uniques: unique `(purchase_id, line_number)`; unique
`(purchase_id, stock_item_id, batch_code)` where batch code is not null;
index `(stock_item_id, expiry_date)` where expiry is not null; unique
`(id, branch_id)` for movement FKs.

### 16. `stock_movements`

Purpose: append-only item and lot stock ledger for receipts, daily usage,
production, counts, adjustments, wastage/damage, transfers, returns, and
reversals.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `stock_item_id BIGINT NOT NULL`, `unit_id BIGINT NOT NULL`,
`movement_group_id UUID NOT NULL`, `business_date DATE NOT NULL`,
`movement_type VARCHAR(24) NOT NULL CHECK (movement_type IN
('opening_balance','purchase_receipt','daily_usage','production_use',
'order_consumption','adjustment','stock_count','wastage','damage',
'transfer_in','transfer_out','purchase_return','reversal'))`,
`quantity_delta NUMERIC(14,3) NOT NULL`,
`counted_quantity NUMERIC(14,3)? CHECK (counted_quantity IS NULL OR
counted_quantity >= 0)`, `unit_cost_snapshot NUMERIC(14,4)? CHECK
(unit_cost_snapshot IS NULL OR unit_cost_snapshot >= 0)`,
`total_cost_snapshot NUMERIC(14,2)? CHECK (total_cost_snapshot IS NULL OR
total_cost_snapshot >= 0)`, `batch_code_snapshot VARCHAR(100)?`,
`expiry_date_snapshot DATE?`, `purchase_item_id BIGINT?`,
`production_record_id BIGINT?`, `order_item_id BIGINT?`,
`reversal_of_movement_id BIGINT?`,
`related_branch_id BIGINT?`, `destination_item_id BIGINT?`,
`reason VARCHAR(1000)?`, `idempotency_key VARCHAR(120)?`, `created_by BIGINT
NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

Constraints/relationships: `quantity_delta <> 0 OR movement_type =
'stock_count'`; `counted_quantity IS NOT NULL` exactly for `stock_count`;
positive deltas for receipts/transfer-in, negative for usage/production/
order-consumption/wastage/damage/transfer-out/return; adjustments/counts may be
either sign.
`(stock_item_id, branch_id) -> stock_items(id, branch_id) ON DELETE
RESTRICT`; `(stock_item_id, unit_id) -> stock_items(id, base_unit_id) ON
DELETE RESTRICT`; `(purchase_item_id, branch_id) -> purchase_items(id,
branch_id) ON DELETE RESTRICT`; `(production_record_id, branch_id) ->
production_records(id, branch_id) ON DELETE RESTRICT`; `(order_item_id,
branch_id) -> order_items(id, branch_id) ON DELETE RESTRICT`;
`(reversal_of_movement_id, branch_id) -> stock_movements(id, branch_id) ON
DELETE RESTRICT`;
`related_branch_id -> branches.id ON DELETE RESTRICT`;
`(destination_item_id, related_branch_id) -> stock_items(id, branch_id) ON
DELETE RESTRICT` for transfers; `created_by -> users.id ON DELETE RESTRICT`.
Transfers are paired movements with the same group UUID and linked opposite
branches/items. Add `UNIQUE(id, branch_id)` for transfer/reversal composite
FKs. Reversal rows retain an FK to the movement they reverse; application
service enforces exact inverse quantity. CHECK/service validation
requires `purchase_item_id` for a purchase receipt, `production_record_id` for
production use, `order_item_id` for order consumption, both branch/item
references for a transfer, and `reversal_of_movement_id` for a reversal.
Batch/expiry snapshots are required for an opening or movement lot that has no
purchase-item reference.

Indexes/uniques: index `(branch_id, stock_item_id, created_at DESC)`; index
`(branch_id, business_date, movement_type)`; index
`(purchase_item_id, created_at)` where not null; index
`(stock_item_id, expiry_date_snapshot)` where expiry is not null;
index `(movement_group_id)`; index `(order_item_id)` where not null; unique
`(branch_id, idempotency_key, stock_item_id)` where idempotency key is
not null.

### 17. `units`

Purpose: supported standard units and dimension-safe conversion to a canonical
base unit.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `code
VARCHAR(24) NOT NULL`, `label VARCHAR(80) NOT NULL`, `dimension VARCHAR(16)
NOT NULL CHECK (dimension IN ('mass','volume','count','length','other'))`,
`base_unit_id BIGINT?`, `factor_to_base NUMERIC(14,6) NOT NULL CHECK
(factor_to_base > 0)`, `is_active BOOLEAN NOT NULL DEFAULT true`, common
timestamps.

Relationships/FKs: `base_unit_id -> units.id ON DELETE RESTRICT`; a base unit
has null `base_unit_id` and factor 1; a converted unit references a base unit
of the same dimension. CHECK `(base_unit_id IS NOT NULL OR factor_to_base =
1)`. Dimension/factor rules and that a referenced unit is canonical are
validated on writes.

Indexes/uniques: unique `code`; index `(dimension, is_active)`.

### 18. `recipes`

Purpose: recipe identity/current version for a menu item.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`branch_id BIGINT?`, `menu_item_id BIGINT NOT NULL`, `name VARCHAR(160) NOT
NULL`, `current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version >
0)`, `is_archived BOOLEAN NOT NULL DEFAULT false`, `created_by BIGINT NOT
NULL`, `updated_by BIGINT NOT NULL`, common timestamps.

Relationships/FKs: optional branch -> branches; `menu_item_id -> menu_items.id
ON DELETE RESTRICT`; creator/updater -> users. Menu item/recipe branch scope
must agree unless the menu item is global.

Indexes/uniques: separate unique indexes on `(menu_item_id, name) WHERE
branch_id IS NULL` and `(branch_id, menu_item_id, name) WHERE branch_id IS NOT
NULL; index `(branch_id, is_archived, name)`.

### 19. `recipe_versions`

Purpose: immutable recipe versions, expected yield, instructions and unit
definitions.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`recipe_id BIGINT NOT NULL`, `version INTEGER NOT NULL CHECK (version > 0)`,
`base_quantity NUMERIC(14,3) NOT NULL CHECK (base_quantity > 0)`,
`base_unit_id BIGINT NOT NULL`, `expected_yield NUMERIC(14,3) NOT NULL CHECK
(expected_yield > 0)`, `serving_unit_id BIGINT?`, `wastage_percent
NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (wastage_percent BETWEEN 0 AND 100)`,
`instructions TEXT?`, `created_by BIGINT NOT NULL`, `created_at TIMESTAMPTZ
NOT NULL DEFAULT now()`.

Relationships/FKs: `recipe_id -> recipes.id ON DELETE RESTRICT`;
`base_unit_id -> units.id ON DELETE RESTRICT`;
`serving_unit_id -> units.id ON DELETE RESTRICT`; `created_by -> users.id ON
DELETE RESTRICT`.

Indexes/uniques: unique `(recipe_id, version)`.

### 20. `recipe_ingredients`

Purpose: normalized inventory ingredients for a specific immutable recipe
version.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`recipe_version_id BIGINT NOT NULL`, `stock_item_id BIGINT NOT NULL`,
`unit_id BIGINT NOT NULL`, `quantity_base NUMERIC(14,3) NOT NULL CHECK
(quantity_base > 0)`, `wastage_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK
(wastage_percent BETWEEN 0 AND 100)`, `preparation_notes VARCHAR(500)?`,
common timestamps.

Relationships/FKs: `recipe_version_id -> recipe_versions.id ON DELETE
RESTRICT`; `(stock_item_id, unit_id) -> stock_items(id, base_unit_id) ON
DELETE RESTRICT`, ensuring recipe quantity uses the ingredient's base unit.

Indexes/uniques: unique `(recipe_version_id, stock_item_id)`; index
`(stock_item_id)`.

### 21. `production_days`

Purpose: per-branch production/day close, approval, rejection, and reopen
workflow.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`branch_id BIGINT NOT NULL`, `business_date DATE NOT NULL`, `status
VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN
('open','draft','pending_approval','closed'))`, `totals JSONB NOT NULL DEFAULT
'{}'`, `closing_snapshot JSONB NOT NULL DEFAULT '{}'`, `submitted_by BIGINT?`,
`submitted_at TIMESTAMPTZ?`, `approved_by BIGINT?`, `approved_at
TIMESTAMPTZ?`, `rejection_reason TEXT?`, `reopened_by BIGINT?`,
`reopened_at TIMESTAMPTZ?`, `reopen_reason TEXT?`, `remarks TEXT?`, common
timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`; workflow
users -> users.id ON DELETE RESTRICT. Add unique `(id, branch_id)` for
production/order composite FKs. `totals`/`closing_snapshot` are final-state
snapshots only; normalized production/order records remain report sources.
State transitions are appended to `audit_logs`.

Indexes/uniques: unique `(branch_id, business_date)`; index
`(branch_id, status, business_date DESC)`.

### 22. `production_records`

Purpose: production batches, actual yield/cost, cancellation, and ingredient
snapshots.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `production_day_id BIGINT NOT NULL`, `menu_item_id BIGINT
NOT NULL`, `recipe_version_id BIGINT NOT NULL`, `reference VARCHAR(48) NOT
NULL`, `idempotency_key VARCHAR(120) NOT NULL`, `request_hash CHAR(64) NOT
NULL`, `production_quantity NUMERIC(14,3) NOT NULL CHECK (production_quantity
> 0)`, `production_unit_id BIGINT NOT NULL`, `expected_yield
NUMERIC(14,3) NOT NULL CHECK (expected_yield > 0)`, `actual_yield
NUMERIC(14,3)? CHECK (actual_yield IS NULL OR actual_yield >= 0)`,
`ingredients_snapshot JSONB NOT NULL`, `additional_costs JSONB NOT NULL
DEFAULT '[]'`, `ingredient_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK
(ingredient_cost >= 0)`, `total_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK
(total_cost >= 0)`, `cost_per_serving NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK
(cost_per_serving >= 0)`, `status VARCHAR(16) NOT NULL DEFAULT 'confirmed'
CHECK (status IN ('draft','confirmed','cancelled'))`, `notes TEXT?`,
`prepared_by BIGINT NOT NULL`, `cancelled_by BIGINT?`, `cancelled_at
TIMESTAMPTZ?`, `cancellation_reason VARCHAR(1000)?`, common timestamps.

Relationships/FKs: `(production_day_id, branch_id) -> production_days(id,
branch_id) ON DELETE RESTRICT`; `branch_id -> branches.id`; `menu_item_id ->
menu_items.id`; `recipe_version_id -> recipe_versions.id`; `production_unit_id
-> units.id`; prepared/cancelled users -> users.id. Add `UNIQUE(id, branch_id)`
for stock movement FKs.

Indexes/uniques: unique `reference`; unique `(branch_id, idempotency_key)`;
index `(branch_id, production_day_id, status)`; index
`(branch_id, menu_item_id, created_at DESC)`.

### 23. `orders`

Purpose: unified active orders and completed POS bills.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `production_day_id BIGINT?`, `customer_user_id BIGINT?`,
`order_number VARCHAR(48) NOT NULL`, `bill_number VARCHAR(64)?`,
`idempotency_key VARCHAR(120)?`, `request_hash CHAR(64)?`, `order_type
VARCHAR(16) NOT NULL DEFAULT 'takeaway' CHECK (order_type IN
('dine_in','takeaway'))`, `order_status VARCHAR(20) NOT NULL DEFAULT 'placed'
CHECK (order_status IN
('draft','placed','accepted','preparing','ready','completed','cancelled'))`,
`subtotal NUMERIC(14,2) NOT NULL CHECK (subtotal >= 0)`, `discount_amount
NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0)`,
`packaging_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (packaging_amount >=
0)`, `tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND
100)`, `tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0)`,
`total_amount NUMERIC(14,2) NOT NULL CHECK (total_amount >= 0)`,
`currency CHAR(3) NOT NULL DEFAULT 'INR'`, `customer_name_snapshot
VARCHAR(160)?`, `customer_phone_snapshot VARCHAR(40)?`, `created_by BIGINT
NOT NULL`, `completed_at TIMESTAMPTZ?`, `cancelled_by BIGINT?`, `cancelled_at
TIMESTAMPTZ?`, `cancellation_reason TEXT?`, common timestamps.

Relationships/FKs: `(production_day_id, branch_id) -> production_days(id,
branch_id) ON DELETE RESTRICT`; `branch_id -> branches.id ON DELETE
RESTRICT`; `customer_user_id -> users.id ON DELETE SET NULL`; `created_by ->
users.id ON DELETE RESTRICT`; `cancelled_by -> users.id ON DELETE SET NULL`.
Add `UNIQUE(id, branch_id)` for child/financial FKs. `bill_number` is assigned
at checkout; active orders may have no bill.
Payment state/amount paid are derived from financial transactions, not copied
into the order.

Indexes/uniques: unique `(branch_id, order_number)`; partial unique
`(branch_id, bill_number)`; partial unique `(branch_id, idempotency_key)`;
index `(branch_id, order_status, created_at DESC)`; index
`(customer_user_id, created_at DESC)`.

### 24. `order_items`

Purpose: itemized order/bill lines with immutable item/type and price snapshots.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `order_id
BIGINT NOT NULL`, `branch_id BIGINT NOT NULL`, `menu_item_id BIGINT?`,
`production_record_id BIGINT?`,
`item_name_snapshot VARCHAR(160) NOT NULL`, `item_type_snapshot
VARCHAR(16)?`, `quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0)`,
`unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0)`,
`discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount_amount >=
0)`, `line_total NUMERIC(14,2) NOT NULL CHECK (line_total >= 0)`,
`cost_snapshot NUMERIC(14,2)? CHECK (cost_snapshot IS NULL OR cost_snapshot
>= 0)`, common timestamps.

Relationships/FKs: `(order_id, branch_id) -> orders(id, branch_id) ON DELETE
RESTRICT`; `menu_item_id -> menu_items.id ON DELETE SET NULL`;
`(production_record_id, branch_id) -> production_records(id, branch_id) ON
DELETE RESTRICT`. Menu item can be a root item or a child variant/sub-item;
snapshots preserve historical bill text and price. Production-backed lines are
split into one row per allocated batch.

Indexes: `(order_id)`; `(branch_id, menu_item_id, created_at DESC)`;
`(production_record_id)` where not null. Add `UNIQUE(id, branch_id)` for stock
movement FKs.

### 25. `order_corrections`

Purpose: manager correction requests, admin decisions/direct changes, and
payment settlement history.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`branch_id BIGINT NOT NULL`, `order_id BIGINT NOT NULL`, `source VARCHAR(20)
NOT NULL CHECK (source IN ('manager_request','admin_direct'))`, `status
VARCHAR(16) NOT NULL CHECK (status IN
('pending','approved','declined'))`, `reason VARCHAR(1000) NOT NULL`,
`review_note VARCHAR(1000)?`, `requested_by BIGINT NOT NULL`, `reviewed_by
BIGINT?`, `original_snapshot JSONB NOT NULL`, `requested_changes JSONB NOT
NULL`, `applied_changes JSONB?`, `final_snapshot JSONB?`,
`settlement_status VARCHAR(16) NOT NULL DEFAULT 'not_required' CHECK
(settlement_status IN ('not_required','pending','settled'))`, `settled_by
BIGINT?`, `settled_at TIMESTAMPTZ?`, common timestamps.

Constraints: `CHECK (source <> 'admin_direct' OR status = 'approved')`.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`;
`(order_id, branch_id) -> orders(id, branch_id) ON DELETE RESTRICT`; requester/
reviewer/settler -> users.id ON DELETE RESTRICT. Add `UNIQUE(id, branch_id)`
for the settlement financial-transaction FK.

Indexes/uniques: index `(order_id, created_at DESC)`; index
`(branch_id, status, created_at DESC)`; partial unique `(order_id) WHERE
status='pending'`.

### 26. `expenses`

Purpose: expense requests, approvals, attachments, and reporting.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `category_id BIGINT NOT NULL`, `category_type VARCHAR(16)
NOT NULL DEFAULT 'expense' CHECK (category_type = 'expense')`,
`category_name_snapshot VARCHAR(100) NOT NULL`, `vendor_id BIGINT?`,
`expense_number VARCHAR(48) NOT NULL`, `expense_date DATE NOT NULL`,
`description VARCHAR(1000) NOT NULL`, `quantity NUMERIC(14,3)? CHECK
(quantity IS NULL OR quantity > 0)`, `unit_id BIGINT?`, `unit_price
NUMERIC(14,2)? CHECK (unit_price IS NULL OR unit_price >= 0)`, `amount
NUMERIC(14,2) NOT NULL CHECK (amount > 0)`, `approval_status VARCHAR(24) NOT
NULL DEFAULT 'draft' CHECK (approval_status IN
('draft','pending_approval','approved','rejected','cancelled'))`,
`attachments JSONB NOT NULL DEFAULT '[]'`, `submitted_by BIGINT?`,
`submitted_at TIMESTAMPTZ?`, `approved_by BIGINT?`, `approved_at
TIMESTAMPTZ?`, `rejection_reason TEXT?`, `created_by BIGINT NOT NULL`,
`updated_by BIGINT?`, `request_key UUID?`, `correction_of_id BIGINT?`,
common timestamps.

Relationships/FKs: `(category_id, category_type) -> categories(id,
category_type) ON DELETE RESTRICT`; `branch_id -> branches.id ON DELETE
RESTRICT`; `vendor_id -> suppliers.id ON DELETE SET NULL`; `unit_id -> units.id
ON DELETE RESTRICT`; submit/approve/create/update users -> users.id;
`correction_of_id -> expenses.id ON DELETE RESTRICT`. Add `UNIQUE(id,
branch_id)` for financial transaction FKs. Attachment JSON entries contain
storage key and metadata, not raw unbounded file data. Payments/reversals use
`financial_transactions`; approval/change history uses `audit_logs`.

Indexes/uniques: unique `(branch_id, expense_number)`; partial unique
`(branch_id, created_by, request_key)`; index
`(branch_id, approval_status, expense_date DESC)`; index
`(branch_id, vendor_id, expense_date DESC)`.

### 27. `cash_drawers`

Purpose: one cash session per branch/business date with opening/closing count,
handover, and verification state.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `business_date DATE NOT NULL`, `status VARCHAR(16) NOT NULL
DEFAULT 'open' CHECK (status IN ('open','closing','closed','verified'))`,
`opening_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (opening_amount >= 0)`,
`expected_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (expected_amount >=
0)`, `counted_amount NUMERIC(14,2)? CHECK (counted_amount IS NULL OR
counted_amount >= 0)`, `variance_amount NUMERIC(14,2)?`,
`opening_denominations JSONB NOT NULL DEFAULT '{}'`, `closing_denominations
JSONB?`, `opened_by BIGINT NOT NULL`, `opened_at TIMESTAMPTZ NOT NULL DEFAULT
now()`, `closed_by BIGINT?`, `closed_at TIMESTAMPTZ?`, `handover_to BIGINT?`,
`handover_confirmed_by BIGINT?`, `handover_confirmed_at TIMESTAMPTZ?`,
`verified_by BIGINT?`, `verified_at TIMESTAMPTZ?`, `closing_notes TEXT?`,
common timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`; lifecycle
users -> users.id ON DELETE RESTRICT. Add `UNIQUE(id, branch_id)` for
financial transactions.

Indexes/uniques: unique `(branch_id, business_date)`; index
`(branch_id, status, business_date DESC)`.

### 28. `financial_transactions`

Purpose: payment tenders, partial supplier/expense payments, reversals, drawer
movements, handovers, adjustments, and branch investment recovery.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `branch_id
BIGINT NOT NULL`, `cash_drawer_id BIGINT?`, `order_id BIGINT?`, `purchase_id
BIGINT?`, `expense_id BIGINT?`, `order_correction_id BIGINT?`,
`reversal_of_id BIGINT?`, `related_branch_id BIGINT?`,
`transaction_type VARCHAR(32) NOT NULL CHECK (transaction_type IN
('order_payment','change_given','purchase_payment','expense_payment','refund',
'reversal','drawer_opening','float_issued','drawer_adjustment','float_return',
'sales_handover','investment_recovery','order_correction'))`,
`direction SMALLINT NOT NULL CHECK (direction IN (-1,1))`, `amount
NUMERIC(14,2) NOT NULL CHECK (amount > 0)`, `payment_method VARCHAR(24)? CHECK
(payment_method IS NULL OR payment_method IN
('cash','upi','card','bank_transfer','credit','other'))`,
`payment_metadata JSONB NOT NULL DEFAULT '{}'`, `status VARCHAR(16) NOT NULL
DEFAULT 'completed' CHECK (status IN
('pending','completed','reversed','rejected'))`, `reference VARCHAR(120)?`,
`idempotency_key VARCHAR(120)?`, `reason VARCHAR(1000)?`, `requested_by
BIGINT?`, `decided_by BIGINT?`, `recorded_by BIGINT NOT NULL`,
`occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()`,
`created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT
NULL DEFAULT now()`.

Relationships/FKs: `(cash_drawer_id, branch_id) -> cash_drawers(id,
branch_id) ON DELETE RESTRICT`; `(order_id, branch_id) -> orders(id, branch_id)
ON DELETE RESTRICT`; `(purchase_id, branch_id) -> purchases(id, branch_id) ON
DELETE RESTRICT`; `(expense_id, branch_id) -> expenses(id, branch_id) ON
DELETE RESTRICT`; `(order_correction_id, branch_id) -> order_corrections(id,
branch_id) ON DELETE RESTRICT`; `(reversal_of_id, branch_id) -> financial_transactions(id, branch_id) ON
DELETE RESTRICT`; `branch_id` and optional related branch -> branches;
request/decision/recording users -> users. Payment/refund transaction types
require a non-null `payment_method`; drawer-only records may omit it.
`order_payment`, `change_given`, and
`refund` require `order_id`; `purchase_payment` requires `purchase_id`;
`expense_payment` requires `expense_id`; `order_correction` requires
`order_correction_id`; `reversal` requires `reversal_of_id`; drawer-only types
require `cash_drawer_id`; `investment_recovery` requires a branch. CHECK
constraints require unrelated source FKs to be null. Non-payment drawer
entries may have null `payment_method`; enabled methods are read from
restaurant settings.

Indexes/uniques: unique `(id, branch_id)` for same-branch reversals; index
`(branch_id, occurred_at DESC)`; index
`(cash_drawer_id, status, occurred_at)`; indexes `(order_id)`, `(purchase_id)`,
`(expense_id)`, `(order_correction_id)`; partial unique `(branch_id,
idempotency_key)` when not null.

### 29. `staff_attendance`

Purpose: branch/day attendance and inclusive attendance reporting.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`branch_id BIGINT NOT NULL`, `user_id BIGINT NOT NULL`, `attendance_date DATE
NOT NULL`, `status VARCHAR(16) NOT NULL CHECK (status IN
('present','absent','half_day','leave'))`, `notes VARCHAR(500)?`,
`recorded_by BIGINT NOT NULL`, common timestamps.

Relationships/FKs: `branch_id -> branches.id ON DELETE RESTRICT`; `user_id ->
users.id ON DELETE RESTRICT`; `recorded_by -> users.id ON DELETE RESTRICT`.
Service verifies user has an active assignment for that branch/date.

Indexes/uniques: unique `(branch_id, user_id, attendance_date)`; index
`(branch_id, attendance_date, status)`.

### 30. `audit_logs`

Purpose: append-only actor/action history for security, role/permission edits,
expense workflow, settings, production close, and cash drawer decisions.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`branch_id BIGINT?`, `actor_user_id BIGINT?`, `entity_type VARCHAR(64) NOT
NULL`, `entity_id BIGINT?`, `action VARCHAR(80) NOT NULL`, `changes JSONB NOT
NULL DEFAULT '{}'`, `request_id UUID?`, `ip_address INET?`, `user_agent
VARCHAR(512)?`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

Relationships/FKs: `branch_id -> branches.id ON DELETE SET NULL`;
`actor_user_id -> users.id ON DELETE SET NULL`. `entity_type`/`entity_id` is
intentionally polymorphic so one audit table covers all domains.

Indexes: `(entity_type, entity_id, created_at DESC)`;
`(branch_id, created_at DESC)`; `(actor_user_id, created_at DESC)`.

### 31. `staff_onboarding_drafts`

Purpose: persist resumable staff-onboarding wizard state for the Admin who
created each draft.

Drafts are automatically deleted when `updated_at` is more than 60 days old;
updating a draft restarts its retention period.

Columns: `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
`created_by BIGINT NOT NULL`, `data JSONB NOT NULL CHECK
(jsonb_typeof(data) = 'object')`, common timestamps.

Relationships/FKs: `created_by -> users.id ON DELETE CASCADE`. Draft records
are only listed, updated, or deleted when owned by the authenticated Admin.

Indexes: `(created_by, updated_at DESC, id DESC)`.

## Relationship and workflow verification

1. **Authentication/RBAC:** `users -> auth_sessions`; `users -> push_subscriptions`;
   `users -> user_role_assignments -> roles`; global assignment has null branch,
   branch assignment has a real branch. JWT access tokens are not stored.
2. **Categories/menu:** `categories(category_type)` serves menu, stock, expense
   categories. `menu_items` references a menu category and may reference a
   parent item for variants/sub-items. Recipe/menu history is snapshotted into
   orders/production.
3. **Inventory:** one branch `stock_item` has one canonical base unit and a
   cached available balance. Purchase item is the receipt lot. Every receipt,
   usage, recipe production, damage, count, adjustment, transfer, return, or
   reversal is a signed `stock_movements` entry in base units.
4. **Units/conversions:** purchase quantity converts through an item-specific
   factor stored on the purchase line. Recipe and movement quantities must use
   the stock item's base unit. Dimension-incompatible conversions fail
   validation.
5. **Purchases/suppliers:** `suppliers -> purchases -> purchase_items`; vendor
   and item names/cost/unit conversions are snapshotted for history. Payments
   and reversals are financial transactions.
6. **Alerts/notifications:** low-stock state is queried from current balance
   and reorder level. Crossing the threshold sends deduplicated recipient
   notifications; restocking resolves the active alert. User devices are
   independently managed in `push_subscriptions`.
7. **Orders/billing/payments:** one `orders` lifecycle handles active orders
   and bills. `order_items` preserve sold names/prices. Split tenders and
   refunds are separate financial transactions. Payment status is derived,
   not duplicated in the order.
8. **Cash/expense:** cash drawer sessions are separate from financial events.
   Partial expense/purchase payments, drawer adjustments, handovers, and
   investment recovery are ledger entries; approvals and corrections are
   audit-trailed.
9. **Dashboard/reports/settings:** computed from indexed operational tables;
   `restaurant_settings` holds bounded, validated settings. No report,
   dashboard, push-attempt, lookup-status, or settings-group tables are added.
10. **Staff onboarding drafts:** `staff_onboarding_drafts` stores bounded
    wizard state per Admin; API queries are owner-scoped and draft data is
    removed when the owning user is deleted.

## Count verification

| # | Table | # | Table |
|---:|---|---:|---|
| 1 | `schema_migrations` | 16 | `stock_movements` |
| 2 | `branches` | 17 | `units` |
| 3 | `roles` | 18 | `recipes` |
| 4 | `users` | 19 | `recipe_versions` |
| 5 | `user_role_assignments` | 20 | `recipe_ingredients` |
| 6 | `auth_sessions` | 21 | `production_days` |
| 7 | `push_subscriptions` | 22 | `production_records` |
| 8 | `restaurant_settings` | 23 | `orders` |
| 9 | `notifications` | 24 | `order_items` |
| 10 | `categories` | 25 | `order_corrections` |
| 11 | `menu_items` | 26 | `expenses` |
| 12 | `stock_items` | 27 | `cash_drawers` |
| 13 | `suppliers` | 28 | `financial_transactions` |
| 14 | `purchases` | 29 | `staff_attendance` |
| 15 | `purchase_items` | 30 | `audit_logs` |
| 31 | `staff_onboarding_drafts` | | |

**Verified proposal total: 31 tables, including the migration ledger and the
approved staff-onboarding draft table.** `SequelizeMeta` must not be created.
Tests must assert the allow-listed table names and reject a migration that
would produce table 32.
