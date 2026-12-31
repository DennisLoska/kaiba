import type { Page } from "@playwright/test";
import { isDark } from "./pages.ts";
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
  await navLink(page, "Resources").click();
  await expect(page.getByRole("heading", { level: 1, name: "Resources" })).toBeVisible();
  await expect(navLink(page, "Canvas")).toHaveCount(0);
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
  for (const path of ["/", "/resources", "/api/epics", "/api/stream", "/api/system", "/api/system/stream"]) {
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
