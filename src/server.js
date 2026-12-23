import "dotenv/config";
import { app } from "./app.js";
import { connectDatabase } from "./config/database.js";
import { recoverMissingApplicationTables } from "./services/schemaRecovery.js";
import { startHourlyNotificationReminderScheduler } from "./services/notificationService.js";
import { startStaffOnboardingDraftCleanup } from "./services/staffOnboardingDraftCleanup.js";
import { installProcessErrorHandlers, logger } from "./utils/logger.js";

const port = Number(process.env.PORT || 3030);
installProcessErrorHandlers();
await connectDatabase();
await recoverMissingApplicationTables();
startStaffOnboardingDraftCleanup();
startHourlyNotificationReminderScheduler();
app.listen(port, () => logger.info("SFH Nexus listening", { eventType: "application_log", port }));
