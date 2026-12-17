/** Server test suite: migrates a fresh *_test database, seeds fixtures, runs the app in-process. */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  roots: ["<rootDir>/src/__tests__"],
  testMatch: ["**/*.test.ts"],
  testTimeout: 30000,
  globalSetup: "<rootDir>/src/__tests__/setup/globalSetup.ts",
  globalTeardown: "<rootDir>/src/__tests__/setup/globalTeardown.ts",
  setupFiles: ["<rootDir>/src/__tests__/setup/loadState.ts"],
  setupFilesAfterEnv: ["<rootDir>/src/__tests__/setup/afterEach.ts"],
  collectCoverageFrom: [
    "src/**/*.ts",
    "!src/__tests__/**",
    "!src/scripts/**",
    "!src/seed/**",
    "!src/index.ts",
  ],
  coverageReporters: ["text-summary", "lcov", "json-summary"],
};
