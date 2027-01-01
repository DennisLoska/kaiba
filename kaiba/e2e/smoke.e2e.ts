import type { Page } from "@playwright/test";
import { isDark, isMobile } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "/epics/example-app-42";
const VIEWS = ["canvas", "sequence", "summary"] as const;

/** The navigation that is visible: tabs in the header, or the bar at the bottom of a phone. */
const navLink = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("link", { name, exact: true });
const live = (page: Page) => page.getByRole("banner").getByText("Live", { exact: true });

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
}

test("the shell renders in the color scheme of the system", async ({ page }, testInfo) => {
  await page.goto("/");
  const dark = testInfo.project.name.endsWith("dark");
  await expect(page).toHaveTitle("Kaiba");
  await expect(page.locator("html")).toHaveAttribute("data-theme", dark ? "matte-black" : "light");
  await expect(page.getByRole("heading", { level: 1, name: "Epics" })).toBeVisible();
  await expect(live(page)).toBeVisible();
  await expectNoOverflow(page);
  await page.screenshot({ path: `.verify/screenshots/dashboard-${testInfo.project.name}.png` });
});

test("a click leads from the dashboard through every view and back", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await page.getByRole("link", { name: /Offline mode for the example app/ }).click();
  for (const view of VIEWS) {
    const label = view.charAt(0).toUpperCase() + view.slice(1);
    await navLink(page, label).click();
    await expect(page).toHaveURL(`${EPIC}/${view}`);
    await expect(page).toHaveTitle(`${label} · example-app-42 · Kaiba`);
    await expect(navLink(page, label)).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("main")).toContainText("Offline mode for the example app");
    await expectNoOverflow(page);
    await page.screenshot({ path: `.verify/screenshots/${view}-${testInfo.project.name}.png` });
  }
  await page.goBack();
  await expect(page).toHaveURL(`${EPIC}/sequence`);
  await navLink(page, "World").click();
  await expect(page.getByRole("heading", { level: 1, name: "World" })).toBeVisible();
  await navLink(page, "Dashboard").click();
  await expect(page.getByRole("heading", { level: 1, name: "Epics" })).toBeVisible();
});

for (const view of VIEWS) {
  test(`${view} opens from its address`, async ({ page }) => {
    await page.goto(`${EPIC}/${view}`);
    await expect(page.getByRole("main")).toContainText("Offline mode for the example app");
    await expect(live(page)).toBeVisible();
  });
}

test("every page has the same six tabs, and those of the epic stay with it", async ({ page }) => {
  const tabs = page.getByRole("navigation").getByRole("link");
  const names = ["Dashboard", "World", "Chat", "Canvas", "Sequence", "Summary"];
  for (const path of ["/", "/world", "/settings", "/chat", `${EPIC}/summary`]) {
    await page.goto(path);
    await expect(tabs).toHaveText(names);
    await expect(page.getByRole("navigation").locator("[aria-disabled]")).toHaveCount(0);
    for (const view of VIEWS) {
      const label = view.charAt(0).toUpperCase() + view.slice(1);
      await expect(navLink(page, label)).toHaveAttribute("href", `${EPIC}/${view}`);
    }
  }
  await navLink(page, "World").click();
  await navLink(page, "Sequence").click();
  await expect(page).toHaveURL(`${EPIC}/sequence`);
  await page.goBack();
  await expect(page).toHaveURL("/world");
});

test("the settings are behind an icon in the header, on a phone as well", async ({ page }, testInfo) => {
  await page.goto("/world");
  const settings = page.getByRole("banner").getByRole("link", { name: "Settings", exact: true });
  await expect(settings).toBeVisible();
  await expect(settings).not.toHaveAttribute("aria-current");
  const box = await settings.boundingBox();
  const least = isMobile(testInfo) ? 44 : 32;
  expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(least);
  await settings.click();
  await expect(page).toHaveURL("/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expect(settings).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation").locator("[aria-current]")).toHaveCount(0);
  if (isMobile(testInfo)) await page.setViewportSize({ width: 320, height: 568 });
  await expect(settings).toBeInViewport({ ratio: 1 });
  await expectNoOverflow(page);
});

