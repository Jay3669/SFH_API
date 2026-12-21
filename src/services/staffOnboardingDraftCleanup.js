import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";
import { logger } from "../utils/logger.js";

const cleanupIntervalMs = 24 * 60 * 60 * 1000;

async function deleteExpiredStaffOnboardingDrafts() {
  const deletedDrafts = await sequelize.query(
    `DELETE FROM staff_onboarding_drafts
      WHERE updated_at <= now() - INTERVAL '60 days'
    RETURNING id`,
    { type: QueryTypes.SELECT },
  );
  if (deletedDrafts.length > 0) {
    logger.info("Expired staff onboarding drafts deleted", {
      eventType: "application_log",
      count: deletedDrafts.length,
    });
  }
}

export function startStaffOnboardingDraftCleanup() {
  const runCleanup = async () => {
    try {
      await deleteExpiredStaffOnboardingDrafts();
    } catch (error) {
      logger.error("Staff onboarding draft cleanup failed", {
        eventType: "application_error",
        error,
      });
    }
  };

  void runCleanup();
  return setInterval(runCleanup, cleanupIntervalMs);
}
