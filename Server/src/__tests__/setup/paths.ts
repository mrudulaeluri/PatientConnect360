import path from "path";

/** Written by globalSetup, read by every test file (fixture ids + env). */
export const TEST_STATE_FILE = path.resolve(__dirname, "../../../.jest-state.json");

/**
 * Postgres server the suite may create throwaway databases on. Only the server
 * part of the URL is used; each run creates and later drops its own database.
 */
export const DEFAULT_TEST_DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/postgres";

export function withDatabase(url: string, dbName: string): string {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  return u.toString();
}
