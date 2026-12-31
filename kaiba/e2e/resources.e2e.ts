import type { Locator, Page } from "@playwright/test";
import type { SystemSnapshot } from "@pelen/kit/system";
import type { EpicListResponse } from "../src/shared/contracts.ts";
import { expectNoOverflow, isDark, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const host = (page: Page) => page.getByRole("region", { name: "Host" });
const strip = (page: Page) =>
  page.getByRole("banner").getByRole("link", { name: /^World, with the resources of the host/ });
const live = (page: Page) => page.getByRole("banner").getByText("Live", { exact: true });
const tab = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("link", { name, exact: true });

/** The width of the screen from which the header has room for the strip, on every page. */
const STRIP_FROM = 1280;
/** An icon, the start of the title and the arrow. */
const MIN_SWITCHER = 72;

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element is not visible");
  return box;
}

test("opens from its address and after a hard reload, with every reading", async ({
  page,
}, testInfo) => {
  await page.goto("/world");
  for (const load of ["direct", "reload"]) {
    if (load === "reload") expect((await page.reload())?.status()).toBe(200);
    await expect(page).toHaveURL("/world");
    await expect(page).toHaveTitle("World · Kaiba");
    await expect(page.getByRole("heading", { level: 1, name: "World" })).toBeVisible();
    await expect(tab(page, "World")).toHaveAttribute("aria-current", "page");
    await expect(tab(page, "Dashboard")).not.toHaveAttribute("aria-current");
    // Both GPUs, and the readings of the fixture.
    for (const text of ["37.0%", "Example dedicated GPU", "Example integrated GPU", "62.5%"]) {
      await expect(host(page).getByText(text).first()).toBeVisible();
    }
    await expect(host(page).getByRole("progressbar", { name: /Example/ })).toHaveCount(2);
    await expect(host(page).getByText("Storage")).toBeVisible();
  }
  await expect(page.locator("html")).toHaveCSS("color-scheme", isDark(testInfo) ? "dark" : "light");
  await expect(live(page)).toBeVisible();
  await expectNoOverflow(page);
  await shot(page, testInfo, "world");
});

test("the old address is replaced, and back never returns to it", async ({ page }) => {
  await page.goto("/");
  const entries = () => page.evaluate(() => window.history.length);
  const start = await entries();
  await page.goto("/resources");
  await expect(page).toHaveURL("/world");
  await expect(host(page)).toBeVisible();
  expect(await entries()).toBe(start + 1);
  await page.reload();
  await expect(page).toHaveURL("/world");
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1, name: "Epics" })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL("/world");
  await expect(host(page)).toBeVisible();

  await page.goto("/resources/?from=note");
  await expect(page).toHaveURL("/world?from=note");
  await expect(page).toHaveTitle("World · Kaiba");

  // An entry of the history that is older than the new address.
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Epics" })).toBeVisible();
  const before = await entries();
  await page.evaluate(() => {
    window.history.pushState(null, "", "/resources?from=link");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveURL("/world?from=link");
  await expect(host(page)).toBeVisible();
  expect(await entries()).toBe(before + 1);
  await page.goBack();
  await expect(page).toHaveURL("/");
});

test("the tabs lead from the dashboard to the world, to an epic and back", async ({ page }) => {
  await page.goto("/");
  // The dashboard has no host section any more.
  await expect(host(page)).toHaveCount(0);
  await tab(page, "World").click();
  await expect(page).toHaveURL("/world");
  await expect(host(page)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Epics" })).toBeVisible();

  await page.getByRole("link", { name: "Canvas of example-app-42" }).click();
  await expectNoOverflow(page);
  await tab(page, "World").click();
  await expect(host(page)).toBeVisible();
  await tab(page, "Dashboard").click();
  await expect(page).toHaveTitle("Kaiba");
});

test("every page and tab shares one connection for the readings", async ({ page }) => {
  let snapshots = 0;
  let streams = 0;
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/system") snapshots += 1;
    if (pathname === "/api/system/stream") streams += 1;
  });
  await page.goto("/world");
  await expect(host(page).getByText("37.0%")).toBeVisible();
  for (const name of ["Dashboard", "World", "Dashboard", "World"]) {
    await tab(page, name).click();
    await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
  }
  // The latest reading is still there, so the page does not start empty.
  await expect(host(page).getByText("37.0%")).toBeVisible();
  expect(streams).toBe(1);
  // The stream starts with the latest reading, so nothing asks for it separately.
  expect(snapshots).toBe(0);
});

