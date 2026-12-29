import { DataTypes, Model } from "sequelize";
import { sequelize } from "../config/database.js";
import User from "./User.js";

function entity(name, attributes, options = {}) {
  class Entity extends Model {}
  Entity.init(attributes, { sequelize, tableName: name, modelName: name, underscored: true, ...options });
  return Entity;
}

export const Role = entity("roles", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  name: { type: DataTypes.STRING(80), allowNull: false, unique: true },
  description: DataTypes.STRING(500),
  scope: DataTypes.STRING(16),
  permissions: { type: DataTypes.JSONB, defaultValue: [] },
  is_system: { type: DataTypes.BOOLEAN, defaultValue: false },
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
});
export const Branch = entity("branches", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  code: { type: DataTypes.STRING(24), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(160), allowNull: false },
  address: DataTypes.TEXT,
  timezone: { type: DataTypes.STRING(64), defaultValue: "Asia/Kolkata" },
  status: { type: DataTypes.STRING(16), defaultValue: "active" },
  settings: { type: DataTypes.JSONB, defaultValue: {} },
});
export const Category = entity("categories", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  branch_id: DataTypes.BIGINT,
  category_type: { type: DataTypes.STRING(24), allowNull: false },
  name: { type: DataTypes.STRING(160), allowNull: false },
  description: DataTypes.TEXT,
  image_url: DataTypes.STRING(2048),
  parent_id: DataTypes.BIGINT,
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
});
export const MenuItem = entity("menu_items", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  branch_id: DataTypes.BIGINT,
  category_id: DataTypes.BIGINT,
  parent_id: DataTypes.BIGINT,
  name: { type: DataTypes.STRING(160), allowNull: false },
  description: DataTypes.TEXT,
  sku: DataTypes.STRING(80),
  price: { type: DataTypes.DECIMAL(14,2), allowNull: false, defaultValue: 0 },
  tax_percent: { type: DataTypes.DECIMAL(5,2), defaultValue: 0 },
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
  metadata: { type: DataTypes.JSONB, defaultValue: {} },
});
export const StockItem = entity("stock_items", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  branch_id: { type: DataTypes.BIGINT, allowNull: false },
  category_id: DataTypes.BIGINT,
  supplier_id: DataTypes.BIGINT,
  name: { type: DataTypes.STRING(160), allowNull: false },
  sku: DataTypes.STRING(80),
  image_url: DataTypes.STRING(2048),
  base_unit_id: DataTypes.BIGINT,
  reorder_level: { type: DataTypes.DECIMAL(14,3), defaultValue: 0 },
  available_balance: { type: DataTypes.DECIMAL(14,3), defaultValue: 0 },
  average_unit_cost: { type: DataTypes.DECIMAL(14,4), defaultValue: 0 },
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
});
export const StockItemBranch = entity("stock_item_branches", {
  stock_item_id: { type: DataTypes.BIGINT, primaryKey: true },
  branch_id: { type: DataTypes.BIGINT, primaryKey: true },
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
  available_balance: { type: DataTypes.DECIMAL(14,3), defaultValue: 0 },
  average_unit_cost: { type: DataTypes.DECIMAL(14,4), defaultValue: 0 },
});
export const Supplier = entity("suppliers", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  branch_id: DataTypes.BIGINT,
  name: { type: DataTypes.STRING(160), allowNull: false },
  contact_name: DataTypes.STRING(160),
  phone: DataTypes.STRING(24),
  email: DataTypes.STRING(255),
  address: DataTypes.TEXT,
  tax_id: DataTypes.STRING(80),
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
});
export const Purchase = entity("purchases", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  branch_id: { type: DataTypes.BIGINT, allowNull: false },
  supplier_id: DataTypes.BIGINT,
  reference: { type: DataTypes.STRING(48), allowNull: false },
  purchase_date: { type: DataTypes.DATEONLY, allowNull: false },
  status: { type: DataTypes.STRING(16), defaultValue: "draft" },
  subtotal: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  tax_amount: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  total_amount: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  amount_paid: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
  request_hash: { type: DataTypes.STRING(64), allowNull: false },
  received_at: DataTypes.DATE,
  cancelled_at: DataTypes.DATE,
  created_by: { type: DataTypes.BIGINT, allowNull: false },
});
export const PurchaseItem = entity("purchase_items", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  purchase_id: { type: DataTypes.BIGINT, allowNull: false },
  branch_id: { type: DataTypes.BIGINT, allowNull: false },
  stock_item_id: { type: DataTypes.BIGINT, allowNull: false },
  unit_id: { type: DataTypes.BIGINT, allowNull: false },
  purchase_quantity: { type: DataTypes.DECIMAL(14,3), allowNull: false },
  received_quantity: { type: DataTypes.DECIMAL(14,3), defaultValue: 0 },
  quantity_base: { type: DataTypes.DECIMAL(14,3), defaultValue: 0 },
  conversion_factor: { type: DataTypes.DECIMAL(14,6), allowNull: false },
  unit_cost: { type: DataTypes.DECIMAL(14,4), allowNull: false },
  unit_cost_snapshot: { type: DataTypes.DECIMAL(14,4), allowNull: false },
  line_total: { type: DataTypes.DECIMAL(14,2), allowNull: false },
  batch_code: DataTypes.STRING(80),
  expiry_date: DataTypes.DATEONLY,
});
export const Order = entity("orders", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  branch_id: { type: DataTypes.BIGINT, allowNull: false },
  order_number: { type: DataTypes.STRING(48), allowNull: false },
  order_type: { type: DataTypes.STRING(16), defaultValue: "dine_in" },
  status: { type: DataTypes.STRING(16), defaultValue: "active" },
  customer_name: DataTypes.STRING(160),
  table_number: DataTypes.STRING(32),
  subtotal: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  discount_amount: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  tax_amount: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  total_amount: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  amount_paid: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  amount_due: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
  request_hash: { type: DataTypes.STRING(64), allowNull: false },
  served_by: DataTypes.BIGINT,
  created_by: { type: DataTypes.BIGINT, allowNull: false },
  customer_user_id: DataTypes.BIGINT,
  fulfillment_type: DataTypes.STRING(16),
  payment_status: DataTypes.STRING(32),
  payment_method: DataTypes.STRING(32),
  delivery_charge: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  delivery_discount_amount: { type: DataTypes.DECIMAL(14,2), defaultValue: 0 },
  delivery_address_snapshot: { type: DataTypes.JSONB, defaultValue: {} },
  payment_details: { type: DataTypes.JSONB, defaultValue: {} },
  completed_at: DataTypes.DATE,
  cancelled_at: DataTypes.DATE,
});
export const Notification = entity("notifications", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  branch_id: DataTypes.BIGINT,
  recipient_user_id: DataTypes.BIGINT,
  type: { type: DataTypes.STRING(64), allowNull: false },
  title: { type: DataTypes.STRING(160), allowNull: false },
  body: { type: DataTypes.TEXT, allowNull: false },
  data: { type: DataTypes.JSONB, defaultValue: {} },
  severity: { type: DataTypes.STRING(16), defaultValue: "info" },
  is_read: { type: DataTypes.BOOLEAN, defaultValue: false },
  read_at: DataTypes.DATE,
  created_at: { type: DataTypes.DATE, allowNull: false },
  dedupe_key: DataTypes.STRING(160),
  resolved_at: DataTypes.DATE,
  push_delivery_state: { type: DataTypes.STRING(24), defaultValue: "not_configured" },
  push_attempts: { type: DataTypes.INTEGER, defaultValue: 0 },
  last_push_attempt_at: DataTypes.DATE,
  last_hourly_reminder_at: DataTypes.DATE,
  expires_at: DataTypes.DATE,
}, { timestamps: false });
export const HomeBanner = entity("home_banners", {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  title: { type: DataTypes.STRING(120), allowNull: false },
  campaign_type: { type: DataTypes.STRING(24), allowNull: false },
  campaign_type_label: DataTypes.STRING(48),
  alt_text: DataTypes.STRING(180),
  image_data: DataTypes.BLOB,
  content_type: DataTypes.STRING(32),
  mobile_image_data: DataTypes.BLOB,
  mobile_content_type: DataTypes.STRING(32),
  starts_at: DataTypes.DATE,
  ends_at: DataTypes.DATE,
  display_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
  is_default: { type: DataTypes.BOOLEAN, defaultValue: false },
});

StockItem.belongsToMany(Branch, {
  through: StockItemBranch,
  as: "branches",
  foreignKey: "stock_item_id",
  otherKey: "branch_id",
});
Branch.belongsToMany(StockItem, {
  through: StockItemBranch,
  as: "stock_items",
  foreignKey: "branch_id",
  otherKey: "stock_item_id",
});

export { User };