/** Off for everybody: it goes nowhere, is never the current page, and says so to a screen reader. */
async function expectEpicTabsOff(page: Page): Promise<void> {
  const tabs = page.getByRole("navigation").getByRole("link");
  await expect(tabs).toHaveText(["Dashboard", "World", "Chat", "Canvas", "Sequence", "Summary"]);
  const address = page.url();
  if (new URL(address).pathname === "/") {
    await expect(navLink(page, "Dashboard")).toHaveAttribute("aria-current", "page");
  }
  for (const name of ["Canvas", "Sequence", "Summary"]) {
    const tab = navLink(page, name);
    await expect(tab).toBeVisible();
    await expect(tab).toHaveAttribute("aria-disabled", "true");
    await expect(tab).not.toHaveAttribute("href");
    await expect(tab).not.toHaveAttribute("aria-current");
    await tab.click({ force: true });
    await tab.focus();
    await expect(tab).not.toBeFocused();
  }
  expect(page.url()).toBe(address);
}

test("without an epic its tabs are off, on the dashboard and on the world", async ({ page }) => {
  await page.route("**/api/epics", (route) => route.fulfill({ json: { epics: [] } }));
  for (const path of ["/", "/world"]) {
    await page.goto(path);
    const switcher = page.getByRole("banner").getByRole("button", { name: "No epics" });
    await expect(switcher).toBeDisabled();
    await expectEpicTabsOff(page);
    await expectNoOverflow(page);
  }
  // The keyboard goes right past the tabs that are off.
  await navLink(page, "Chat").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("navigation").getByRole("link")).toHaveCount(6);
  await expect(page.getByRole("navigation").locator(":focus")).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(navLink(page, "Chat")).toBeFocused();
});

test("before the first answer the epic tabs are off, and then they come on", async ({ page }) => {
  const answer = Promise.withResolvers<void>();
  await page.route("**/api/epics", async (route) => {
    await answer.promise;
    await route.continue();
  });
  await page.goto("/");
  const loading = page.getByRole("banner").getByRole("button", { name: "Epics loading" });
  await expect(loading).toBeDisabled();
  const before = await loading.boundingBox();
  await expectEpicTabsOff(page);
  answer.resolve();
  await expect(navLink(page, "Canvas")).toHaveAttribute("href", `${EPIC}/canvas`);
  // The place that was kept is as wide as the button.
  const after = await page.getByRole("banner").getByRole("button", { name: /^Epic: / }).boundingBox();
  expect(after).toEqual(before);
});

test("an epic in the address keeps its tabs while the list loads", async ({ page }) => {
  await page.route("**/api/epics", () => {});
  await page.goto(`${EPIC}/summary`);
  await expect(page.getByRole("main")).toContainText("Offline mode for the example app");
  await expect(navLink(page, "Canvas")).toHaveAttribute("href", `${EPIC}/canvas`);
});

