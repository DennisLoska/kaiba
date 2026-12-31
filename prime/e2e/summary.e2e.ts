import type { Page } from "@playwright/test";
import type { EpicDetail, ExecutiveSummary } from "../src/shared/contracts.ts";
import { expectNoOverflow, isDark, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const PATH = "/epics/example-app-42/summary";
const API = "/api/epics/example-app-42";
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const images = (page: Page) => section(page, "Showcase").locator("figure img");
const patchSummary = (page: Page, change: Partial<ExecutiveSummary>) =>
  patchJson<ExecutiveSummary>(page, `${API}/summary`, (body) => ({ ...body, ...change }));

test("shows every part of the summary", async ({ page }, testInfo) => {
  await page.goto(PATH);
  const hero = page.getByRole("main").locator(".summary-hero");
  await expect(hero.getByRole("heading", { level: 1 })).toHaveText(
    "Offline mode for the example app",
  );
  for (const text of [
    "Shipped",
    "Nothing is lost when two tabs edit at once.",
    "example/app, example/docs",
    "pre-offline-mode-2026-01-05",
    "d594c2c",
  ]) {
    await expect(hero).toContainText(text);
  }
  // The summary was published before the epic closed, so the time comes from the state.
  await expect(hero.locator("time")).toHaveAttribute("datetime", "2026-01-05T13:23:00.960Z");

  const kpis = section(page, "Key figures").getByRole("listitem");
  await expect(kpis).toHaveCount(4);
  await expect(kpis.first()).toContainText(/Issues shipped.*Good.*4/s);

  const delta = (name: string) => page.locator(`[data-delta="${name}"]`);
  await expect(delta("Cold start")).toContainText(/Improved.*-59\.3%.*2,140 ms.*870 ms/s);
  await expect(delta("Tests")).toContainText(/Improved.*\+27\.6%/s);
  await expect(delta("CI time")).toContainText(/Worse.*\+4\.6%/s);

  const prs = section(page, "Merged pull requests");
  const link = prs.getByRole("link", { name: "Pull request 51 of example/app" });
  await expect(link).toHaveAttribute("href", "https://github.com/example/app/pull/51");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(prs.getByText("79f16e2").filter({ visible: true })).toBeVisible();
  await expect(prs.getByText("No CI").filter({ visible: true })).toBeVisible();
  await expect(prs.getByText("Animate the sync icon").filter({ visible: true })).toBeVisible();

  await expect(section(page, "Breakthroughs")).toContainText("One lock per tab");
  const health = section(page, "Live health checks");
  await expect(health.getByRole("link", { name: "app.example.com" })).toHaveAttribute(
    "href",
    "https://app.example.com/",
  );
  await expect(health).toContainText(/Import worker.*Not checked.*Unknown/s);
  await expect(section(page, "Owner notes").getByRole("listitem")).toHaveCount(2);
  await expect(page.getByText("Not recorded")).toHaveCount(0);

  for (const image of await images(page).all()) {
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  }
  await expectNoOverflow(page);
  await shot(page, testInfo, "summary-full");
});

test("the showcase follows the theme and opens an image", async ({ page }, testInfo) => {
  await page.goto(PATH);
  const [own, other] = isDark(testInfo) ? ["dark", "light"] : ["light", "dark"];
  const chart = (theme?: string) =>
    page.getByRole("img", { name: `Bar chart of edits per hour on a ${theme} background` });
  await expect(images(page)).toHaveCount(2);
  await expect(chart(own)).toBeVisible();
  await expect(chart(other)).toHaveCount(0);

  const filters = page.getByRole("group", { name: "Filter images by theme" });
  await filters.getByRole("button", { name: "All 3" }).click();
  await expect(images(page)).toHaveCount(3);

  const button = page.getByRole("button", { name: "Enlarge: The new sync icon" });
  await button.click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toContainText("The new sync icon");
  await expect(viewer).toContainText("3 / 3");
  await shot(page, testInfo, "summary-lightbox");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer).toContainText("The sync dashboard");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("an imported epic shows what GitHub did not know", async ({ page }, testInfo) => {
  await patchSummary(page, {
    provenance: "imported-github",
    status: "partial",
    safety_tag: null,
    kpis: [],
    deltas: [],
    breakthroughs: [],
    health: [],
    showcase: [],
    assets: [],
    owner_notes: [],
  });
  await page.goto(PATH);
  await expect(page.getByText("Reconstructed from GitHub")).toBeVisible();
  await expect(page.getByText("Partial")).toBeVisible();
  for (const name of [
    "Key figures",
    "Before and after",
    "Breakthroughs",
    "Live health checks",
    "Showcase",
    "Owner notes",
  ]) {
    await expect(section(page, name)).toContainText("Not recorded");
  }
  // An import does not look for a backlog, so an empty one says nothing about it.
  const prs = section(page, "Merged pull requests");
  await expect(prs.getByText("Not recorded").filter({ visible: true })).toHaveCount(2);
  await expect(prs.getByText("Nothing")).toHaveCount(0);
  await expectNoOverflow(page);
  await shot(page, testInfo, "summary-imported");
});

test("a summary before the end of the epic says what is not known yet", async ({ page }) => {
  await patchJson<EpicDetail>(page, API, ({ state: { epic, ...state }, ...body }) => {
    const { closed_at: _, ...open } = epic;
    return { ...body, state: { ...state, epic: { ...open, status: "active" } } };
  });
  await patchSummary(page, {
    health: [{ service: "api", url: null, status: "ok", checked_at: null }],
  });
  await page.goto(PATH);
  await expect(page.locator(".summary-hero")).toContainText("Not closed yet");
  await expect(section(page, "Live health checks")).toContainText(/api.*Time not recorded.*OK/s);
});

test("an address that is not safe never becomes a link", async ({ page }) => {
  await patchJson<ExecutiveSummary>(page, `${API}/summary`, (body) => ({
    ...body,
    merged_prs: body.merged_prs.map((pr) => ({
      ...pr,
      url: "javascript:alert(1)",
      backlog: ["See http://example.com and https://github.com/example/app/issues/60."],
    })),
    health: [{ service: "Intranet", url: "http://127.0.0.1/", status: "ok", checked_at: null }],
  }));
  await page.goto(PATH);
  const prs = section(page, "Merged pull requests");
  await expect(prs.getByText("#51").filter({ visible: true })).toBeVisible();
  await expect(section(page, "Live health checks").getByRole("link")).toHaveCount(0);
  const targets = await prs
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(new Set(targets)).toEqual(new Set(["https://github.com/example/app/issues/60"]));
});

test("an epic in progress says that its summary comes later, without a failed request", async ({
  page,
}, testInfo) => {
  let asked = false;
  await page.route(`**${API}/summary`, (route) => {
    asked = true;
    return route.continue();
  });
  await patchJson<EpicDetail>(page, API, (body) => ({
    ...body,
    has_summary: false,
    state: { ...body.state, epic: { ...body.state.epic, status: "active", phase: "execution" } },
  }));
  await page.goto(PATH);
  await expect(page.getByText("Executive summary not published yet")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Offline mode for the example app",
  );
  await expect(page.getByRole("main")).toContainText("13 / 13 nodes done");
  expect(asked).toBe(false);
  await expectNoOverflow(page);
  await shot(page, testInfo, "summary-unpublished");
  await page.getByRole("link", { name: "Follow it on the canvas" }).click();
  await expect(page).toHaveURL("/epics/example-app-42/canvas");
});

test("on a phone the tables become cards", async ({ page }, testInfo) => {
  await page.goto(PATH);
  await expect(section(page, "Merged pull requests")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(isMobile(testInfo) ? 0 : 2);
});

test.describe("when something fails", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });

  test("a summary that is gone counts as not published", async ({ page }) => {
    await page.route(`**${API}/summary`, (route) =>
      route.fulfill({ status: 404, json: { error: "Summary not found" } }),
    );
    await page.goto(PATH);
    await expect(page.getByText("Executive summary not published yet")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("an error of the server can be tried again", async ({ page }) => {
    let broken = true;
    await page.route(`**${API}/summary`, (route) =>
      broken
        ? route.fulfill({ status: 500, json: { error: "Internal server error" } })
        : route.continue(),
    );
    await page.goto(PATH);
    await expect(page.getByRole("alert")).toContainText("Internal server error");
    broken = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.locator(".summary-hero")).toBeVisible();
  });

  test("an image that is missing leaves its caption", async ({ page }) => {
    await page.route("**/assets/sync-icon.png*", (route) => route.fulfill({ status: 404 }));
    await page.goto(PATH);
    const showcase = section(page, "Showcase");
    await showcase.scrollIntoViewIfNeeded();
    await expect(showcase).toContainText("Image unavailable");
    await expect(showcase).toContainText("The new sync icon");
  });
});
