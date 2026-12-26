import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";
import { logger } from "../utils/logger.js";

const cleanupIntervalMs = 60 * 1000;

export async function deleteExpiredCustomerCartItems(userId) {
  const replacements = {};
  const userFilter = userId == null ? "" : "AND user_id = :userId";
  if (userId != null) replacements.userId = userId;

  const deletedItems = await sequelize.query(`
    DELETE FROM customer_cart_items
     WHERE updated_at < (
       date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata')
       AT TIME ZONE 'Asia/Kolkata'
     )
       ${userFilter}
    RETURNING user_id
  `, { type: QueryTypes.SELECT, replacements });

  return deletedItems.length;
}

export function startCustomerCartCleanup() {
  const runCleanup = async () => {
    try {
      const deletedCount = await deleteExpiredCustomerCartItems();
      if (deletedCount > 0) {
        logger.info("Expired customer cart items deleted", {
          eventType: "application_log",
          count: deletedCount,
        });
      }
    } catch (error) {
      logger.error("Customer cart cleanup failed", {
        eventType: "application_error",
        error,
      });
    }
  };

  void runCleanup();
  return setInterval(runCleanup, cleanupIntervalMs);
}
