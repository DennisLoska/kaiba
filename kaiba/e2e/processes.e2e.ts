import type { Page } from "@playwright/test";
import type { WorldSnapshot } from "../src/shared/contracts.ts";
import { aProcess, SWEPT } from "../tests/client/processes.ts";
import { lowContrast } from "./contrast.ts";
import { expectNoOverflow, muteStream, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const card = (page: Page) => page.getByRole("region", { name: "Processes", exact: true });
const group = (page: Page, name: string) => card(page).getByRole("region", { name });

async function open(page: Page, processes?: WorldSnapshot["processes"]): Promise<void> {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({ ...body, processes }));
  await page.goto("/world");
}

test("the World page shows what Kaiba ended and what it only reports", async ({ page }, testInfo) => {
  await open(page, SWEPT);
  await expect(card(page)).toContainText("1 running, 1 not certain");
  await expect(group(page, "Running").locator("[data-process]")).toHaveText(
    /bun dev.*in example-app, PID 4711.*child:43.*runs 2h 05m/s,
  );
  await expect(group(page, "Running").getByRole("link", { name: "example-app-42" })).toBeVisible();
  await expect(group(page, "Not certain, left alone")).toContainText("It was started in another PID namespace.");

  const ended = group(page, "Ended in the last day").locator("[data-process]");
  // What is over is only a count until somebody asks.
  await expect(group(page, "Ended in the last day")).toContainText("5");
  await expect(ended).toHaveCount(0);
  const more = card(page).getByRole("button", { name: "Show all 5" });
  await more.click();
  await expect(ended).toHaveCount(5);
  await expect(ended.first()).toHaveText(/node record\.mjs.*chrome, node\. It had to be killed\..*3 minutes ago/s);
  await expect(card(page).getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");
  await expectNoOverflow(page);
  expect(await lowContrast(card(page))).toEqual([]);
  await shot(page, testInfo, "processes");
});

test("a dry run says what would be ended", async ({ page }) => {
  const orphan = aProcess("b", { reason: "session", processes: ["chrome"] });
  await open(page, { ...SWEPT, dry_run: true, running: [], orphans: [orphan], ended: [], reported: [] });
  await expect(card(page)).toContainText("0 running, 1 left over, dry run");
  await expect(group(page, "Would be ended")).toContainText("The session that started it is gone: chrome.");
});

test("without anything, it is one line, and before the first sweep there is no card", async ({ page }) => {
  await open(page, { dry_run: false, running: [], orphans: [], ended: [], reported: [] });
  await expect(card(page)).toContainText("0 running");
  expect((await card(page).boundingBox())?.height).toBeLessThan(70);
  await page.unroute("**/api/world");
  await page.reload();
  await expect(page.getByRole("region", { name: "Waiting", exact: true })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});
