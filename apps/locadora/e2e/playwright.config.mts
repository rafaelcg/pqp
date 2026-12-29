import { defineConfig } from "@playwright/test";

/**
 * Locadora in a real sandboxed frame, under its real CSP, with generated test
 * patterns (never games) and a canary server that must see nothing. Three
 * engines locally; in CI (which only installs Chromium) just Chromium.
 *
 *   pnpm --filter @pqp-apps/locadora e2e
 */
const everyEngine = !process.env.CI;

/*
 * CI runs this suite in two jobs, one test at a time in each (the emulators draw in software and starve when two run
 * side by side). `LOCADORA_E2E_PART=main` is the big file, `rest` is every OTHER spec, so a new file always runs in
 * one of them. Unset, the whole suite.
 */
const BIG = "**/locadora.spec.mts";
const part = process.env.LOCADORA_E2E_PART;
if (part !== undefined && part !== "main" && part !== "rest") {
  throw new Error(`LOCADORA_E2E_PART is "${part}", not "main" or "rest"`);
}

export default defineConfig({
  testDir: ".",
  testMatch: part === "main" ? BIG : "**/*.spec.mts",
  testIgnore: part === "rest" ? BIG : [],
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: { trace: "off", video: "off", screenshot: "off" },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    ...(everyEngine
      ? [
          { name: "webkit", use: { browserName: "webkit" as const } },
          { name: "firefox", use: { browserName: "firefox" as const } },
        ]
      : []),
  ],
});