test.describe("the dot of the connection", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });
  const badge = (page: Page) => page.getByRole("banner").getByRole("status");
  const dot = (page: Page) => badge(page).locator("[data-connection]");
  const LOST = "No connection for 30 seconds";

  test("is live, tries again, and is lost after 30 seconds, until it recovers", async ({
    page,
  }, testInfo) => {
    let down = false;
    await page.clock.install();
    await page.route("**/api/stream", (route) =>
      down ? route.fulfill({ status: 502 }) : route.continue(),
    );
    const picture = (name: string) =>
      badge(page).screenshot({ path: `.verify/screenshots/dot-${name}-${testInfo.project.name}.png` });
    await page.goto("/");
    await expect(badge(page).getByText("Live", { exact: true })).toBeVisible();
    await expect(dot(page)).toHaveAttribute("data-connection", "live");
    const live = await dot(page).evaluate((element) => getComputedStyle(element).backgroundColor);
    await picture("live");

    down = true;
    await page.reload();
    await expect(badge(page).getByText("Reconnecting", { exact: true })).toBeVisible();
    await expect(dot(page)).toHaveAttribute("data-connection", "trying");
    await expect(badge(page)).not.toContainText(LOST);
    const trying = await dot(page).evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(trying).not.toBe(live);
    await picture("trying");

    // The attempts in between do not start the count again.
    for (let seconds = 0; seconds < 25; seconds += 5) await page.clock.runFor(5_000);
    await expect(dot(page)).toHaveAttribute("data-connection", "trying");
    await page.clock.runFor(6_000);
    await expect(dot(page)).toHaveAttribute("data-connection", "lost");
    await expect(badge(page).getByText("Reconnecting", { exact: true })).toBeVisible();
    await expect(badge(page)).toContainText(LOST);
    await expect(badge(page)).toHaveAttribute("title", LOST);
    // A ring and no longer a disc, as red and orange look the same to some.
    await expect(dot(page)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(dot(page)).toHaveCSS("border-top-style", "solid");
    await picture("lost");

    down = false;
    await page.clock.runFor(45_000);
    await expect(badge(page).getByText("Live", { exact: true })).toBeVisible();
    await expect(dot(page)).toHaveAttribute("data-connection", "live");
    await expect(badge(page)).not.toContainText(LOST);
  });

  test("is lost, too, when the first connection never comes", async ({ page }) => {
    await page.clock.install();
    await page.route("**/api/stream", () => {});
    await page.goto("/");
    await expect(badge(page).getByText("Connecting", { exact: true })).toBeVisible();
    await expect(dot(page)).toHaveAttribute("data-connection", "trying");
    await page.clock.runFor(31_000);
    await expect(dot(page)).toHaveAttribute("data-connection", "lost");
    await expect(badge(page).getByText("Connecting", { exact: true })).toBeVisible();
    await expect(badge(page)).toContainText(LOST);
  });
});

test("the theme switcher changes to light and dark, and a reload keeps it", async ({ page }) => {
  await page.goto("/");
  const html = page.locator("html");
  for (const [name, theme, scheme] of [
    ["Light", "light", "light"],
    ["Matte Black", "matte-black", "dark"],
  ] as const) {
    await page.getByRole("button", { name: /theme/i }).click();
    await page.getByRole("radio", { name, exact: true }).click();
    await expect(html).toHaveAttribute("data-theme", theme);
    await expect(html).toHaveCSS("color-scheme", scheme);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", theme);
  }
});

test("the brand reads Kaiba, with its ai in blue", async ({ page }, testInfo) => {
  await page.goto("/");
  const brand = page.getByRole("banner").getByRole("link", { name: "Kaiba", exact: true });
  await expect(brand).toHaveText("Kaiba");
  await expect(brand.getByText("ai", { exact: true })).toHaveCSS(
    "color",
    isDark(testInfo) ? "rgb(56, 189, 248)" : "rgb(2, 132, 199)",
  );
});

test("Kaiba has the icon of the repo", async ({ page, request }) => {
  await page.goto("/");
  const favicon = await request.get("/favicon.svg");
  expect(favicon.headers()["content-type"]).toContain("image/svg+xml");
  expect(await favicon.text()).toContain('aria-label="Kaiba logo"');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
  const manifest = await (await request.get("/site.webmanifest")).json();
  const icon = await request.get(manifest.icons[0].src);
  expect(await icon.text()).toBe(await favicon.text());
});

test("an unknown address says so and leads back", async ({ page }) => {
  await page.goto("/epics/example-app-42/nothing");
  await expect(page.getByText("Page not found")).toBeVisible();
  await page.getByRole("button", { name: "Go to the dashboard" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Epics" })).toBeVisible();
});

test.describe("when something is missing", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });

  test("an unknown epic shows the answer of the server", async ({ page }) => {
    await page.goto("/epics/unknown-1/summary");
    await expect(page.getByRole("alert")).toContainText("There is no epic with this ID");
  });

  test("a lost stream is shown, and it recovers", async ({ page }) => {
    let down = true;
    let requests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/epics") requests += 1;
    });
    await page.route("**/api/stream", (route) =>
      down ? route.fulfill({ status: 502 }) : route.continue(),
    );
    await page.goto("/");
    await expect(page.getByRole("banner").getByText("Reconnecting")).toBeVisible();
    // Without the stream the page still loads over REST.
    await expect(page.getByRole("link", { name: /Offline mode/ })).toBeVisible();
    expect(requests).toBe(1);
    down = false;
    await expect(live(page)).toBeVisible({ timeout: 10_000 });
    // Whatever was missed meanwhile is loaded again.
    await expect.poll(() => requests).toBe(2);
  });
});

