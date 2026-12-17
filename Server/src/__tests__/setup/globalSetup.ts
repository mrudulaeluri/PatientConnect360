// Runs once before the whole suite:
//   1. creates a new, uniquely named database and applies every migration to it
//      (prisma migrate deploy), so existing databases are never modified
//   2. seeds one account per role plus "other patient" / "unlinked caregiver" accounts
//   3. records fixture ids and the environment the in-process server needs
// globalTeardown drops the database this run created (KEEP_TEST_DB=1 keeps it).
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";
import { seedFixtures } from "../../seed/fixtures";
import { DEFAULT_TEST_DATABASE_URL, TEST_STATE_FILE, withDatabase } from "./paths";

export default async function globalSetup() {
  const serverUrl = process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL;
  const dbName = `pc360_test_${Date.now()}_${process.pid}`;
  const databaseUrl = withDatabase(serverUrl, dbName);

  const admin = new PrismaClient({ datasources: { db: { url: serverUrl } } });
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.$disconnect();
  }

  const serverRoot = path.resolve(__dirname, "../../..");
  const prismaBin = path.join(serverRoot, "node_modules", ".bin", process.platform === "win32" ? "prisma.cmd" : "prisma");
  execFileSync(prismaBin, ["migrate", "deploy"], {
    cwd: serverRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    stdio: "pipe",
    shell: process.platform === "win32",
  });

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    const fixtures = await seedFixtures(prisma);
    const env: Record<string, string> = {
      NODE_ENV: "test",
      DATABASE_URL: databaseUrl,
      JWT_SECRET: process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32
        ? process.env.JWT_SECRET
        : "test-only-jwt-secret-0123456789abcdef0123456789",
      OTP_DEV_MODE: "true",
      OTP_DEV_CODE: "246810",
      DISABLE_REMINDER_SCHEDULER: "true",
      // Twilio / SendGrid / Azure are never called from tests.
      TWILIO_ACCOUNT_SID: "",
      TWILIO_AUTH_TOKEN: "",
      SENDGRID_API_KEY: "",
      AZURE_STORAGE_CONNECTION_STRING: "",
      FEATURE_TEST_FAIL_FAST: "1",
      FEATURE_TEST_PATIENT_LOGIN: fixtures.patient.username,
      FEATURE_TEST_PATIENT_PASSWORD: fixtures.password,
      FEATURE_TEST_CLINICIAN_LOGIN: fixtures.clinician.username,
      FEATURE_TEST_CLINICIAN_PASSWORD: fixtures.password,
      FEATURE_TEST_CAREGIVER_LOGIN: fixtures.caregiver.username,
      FEATURE_TEST_CAREGIVER_PASSWORD: fixtures.password,
      FEATURE_TEST_ADMIN_LOGIN: fixtures.admin.username,
      FEATURE_TEST_ADMIN_PASSWORD: fixtures.password,
      ADMIN_USERNAME: fixtures.admin.username,
      ADMIN_PASSWORD: fixtures.password,
    };
    fs.writeFileSync(TEST_STATE_FILE, JSON.stringify({ env, fixtures, dbName, serverUrl }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}