test.describe("the strip in the header", () => {
  test("is as wide as its content, next to the live badge, and leads to the world", async ({
    page,
  }, testInfo) => {
    test.skip(isMobile(testInfo));
    await page.goto("/");
    await expect(strip(page)).toContainText(/CPU\s*37\.0%.*RAM\s*80\.0 GiB.*GPU\s*40\.0%/s);
    await expect(live(page)).toBeVisible();
    await expect(page.getByRole("main").getByText("37.0%")).toHaveCount(0);

    const [link, badge, header] = await Promise.all([
      boxOf(strip(page)),
      boxOf(page.getByRole("banner").getByRole("status")),
      boxOf(page.getByRole("banner")),
    ]);
    const gap = badge.x - (link.x + link.width);
    expect(gap).toBeGreaterThanOrEqual(4);
    expect(gap).toBeLessThanOrEqual(16);
    expect(Math.abs(link.y + link.height / 2 - (badge.y + badge.height / 2))).toBeLessThan(2);
    expect(link.height).toBeLessThan(32);
    expect(header.height).toBeLessThan(60);
    // Nothing but the padding and the border is left over around the readings.
    const spare = await strip(page).evaluate((element) => {
      const readings = [...element.querySelectorAll("[data-metric]")]
        .map((metric) => metric.getBoundingClientRect())
        .filter(({ width }) => width > 0);
      const left = Math.min(...readings.map((box) => box.left));
      const right = Math.max(...readings.map((box) => box.right));
      return element.getBoundingClientRect().width - (right - left);
    });
    expect(spare).toBeLessThan(30);

    await strip(page).click();
    await expect(page).toHaveURL("/world");
    await expect(host(page)).toBeVisible();
    // Neither the click nor the other page moves it.
    await expect.poll(() => boxOf(strip(page))).toEqual(link);
  });

  test("leads there from an epic with the keyboard, too", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo));
    await page.goto("/epics/example-app-42/summary");
    await strip(page).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/world");
  });

  const switcher = (page: Page) =>
    page.getByRole("banner").getByRole("button", { name: /^Epic: A very long title/ });

  for (const path of ["/", "/world", "/epics/example-app-42/canvas"]) {
    for (const status of ["Live", "Reconnecting"]) {
      test.describe(() => {
        test.use({ allowedProblems: status === "Live" ? [] : [/Failed to load resource/] });

        test(`leaves room for one row on every screen, on ${path} while ${status}`, async ({
          page,
        }, testInfo) => {
          test.skip(isMobile(testInfo));
          if (status !== "Live") {
            await page.route("**/api/stream", (route) => route.fulfill({ status: 502 }));
          }
          await patchJson<EpicListResponse>(page, "/api/epics", ({ epics }) => ({
            epics: epics.map((epic) => ({
              ...epic,
              title: "A very long title that no header has room for, not even a very wide one",
              // With a problem, the switcher has one more icon to fit in.
              status: "blocked",
            })),
          }));
          await page.goto(path);
          await expect(page.getByRole("banner").getByText(status, { exact: true })).toBeVisible();
          // The readings, not their placeholder.
          await expect(strip(page)).toContainText("GPU");
          for (const width of [320, 360, 390, 767, 768, 1023, 1024, 1279, 1280, 1440]) {
            await page.setViewportSize({ width, height: 800 });
            await expect(strip(page)).toBeVisible({ visible: width >= STRIP_FROM });
            await expectNoOverflow(page);
            expect((await boxOf(page.getByRole("banner"))).height, `${width}`).toBeLessThan(60);
            const cut = await page
              .getByRole("navigation")
              .getByRole("list")
              .evaluate((list) =>
                [list, ...list.querySelectorAll("span")]
                  .filter((element) => element.scrollWidth > element.clientWidth)
                  .filter((element) => getComputedStyle(element).display !== "inline")
                  .map((element) => element.textContent),
              );
            expect(cut, `${width}`).toEqual([]);
            // The first to shrink, but never to nothing, and never into its neighbors.
            const [button, brand, badge] = await Promise.all([
              boxOf(switcher(page)),
              boxOf(page.getByRole("banner").getByRole("link", { name: "Kaiba", exact: true })),
              boxOf(page.getByRole("banner").getByRole("status")),
            ]);
            expect(button.width, `${width}`).toBeGreaterThanOrEqual(MIN_SWITCHER);
            expect(button.x, `${width}`).toBeGreaterThanOrEqual(brand.x + brand.width);
            expect(button.x + button.width, `${width}`).toBeLessThanOrEqual(badge.x);
          }
        });
      });
    }
  }

  test("has its place before the first reading, and keeps the focus", async ({
    page,
  }, testInfo) => {
    test.skip(isMobile(testInfo));
    const answer = Promise.withResolvers<void>();
    await page.route("**/api/system/stream", async (route) => {
      await answer.promise;
      await route.continue();
    });
    await page.goto("/");
    await expect(live(page)).toBeVisible();
    await strip(page).focus();
    const before = await boxOf(strip(page));
    answer.resolve();
    await expect(strip(page)).toContainText("GPU");
    await expect(strip(page)).toBeFocused();
    const after = await boxOf(strip(page));
    expect(Math.abs(after.x - before.x)).toBeLessThan(4);
    expect(after.height).toBe(before.height);
  });

  test("is not there on a phone, where the tab leads to the world", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobile(testInfo));
    await page.goto("/");
    await expect(live(page)).toBeVisible();
    await expect(strip(page)).toBeHidden();
    await tab(page, "World").click();
    await expect(host(page)).toBeVisible();
    await expectNoOverflow(page);
  });
});

