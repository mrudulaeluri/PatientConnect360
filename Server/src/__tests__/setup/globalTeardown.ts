import fs from "fs";
import { PrismaClient } from "@prisma/client";
import { TEST_STATE_FILE } from "./paths";

export default async function globalTeardown() {
  if (!fs.existsSync(TEST_STATE_FILE)) return;
  const { dbName, serverUrl } = JSON.parse(fs.readFileSync(TEST_STATE_FILE, "utf8"));
  fs.rmSync(TEST_STATE_FILE, { force: true });
  if (process.env.KEEP_TEST_DB === "1" || !/^pc360_test_\d+_\d+$/.test(dbName)) return;
  // Only ever drops the database this run created in globalSetup.
  const admin = new PrismaClient({ datasources: { db: { url: serverUrl } } });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  } finally {
    await admin.$disconnect();
  }
}
