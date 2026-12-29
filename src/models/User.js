import { DataTypes, Model } from "sequelize";
import { sequelize } from "../config/database.js";

class User extends Model {}
User.init(
  {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
    first_name: { type: DataTypes.STRING(80), allowNull: false },
    last_name: { type: DataTypes.STRING(80), allowNull: true },
    email: { type: DataTypes.STRING(255), allowNull: true, unique: true },
    password_hash: { type: DataTypes.STRING(255), allowNull: false },
    phone_number: { type: DataTypes.STRING(24), unique: true },
    employee_id: { type: DataTypes.STRING(40), unique: true },
    employee_profile: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    role: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: "Employee",
    },
    status: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: "inactive",
    },
    is_verified: { type: DataTypes.BOOLEAN, defaultValue: false },
    is_subscribed: { type: DataTypes.BOOLEAN, defaultValue: false },
    profile_picture_url: { type: DataTypes.TEXT },
    last_login_at: { type: DataTypes.DATE },
    birth_date: { type: DataTypes.DATEONLY, allowNull: true },
  },
  { sequelize, tableName: "users", modelName: "User", underscored: true },
);

export default User;