test("a message about an epic loads the list again, once for a burst", async ({ page }) => {
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/epics") requests += 1;
  });
  const listShown = Promise.withResolvers<void>();
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    connections += 1;
    // Only the first connection is answered. Reconnecting would load the list again, too.
    if (connections > 1) return;
    await listShown.promise;
    const changed = 'event: epic.changed\ndata: {"epic_id":"example-app-42","last_seq":80}\n\n';
    await route.fulfill({ contentType: "text/event-stream", body: changed.repeat(5) });
  });
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Offline mode/ })).toBeVisible();
  expect(requests).toBe(1);
  listShown.resolve();
  // One more when the stream opens, and one for the five messages.
  await expect.poll(() => requests).toBe(3);
  await page.waitForTimeout(400);
  expect(requests).toBe(3);
});

test("the fixture server follows the contract", async ({ request }) => {
  const get = async (path: string) => {
    const response = await request.get(path);
    return { status: response.status(), body: await response.json() };
  };
  expect(await get("/api/health")).toMatchObject({ status: 200, body: { service: "kaiba" } });
  expect((await get("/api/epics")).body.epics).toHaveLength(1);
  expect((await get("/api/epics/example-app-42")).body.state.seq).toBe(80);
  expect((await get("/api/epics/example-app-42/summary")).body.status).toBe("shipped");
  expect((await get("/api/world")).body.leases).toHaveLength(4);
  expect((await get("/api/system")).body.gpus).toHaveLength(2);

  const page = (await get("/api/epics/example-app-42/events?after=10&limit=5")).body;
  expect(page.events.map(({ seq }: { seq: number }) => seq)).toEqual([11, 12, 13, 14, 15]);
  expect(page).toMatchObject({ last_seq: 80, has_more: true });
  const last = (await get("/api/epics/example-app-42/events?after=75&limit=5")).body;
  expect(last).toMatchObject({ has_more: false });

  const asset = await request.get("/api/epics/example-app-42/assets/dashboard-light.svg");
  expect(asset.headers()).toMatchObject({
    "content-type": "image/svg+xml",
    "x-content-type-options": "nosniff",
    "content-security-policy": expect.stringContaining("sandbox"),
  });

  for (const [path, status] of [
    ["/api/epics/unknown-1", 404],
    ["/api/epics/unknown-1/events", 404],
    ["/api/epics/example-app-42/assets/%2e%2e%2fexecutive-summary.json", 404],
    ["/api/epics/example-app-42/events?limit=0", 400],
    ["/api/epics/example-app-42/events?limit=1001", 400],
    ["/api/epics/example-app-42/events?after=-1", 400],
    ["/api/nothing", 404],
  ] as const) {
    const answer = await get(path);
    expect(answer, path).toEqual({ status, body: { error: expect.any(String) } });
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const path of ["/", "/api/epics", "/api/nothing"]) {
      expect((await request.fetch(path, { method })).status(), `${method} ${path}`).toBe(405);
    }
  }
  const pages = ["/", "/world", "/resources"];
  for (const path of [...pages, "/api/epics", "/api/stream", "/api/system", "/api/system/stream"]) {
    expect((await request.fetch(path, { method: "HEAD" })).status(), path).toBe(200);
  }
});

test("the stream resumes after the last event ID", async ({ page }) => {
  await page.goto("/");
  const read = (lastEventId: string | null) =>
    page.evaluate(async (id) => {
      const response = await fetch("/api/stream", { headers: id ? { "Last-Event-ID": id } : {} });
      const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      while (reader && !text.includes("event: world")) text += (await reader.read()).value ?? "";
      await reader?.cancel();
      return [...text.matchAll(/^id: (\d+)$/gm)].map(([, seq]) => Number(seq));
    }, lastEventId);
  expect(await read("77")).toEqual([78, 79, 80]);
  expect(await read(null)).toEqual([]);
});
