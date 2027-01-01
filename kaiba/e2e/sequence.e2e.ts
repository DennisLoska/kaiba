import type { Page, TestInfo } from "@playwright/test";
import { hideEpics } from "./pages.ts";
import { expect, test } from "./problems.ts";

test.beforeEach(({ page }) => hideEpics(page));

const SEQUENCE = "/epics/example-app-42/sequence";
const row = (page: Page, seq: number) => page.locator(`[data-seq="${seq}"]`);
const rows = (page: Page) => page.locator("[data-seq]");
const button = (page: Page, seq: number) => row(page, seq).locator(".step-button");
const inspector = (page: Page) => page.locator(".inspector[data-open]");
const scroller = (page: Page) => page.getByTestId("sequence");
const shot = (page: Page, testInfo: TestInfo, name: string) =>
  page.screenshot({ path: `.verify/screenshots/${name}-${testInfo.project.name}.png` });

async function open(page: Page) {
  await page.goto(SEQUENCE);
  await expect(row(page, 1)).toBeVisible();
}
async function box(page: Page, selector: string) {
  const result = await page.locator(selector).first().boundingBox();
  if (!result) throw new Error(`${selector} is not visible`);
  return result;
}

test("runs from phase 0 to the closeout, top to bottom", async ({ page }, testInfo) => {
  await open(page);
  await expect(rows(page)).toHaveCount(80);
  await expect(page.getByRole("heading", { level: 2 }).filter({ hasText: /^Phase \d/ })).toHaveText(
    [
      /^Phase 0: Charter/,
      /^Phase 1: Discovery/,
      /^Phase 2: Blueprint/,
      /^Phase 3: Execution/,
      /^Phase 4: Release/,
      /^Phase 5: Deploy/,
      /^Phase 6: Acceptance/,
      /^Phase 7: Closeout/,
    ],
  );
  await expect(page.getByRole("list", { name: "Actors" }).getByRole("listitem")).toHaveText([
    "user",
    "coordinator",
    "scout",
    "architect",
    "child:43",
    "child:44",
    "child:45",
    "child:example-docs-7",
    "council",
    "ci",
    "github",
    "host",
  ]);
  await shot(page, testInfo, "sequence-top");
  await scroller(page).evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(row(page, 80)).toBeInViewport();
  await expect(row(page, 80)).toContainText("Epic closed");
  await shot(page, testInfo, "sequence-end");
});

test("the actors and the phase stay in sight, and the page itself does not scroll", async ({
  page,
}, testInfo) => {
  await open(page);
  const before = await box(page, ".sequence-lanes");
  await scroller(page).evaluate((element) => element.scrollTo(0, 2_000));
  await expect(row(page, 1)).not.toBeInViewport();
  const lanes = await box(page, ".sequence-lanes");
  expect(lanes.y).toBeCloseTo(before.y, 0);
  const band = page.locator(".phase-band").filter({ hasText: "Execution" });
  const bandBox = await band.boundingBox();
  expect(bandBox?.y).toBeCloseTo(lanes.y + lanes.height, 0);
  expect(
    await page.evaluate(() => {
      const { scrollHeight, clientHeight, scrollWidth, clientWidth } = document.documentElement;
      return [scrollHeight - clientHeight, scrollWidth - clientWidth];
    }),
  ).toEqual([0, 0]);
  await shot(page, testInfo, "sequence-middle");
});

test("an arrow goes from its actor to its target", async ({ page }) => {
  await open(page);
  // The council, lane 8, answers child:43, lane 4.
  await row(page, 25).scrollIntoViewIfNeeded();
  const arrow = await row(page, 25).locator(".arrow").boundingBox();
  const middle = async (index: number) => {
    const actor = await page.locator(".actor").nth(index).boundingBox();
    if (!actor) throw new Error("no actor");
    return actor.x + actor.width / 2;
  };
  expect(arrow?.x).toBeCloseTo(await middle(4), 0);
  expect((arrow?.x ?? 0) + (arrow?.width ?? 0)).toBeCloseTo(await middle(8), 0);
  await expect(row(page, 25).locator(".arrow")).toHaveAttribute("data-to", "left");
  // A note to nobody stays with its actor.
  await expect(row(page, 21).locator(".arrow")).toHaveAttribute("data-to", "self");
});

