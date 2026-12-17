import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

// The real journey global setup and teardown, without an app or browser:
// tests/e2e-unsigned-git.bounded.test.ts proves worker git commands run unsigned.
export default defineConfig({
  testDir: import.meta.dirname,
  testMatch: "seed.pw.ts",
  tsconfig: resolve(import.meta.dirname, "../../../tsconfig.node.json"),
  globalSetup: "../../e2e/globalSetup.ts",
  outputDir: process.env.INFINITARY_FIXTURE_OUTPUT,
  workers: 1,
  retries: 0,
  reporter: "line",
});