test("the strip leaves out the storage, and a GPU that is not there", async ({
  page,
  request,
}, testInfo) => {
  test.skip(isMobile(testInfo));
  const reading = (await (await request.get("/api/system")).json()) as SystemSnapshot;
  const disks = reading.disks.map((disk) => ({
    ...disk,
    readBytesPerSec: 5_000_000,
    writeBytesPerSec: 1_000_000,
  }));
  const body = `event: snapshot\ndata: ${JSON.stringify({ ...reading, disks, gpus: [] })}\n\n`;
  await page.route("**/api/system/stream", (route) =>
    route.fulfill({ contentType: "text/event-stream", body }),
  );
  await page.goto("/");
  await expect(strip(page).locator('[data-metric="cpu"]')).toBeVisible();
  await expect(strip(page).locator('[data-metric="gpu"]')).toHaveCount(0);
  await expect(strip(page).locator('[data-metric="disk"]')).toHaveCount(1);
  await expect(strip(page).locator('[data-metric="disk"]')).toBeHidden();
});

test("a hidden tab lets go of the readings, and gets them back", async ({ page }) => {
  const streams: string[] = [];
  const isStream = (url: string) => new URL(url).pathname === "/api/system/stream";
  page.on("request", (request) => {
    if (isStream(request.url())) streams.push("open");
  });
  page.on("requestfailed", (request) => {
    if (isStream(request.url())) streams.push("closed");
  });
  const hide = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await page.goto("/world");
  await expect(host(page).getByText("37.0%")).toBeVisible();
  await hide(true);
  await expect.poll(() => streams).toEqual(["open", "closed"]);
  await expect(host(page).getByText(/^Last reading at/)).toBeVisible();
  await hide(false);
  await expect(host(page).getByText(/^Last reading at/)).toHaveCount(0);
  expect(streams).toEqual(["open", "closed", "open"]);
});

test("an old reading of the host says from when it is", async ({ page, request }, testInfo) => {
  const reading = await (await request.get("/api/system")).text();
  let connections = 0;
  await page.route("**/api/system/stream", async (route) => {
    connections += 1;
    // One reading, and then nothing any more.
    if (connections > 1) return;
    const body = `event: snapshot\ndata: ${reading}\n\n`;
    await route.fulfill({ contentType: "text/event-stream", body });
  });
  await page.goto("/world");
  const old = /Last reading at \d\d:\d\d:\d\d$/;
  await expect(host(page).getByText(old)).toBeVisible();
  await expect(host(page).getByText("37.0%")).toBeVisible();
  if (!isMobile(testInfo)) await expect(strip(page)).toHaveAccessibleName(old);
  await expectNoOverflow(page);
  await shot(page, testInfo, "world-old-reading");
});

test.describe("without the server", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });

  test("the readings are unavailable, and they come back", async ({ page }, testInfo) => {
    let down = true;
    await page.route("**/api/system{,/stream}", (route) =>
      down ? route.fulfill({ status: 502 }) : route.continue(),
    );
    await page.goto("/world");
    await expect(page.getByText("Host readings are unavailable")).toBeVisible();
    await expect(strip(page)).toHaveCount(0);
    await expectNoOverflow(page);
    await shot(page, testInfo, "world-lost");
    down = false;
    await expect(host(page).getByText("37.0%")).toBeVisible({ timeout: 15_000 });
    if (!isMobile(testInfo)) await expect(strip(page)).toContainText("37.0%");
  });
});

test("on a phone the tabs are large enough", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo));
  await page.goto("/epics/example-app-42/canvas");
  for (const link of await page.getByRole("navigation").getByRole("link").all()) {
    const { width, height } = await boxOf(link);
    expect(height).toBeGreaterThanOrEqual(44);
    expect(width).toBeGreaterThanOrEqual(44);
  }
});
