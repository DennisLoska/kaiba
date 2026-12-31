import type { Locator, Page } from "@playwright/test";
import type { SystemSnapshot } from "@pelen/kit/system";
import { expectNoOverflow, isDark, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const host = (page: Page) => page.getByRole("region", { name: "Host" });
const strip = (page: Page) =>
  page.getByRole("banner").getByRole("link", { name: /^Resources of the host/ });
const live = (page: Page) => page.getByRole("banner").getByText("Live", { exact: true });
const tab = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("link", { name, exact: true });

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element is not visible");
  return box;
}

test("opens from its address and after a hard reload, with every reading", async ({
  page,
}, testInfo) => {
  await page.goto("/resources");
  for (const load of ["direct", "reload"]) {
    if (load === "reload") expect((await page.reload())?.status()).toBe(200);
    await expect(page).toHaveURL("/resources");
    await expect(page).toHaveTitle("Resources · Prime");
    await expect(page.getByRole("heading", { level: 1, name: "Resources" })).toBeVisible();
    await expect(tab(page, "Resources")).toHaveAttribute("aria-current", "page");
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
  await shot(page, testInfo, "resources");
});

test("the tabs lead from the dashboard to the resources, to an epic and back", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "World state" })).toBeVisible();
  // The dashboard has no host section any more.
  await expect(host(page)).toHaveCount(0);
  await expect(page.getByRole("navigation").getByRole("link")).toHaveText([
    "Dashboard",
    "Resources",
  ]);
  await tab(page, "Resources").click();
  await expect(page).toHaveURL("/resources");
  await expect(host(page)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Epics" })).toBeVisible();

  await page.getByRole("link", { name: "Canvas of example-app-42" }).click();
  await expect(page.getByRole("navigation").getByRole("link")).toHaveText([
    "Dashboard",
    "Resources",
    "Canvas",
    "Sequence",
    "Summary",
  ]);
  await expectNoOverflow(page);
  await tab(page, "Resources").click();
  await expect(host(page)).toBeVisible();
  await tab(page, "Dashboard").click();
  await expect(page).toHaveTitle("Prime");
});

test("every page and tab shares one connection for the readings", async ({ page }) => {
  let snapshots = 0;
  let streams = 0;
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/system") snapshots += 1;
    if (pathname === "/api/system/stream") streams += 1;
  });
  await page.goto("/resources");
  await expect(host(page).getByText("37.0%")).toBeVisible();
  for (const name of ["Dashboard", "Resources", "Dashboard", "Resources"]) {
    await tab(page, name).click();
    await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
  }
  // The latest reading is still there, so the page does not start empty.
  await expect(host(page).getByText("37.0%")).toBeVisible();
  expect(streams).toBe(1);
  expect(snapshots).toBeLessThanOrEqual(1);
});

test.describe("the strip in the header", () => {
  test("is as wide as its content, next to the live badge, and leads to the resources", async ({
    page,
  }, testInfo) => {
    test.skip(isMobile(testInfo));
    await page.goto("/");
    await expect(strip(page)).toContainText(/CPU\s*37\.0%.*RAM\s*80\.0 GiB.*GPU\s*40\.0%/s);
    await expect(live(page)).toBeVisible();
    await expect(page.getByRole("main").getByText("37.0%")).toHaveCount(0);

    const [link, badge, header] = await Promise.all([
      boxOf(strip(page)),
      boxOf(live(page)),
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
    await expect(page).toHaveURL("/resources");
    await expect(host(page)).toBeVisible();
    // Neither the click nor the other page moves it.
    await expect.poll(() => boxOf(strip(page))).toEqual(link);
  });

  test("leads there from an epic with the keyboard, too", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo));
    await page.goto("/epics/example-app-42/summary");
    await strip(page).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/resources");
  });

  for (const path of ["/", "/resources", "/epics/example-app-42/canvas"]) {
    test(`leaves room for one row on every screen, on ${path}`, async ({ page }, testInfo) => {
      test.skip(isMobile(testInfo));
      await page.goto(path);
      await expect(live(page)).toBeVisible();
      const needed = path.startsWith("/epics") ? 1280 : 1024;
      for (const width of [320, 390, 767, 768, 1023, 1024, 1279, 1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(strip(page)).toBeVisible({ visible: width >= needed });
        await expectNoOverflow(page);
        expect((await boxOf(page.getByRole("banner"))).height, `${width}`).toBeLessThan(60);
        const tabs = page.getByRole("navigation").getByRole("list");
        const cut = await tabs.evaluate((list) => list.scrollWidth - list.clientWidth);
        expect(cut, `${width}`).toBe(0);
      }
    });
  }

  test("is not there on a phone, where the tab leads to the resources", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobile(testInfo));
    await page.goto("/");
    await expect(live(page)).toBeVisible();
    await expect(strip(page)).toBeHidden();
    await tab(page, "Resources").click();
    await expect(host(page)).toBeVisible();
    await expectNoOverflow(page);
  });
});

test("a GPU, or none, changes what the strip shows", async ({ page, request }, testInfo) => {
  test.skip(isMobile(testInfo));
  const reading = (await (await request.get("/api/system")).json()) as SystemSnapshot;
  await patchJson<SystemSnapshot>(page, "/api/system", (body) => ({ ...body, gpus: [] }));
  const body = `event: snapshot\ndata: ${JSON.stringify({ ...reading, gpus: [] })}\n\n`;
  await page.route("**/api/system/stream", (route) =>
    route.fulfill({ contentType: "text/event-stream", body }),
  );
  await page.goto("/");
  await expect(strip(page)).toContainText("CPU");
  await expect(strip(page)).not.toContainText("GPU");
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
  await page.goto("/resources");
  const old = /Last reading at \d\d:\d\d:\d\d$/;
  await expect(host(page).getByText(old)).toBeVisible();
  await expect(host(page).getByText("37.0%")).toBeVisible();
  if (!isMobile(testInfo)) await expect(strip(page)).toHaveAccessibleName(old);
  await expectNoOverflow(page);
  await shot(page, testInfo, "resources-old-reading");
});

test.describe("without the server", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });

  test("the readings are unavailable, and they come back", async ({ page }, testInfo) => {
    let down = true;
    await page.route("**/api/system{,/stream}", (route) =>
      down ? route.fulfill({ status: 502 }) : route.continue(),
    );
    await page.goto("/resources");
    await expect(page.getByText("Host readings are unavailable")).toBeVisible();
    await expect(strip(page)).toHaveCount(0);
    await expectNoOverflow(page);
    await shot(page, testInfo, "resources-lost");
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
