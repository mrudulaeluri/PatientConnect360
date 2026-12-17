// Server entry point. Exits immediately when required configuration is missing.
import { ConfigError } from "./config";

async function main() {
  const { app } = await import("./app");
  const { startReminderScheduler } = await import("./jobs/visitReminders");

  const PORT = Number(process.env.PORT || 4000);
  app.listen(PORT, () => {
    console.log(`API running at http://localhost:${PORT}`);
    if (process.env.DISABLE_REMINDER_SCHEDULER !== "true") startReminderScheduler();
  });
}

main().catch((err) => {
  if (err instanceof ConfigError) {
    console.error(`Configuration error: ${err.message}`);
  } else {
    console.error("Failed to start server:", err);
  }
  process.exit(1);
});
