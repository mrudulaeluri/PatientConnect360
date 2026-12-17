import fs from "fs";
import type { FixtureIds } from "../seed/fixtures";
import { TEST_STATE_FILE } from "./setup/paths";

/** Ids of the accounts and records created by globalSetup. */
export const fx: FixtureIds = JSON.parse(fs.readFileSync(TEST_STATE_FILE, "utf8")).fixtures;