test("shows exact times, durations and links", async ({ page }) => {
  await open(page);
  await expect(row(page, 25).locator("time")).toHaveAttribute(
    "title",
    /^2026-01-05T10:43:00\.\d{3}Z$/,
  );
  await expect(row(page, 24)).toContainText("8 min");
  await expect(row(page, 25)).toContainText("8 min");
  await expect(row(page, 28).getByRole("link", { name: "PR #51" })).toHaveAttribute(
    "href",
    "https://github.com/example/app/pull/51",
  );
  await expect(row(page, 12).getByRole("link", { name: "Issue" })).toHaveAttribute(
    "href",
    "https://github.com/example/app/issues/43",
  );
  await expect(row(page, 20).getByLabel("Error", { exact: true })).toBeVisible();
});

test("every card can be read, also on a phone", async ({ page }) => {
  await open(page);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("no viewport");
  for (const seq of [1, 20, 26, 45, 74, 80]) {
    await row(page, seq).scrollIntoViewIfNeeded();
    const card = await row(page, seq).locator(".step-card").boundingBox();
    if (!card) throw new Error(`no card ${seq}`);
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(viewport.width);
  }
});

test("search and filters narrow the events", async ({ page }, testInfo) => {
  await open(page);
  const search = page.getByLabel("Search events");
  await search.fill("merge gate");
  await expect(rows(page)).toHaveCount(5);
  await expect(page.getByText("5 of 80 events")).toBeVisible();
  await search.fill("nothing like this");
  await expect(page.getByText("No event matches")).toBeVisible();
  await page.getByRole("button", { name: "Clear the filter" }).click();
  await expect(rows(page)).toHaveCount(80);

  await page.getByRole("combobox", { name: "Severity" }).click();
  await page.getByRole("option", { name: "Errors and worse" }).click();
  await expect(rows(page)).toHaveCount(3);
  await shot(page, testInfo, "sequence-filtered");
});

test("a click on an event opens the inspector", async ({ page }, testInfo) => {
  await open(page);
  await button(page, 26).click();
  const drawer = inspector(page);
  await expect(drawer).toContainText("Event 26");
  await expect(drawer).toContainText("Merge gate failed: evidence section missing");
  await expect(drawer).toContainText("pre-merge");
  await expect(drawer.getByRole("heading", { level: 2 })).toHaveText(
    "Add a transactional note store",
  );
  await expect(row(page, 26)).toHaveAttribute("data-selected", "");
  await expect(row(page, 26)).toBeInViewport();
  await page.waitForTimeout(500);
  await shot(page, testInfo, "sequence-inspector");

  // It is open in the list of its node, and in sight.
  await expect(drawer.getByRole("button", { name: /^Events/ })).toHaveAttribute("aria-expanded", "true");
  const event = (seq: number) => drawer.locator(`[data-event="${seq}"]`);
  await expect(event(26).locator("button").first()).toBeInViewport({ ratio: 1 });
  await expect(event(26).getByTestId("event-details")).toBeVisible();
  await expect(event(26)).toContainText("Selected");
  const panel = drawer.locator('[data-panel="overview"]');
  expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);

  // The events of the node lead through the diagram, and stay where they are.
  const merged = drawer.getByRole("button", { name: /PR #51 merged/ });
  await merged.scrollIntoViewIfNeeded();
  const before = await merged.boundingBox();
  await merged.click();
  await expect(drawer).toContainText("Event 28");
  expect((await merged.boundingBox())?.y).toBeCloseTo(before?.y ?? 0, 0);
  await expect(row(page, 28)).toBeInViewport();

  // Another event of the same node, chosen in the diagram, comes into sight.
  await button(page, 12).focus();
  await page.keyboard.press("Enter");
  await expect(event(12).getByTestId("event-details")).toBeVisible();
  await expect(event(12).locator("button").first()).toBeInViewport({ ratio: 1 });
  await expect(drawer.getByTestId("key-facts").getByText("PR #51")).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
});

test("an event without a node has its own details", async ({ page }) => {
  await open(page);
  await button(page, 2).click();
  await expect(inspector(page).getByRole("heading", { level: 2 })).toHaveText(
    "Keep the public API unchanged",
  );
  await expect(inspector(page)).toContainText("user");
  await expect(inspector(page)).toContainText("Event 2");
  await expect(inspector(page).getByTestId("node-now")).toHaveCount(0);
  // A node after it has its overview again.
  await button(page, 12).focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page).getByTestId("node-now")).toBeVisible();
  await expect(inspector(page).getByRole("button", { name: /^Events/ })).toBeVisible();
});

