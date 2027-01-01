import type { Page } from "@playwright/test";
import type { WorldSnapshot } from "../src/shared/contracts.ts";
import { BUSY } from "../tests/client/cpu-queue.ts";
import { lowContrast } from "./contrast.ts";
import { expectNoOverflow, muteStream, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const queue = (page: Page) => page.getByRole("region", { name: "CPU queue", exact: true });
const job = (page: Page, id: string) => queue(page).locator(`[data-job="${id.repeat(12)}"]`);

async function open(page: Page, path: string, cpu?: WorldSnapshot["cpu"]): Promise<void> {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({ ...body, cpu }));
  await page.goto(path);
}

test("the World page shows who runs, who waits and for how long", async ({ page }, testInfo) => {
  await open(page, "/world", BUSY);
  await expect(queue(page)).toContainText("20 / 24 threads in use, 8 kept free of jobs");
  await expect(queue(page)).toContainText("4 threads for emulators that run outside of the queue.");
  const states = await queue(page).locator("[data-job]").evaluateAll((all) =>
    all.map((one) => one.getAttribute("data-state")),
  );
  expect(states).toEqual(["running", "running", "running", "waiting", "waiting"]);
  await expect(job(page, "a")).toContainText("Emulator in example-app on emulator-5554");
  await expect(job(page, "b")).toHaveText(/bunx playwright.*Browser tests in example-app.*child:43.*8 threads.*runs/s);
  await expect(job(page, "b").getByRole("link", { name: "example-app-42" })).toBeVisible();
  await expect(job(page, "c")).toContainText("No hard ceiling on this host");
  await expect(job(page, "b")).not.toContainText("No hard ceiling");
  await expect(job(page, "d")).toHaveText(/needs 6 to 8.*waits/s);
  await expect(job(page, "e")).toContainText("needs 2");

  const time = job(page, "d").locator("time");
  const before = (await time.textContent()) ?? "";
  await expect(time).not.toHaveText(before);
  await expectNoOverflow(page);
  expect(await lowContrast(queue(page))).toEqual([]);
  await shot(page, testInfo, "cpu-queue");
});

test("an idle queue is one line", async ({ page }) => {
  await open(page, "/world", { ...BUSY, used: 0, outside: 0, jobs: [] });
  await expect(queue(page)).toContainText("0 / 24 threads in use");
  expect((await queue(page).boundingBox())?.height).toBeLessThan(70);
});

test("without a queue there is no card", async ({ page }) => {
  await open(page, "/world");
  await expect(page.getByRole("region", { name: "Waiting", exact: true })).toBeVisible();
  await expect(queue(page)).toHaveCount(0);
});

test("the world panel has a row for it that leads to the card", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("kaiba:world-panel", JSON.stringify({ open: true, rows: { "cpu-queue": true } })),
  );
  // The panel has only the stream.
  await page.route("**/api/stream", async (route) => {
    const world: WorldSnapshot = await (await page.request.get("/api/world")).json();
    const body = `event: world\ndata: ${JSON.stringify({ ...world, cpu: BUSY })}\n\n`;
    await route.fulfill({ contentType: "text/event-stream", body });
  });
  await page.goto("/e2e/panel/index.html");
  const row = page.locator('[data-row="cpu-queue"]');
  await expect(row).toHaveText(/CPU queue\s*20\/24, 2 waiting/);
  await expect(row).toHaveAccessibleName(
    /^CPU queue: 20\/24, 2 waiting, 20 of 24 threads in use; running: emulator \(4 threads\), bunx playwright \(8 threads\), bun test \(4 threads\); waiting: bunx playwright \(\d+m\), a-build-script-with-a-long-name \(\d+m\)(, old reading)?$/,
  );
  expect(await row.locator("span").evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth).length)).toBe(0);
  await expect(row).toHaveAttribute("href", "/world#world-cpu-queue");
});
