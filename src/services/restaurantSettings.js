import { sequelize } from "../config/database.js";

export async function upsertRestaurantSetting({ branchId, key, value, userId }) {
  const globalSetting = branchId == null;
  await sequelize.query(
    globalSetting
      ? `INSERT INTO restaurant_settings(branch_id, key, value, updated_by)
         VALUES(NULL, :key, :value, :user)
         ON CONFLICT (key) WHERE branch_id IS NULL
         DO UPDATE SET value = EXCLUDED.value,
                       version = restaurant_settings.version + 1,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()`
      : `INSERT INTO restaurant_settings(branch_id, key, value, updated_by)
         VALUES(:branch, :key, :value, :user)
         ON CONFLICT(branch_id, key)
         DO UPDATE SET value = EXCLUDED.value,
                       version = restaurant_settings.version + 1,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()`,
    {
      replacements: {
        branch: globalSetting ? null : branchId,
        key,
        value: JSON.stringify(value),
        user: userId,
      },
    },
  );
}