test("the keyboard walks through the events", async ({ page }) => {
  await open(page);
  await button(page, 1).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(button(page, 3)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, 3)).toBeFocused();
});

test("an imported epic says so", async ({ page }) => {
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const response = await route.fetch();
    const text = await response.text();
    const body = text.replaceAll('"provenance":"live"', '"provenance":"imported-github"');
    await route.fulfill({ response, body });
  });
  await open(page);
  await expect(page.getByText("Reconstructed from GitHub")).toBeVisible();
});

test("the keyboard never lands below what sticks to the top", async ({ page }) => {
  await open(page);
  await button(page, 30).focus();
  for (let seq = 29; seq >= 20; seq -= 1) {
    await page.keyboard.press("ArrowUp");
    await expect(button(page, seq)).toBeFocused();
    const card = await row(page, seq).locator(".step-card").boundingBox();
    const band = await page.locator(".phase-band").filter({ hasText: "Execution" }).boundingBox();
    expect(card?.y ?? 0).toBeGreaterThanOrEqual((band?.y ?? 0) + (band?.height ?? 0));
  }
});

test("a new event keeps the rows and the focus", async ({ page }) => {
  let served = 35;
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const body = await (await route.fetch()).json();
    const events = body.events.filter(({ seq }: { seq: number }) => seq <= served);
    await route.fulfill({ json: { events, last_seq: served, has_more: false } });
  });
  const news = Promise.withResolvers<void>();
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    connections += 1;
    if (connections > 1) return;
    await news.promise;
    const changed = 'event: epic.changed\ndata: {"epic_id":"example-app-42","last_seq":80}\n\n';
    await route.fulfill({ contentType: "text/event-stream", body: changed });
  });
  await open(page);
  await expect(rows(page)).toHaveCount(35);
  await button(page, 3).focus();
  served = 80;
  news.resolve();
  await expect(rows(page)).toHaveCount(80);
  // Even a full load keeps the rows.
  await expect(button(page, 3)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(button(page, 4)).toBeFocused();
});

test("the links of a row keep the focus when the history is loaded again", async ({ page }) => {
  let served = 79;
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const body = await (await route.fetch()).json();
    const events = body.events.filter(({ seq }: { seq: number }) => seq <= served);
    await route.fulfill({ json: { events, last_seq: served, has_more: false } });
  });
  const news = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    const next = news[connections];
    connections += 1;
    if (!next) return;
    await next.promise;
    const changed = 'event: epic.changed\ndata: {"epic_id":"example-app-42","last_seq":80}\n\n';
    await route.fulfill({ contentType: "text/event-stream", body: changed });
  });
  await open(page);
  await expect(rows(page)).toHaveCount(79);
  const links = [
    row(page, 28).getByRole("link", { name: "PR #51" }),
    row(page, 12).getByRole("link", { name: "Issue" }),
  ];
  for (const [index, link] of links.entries()) {
    await link.focus();
    const before = await link.elementHandle();
    served = index === 0 ? 80 : 79;
    news[index]?.resolve();
    await expect(rows(page)).toHaveCount(served);
    await expect(link).toBeFocused();
    expect(await before?.evaluate((a) => a.isConnected)).toBe(true);
  }
});
