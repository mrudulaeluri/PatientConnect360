// setupFiles: runs in every test file before any import, so the app and Prisma
// client see the test database and secrets.
import fs from "fs";
import { TEST_STATE_FILE } from "./paths";

const state = JSON.parse(fs.readFileSync(TEST_STATE_FILE, "utf8"));
for (const [key, value] of Object.entries(state.env as Record<string, string>)) {
  process.env[key] = value;
}
