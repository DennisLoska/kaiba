import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Each checkout gets its own port, so parallel worktrees do not test each other's build. The range is
// below the ports that Linux gives to outgoing connections, so a running browser cannot take it.
const checkout = createHash("sha256").update(import.meta.dirname).digest().readUInt16BE(0);
const port = 23_000 + (checkout % 2_000);

// GitHub-hosted runners install the browser build that Playwright pins, so they skip /usr/bin.
const useSystem =
  process.platform === "linux" && process.env.RUNNER_ENVIRONMENT !== "github-hosted";
const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  useSystem ? "/usr/bin/chromium" : undefined,
].find((path) => path && existsSync(path));

// Chromium puts a socket 45 characters below TMPDIR, and Linux allows 107 for its whole path. A longer
// TMPDIR gets a short link for this run, so the files still end up where the caller wants them. The
// workers inherit it, so only the main process gets here.
if (process.platform === "linux" && tmpdir().length > 62) useShortLink(resolve(tmpdir()));

function useShortLink(target: string): void {
  const directory = mkdtempSync("/tmp/kaiba-");
  const link = join(directory, "t");
  symlinkSync(target, link);
  process.env.TMPDIR = link;
  process.on("exit", () => {
    unlinkSync(link);
    rmdirSync(directory);
  });
}

const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } };
const mobile = { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } };

export default defineConfig({
  testDir: "e2e",
  // `bun test` only picks up *.test.ts and *.spec.ts, so it skips these files.
  testMatch: "**/*.e2e.ts",
  outputDir: ".verify/playwright",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // Several checkouts test at the same time on one machine. `epic-gate run` says how many fit.
  workers: Number(process.env.KAIBA_WORKERS) || 4,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    launchOptions: { executablePath },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop-light", use: { ...desktop, colorScheme: "light" } },
    { name: "desktop-dark", use: { ...desktop, colorScheme: "dark" } },
    { name: "mobile-light", use: { ...mobile, colorScheme: "light" } },
    { name: "mobile-dark", use: { ...mobile, colorScheme: "dark" } },
  ],
  webServer: {
    command: `bun run build:e2e && bunx vite build --mode e2e -c e2e/panel/vite.config.ts && bun e2e/fixture-server.ts ${port}`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    timeout: 120_000,
  },
});
