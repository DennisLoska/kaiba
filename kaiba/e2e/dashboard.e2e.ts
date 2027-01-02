import type { Page } from "@playwright/test";
import type { EpicListItem, EpicListResponse } from "../src/shared/contracts.ts";
import { lowContrast } from "./contrast.ts";
import { expectNoOverflow, healthOf, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const card = (page: Page, id: string) => page.locator(`[data-epic="${id}"]`);
const cards = (page: Page) => page.locator("[data-epic]");
const filter = (page: Page, name: RegExp) =>
  page.getByRole("group", { name: "Filter epics" }).getByRole("button", { name });

const title = (page: Page, id: string) => card(page, id).locator("h3").getByRole("button");
const done = (page: Page) => page.getByRole("button", { name: /^Done \d+$/ });
const percent = (page: Page, id: string) => card(page, id).getByRole("progressbar");

test("is one centered column, and a row opens to everything about its epic", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/epics");
  const epic = card(page, "example-app-42");
  await expect(title(page, "example-app-42")).toHaveText("Offline mode for the example app");
  await expect(title(page, "example-app-42")).toHaveAttribute("aria-expanded", "false");
  await expect(epic.getByText("Done", { exact: true })).toBeVisible();
  await expect(epic).toContainText("example/app");
  await expect(epic).toContainText("100%");
  await expect(epic).not.toContainText("nodes done");
  await expect(epic.locator("time")).toHaveCount(0);
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-closed");

  // The whole row is the button, also far from its text.
  await epic.click({ position: { x: 14, y: 8 } });
  await expect(title(page, "example-app-42")).toHaveAttribute("aria-expanded", "true");
  for (const text of ["10 / 10 nodes done", "4 merged", "9 passed", "1 skipped", "4 / 4 PRs merged", "Phase closeout", "example-app-42"]) {
    await expect(epic).toContainText(text);
  }
  await expect(epic.locator("time")).toHaveAttribute("datetime", "2026-01-05T13:23:00.960Z");
  await expect(epic).not.toContainText("hazard");
  await expectNoOverflow(page);
  expect(await lowContrast(page.getByRole("main"))).toEqual([]);

  const { width = 0 } = page.viewportSize() ?? {};
  const list = await page.getByRole("region", { name: "Epics" }).boundingBox();
  if (!list) throw new Error("There is no list");
  expect(list.width).toBe(isMobile(testInfo) ? width - 32 : 56 * 16 - 48);
  expect(Math.abs(list.x - (width - list.x - list.width))).toBeLessThanOrEqual(1);
  await shot(page, testInfo, "dashboard-full");
});

test("what is open stays open after a visit and after a reload", async ({ page }) => {
  await severalEpics(page);
  await page.goto("/epics");
  // Done epics are out of the way for as long as there is something else.
  await expect(cards(page)).toHaveCount(3);
  await expect(done(page)).toHaveAttribute("aria-expanded", "false");
  await done(page).click();
  await expect(cards(page)).toHaveCount(6);
  await title(page, "example-app-60").press("Enter");
  await expect(card(page, "example-app-60")).toContainText("4 / 12 nodes done");
  for (const back of [() => page.reload(), () => page.getByRole("navigation").getByRole("link", { name: "Epics" }).click()]) {
    await back();
    await expect(cards(page)).toHaveCount(6);
    await expect(page.locator('[data-epic] [aria-expanded="true"]')).toHaveCount(1);
    await expect(title(page, "example-app-60")).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("navigation").getByRole("link", { name: "World" }).click();
  }
  await page.goBack();
  await title(page, "example-app-60").click();
  await done(page).click();
  await page.reload();
  await expect(cards(page)).toHaveCount(3);
  await expect(page.locator('[data-epic] [aria-expanded="true"]')).toHaveCount(0);
});

test("the links of an open row lead to the epic", async ({ page }) => {
  await page.goto("/epics");
  await title(page, "example-app-42").click();
  // The chat and the summary are the two buttons of the row.
  await expect(page.getByRole("link", { name: "Chat of example-app-42" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Summary of example-app-42" })).toHaveCount(1);
  for (const [name, view] of [["Graph", "canvas"], ["Sequence", "sequence"], ["Summary", "summary"]]) {
    await page.getByRole("link", { name: `${name} of example-app-42` }).click();
    await expect(page).toHaveURL(`/epics/example-app-42/${view}`);
    await page.goBack();
  }
});

test("the percentage is 100 only when nothing is left", async ({ page }) => {
  await severalEpics(page);
  await page.goto("/epics");
  await done(page).click();
  // Without the phases: 4 of 12, 2 of 7, no node at all, done, done, and failed with one node left.
  for (const [id, value] of [[60, 33], [61, 28], [62, 0], [42, 100], [12, 100], [14, 66]]) {
    const bar = percent(page, `example-app-${id}`);
    await expect(bar).toHaveAttribute("aria-valuenow", String(value));
    await expect(card(page, `example-app-${id}`)).toContainText(`${value}%`);
    // The bar is as long as the number says.
    await expect(bar.locator("div")).toHaveAttribute("style", `width: ${value}%;`);
  }
});

test("the sidebar of the Kaiba page and the card count the same nodes", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "The list of epics is behind a button there");
  await severalEpics(page);
  await page.goto("/epics");
  await title(page, "example-app-60").click();
  await expect(card(page, "example-app-60")).toContainText("4 / 12 nodes done");
  await page.goto("/epics/example-app-42/canvas");
  const row = page.getByRole("navigation", { name: "Epics" }).getByRole("link", { name: /Share notes with a link/ });
  await expect(row).toContainText("4/12 done");
});

test("the two buttons of a card lead to the orchestrator and the summary", async ({ page }, testInfo) => {
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
    epics: [
      golden,
      { ...golden, epic_id: "example-app-50", orchestrator_url: null, has_summary: false },
      { ...golden, epic_id: "example-app-51", orchestrator_url: "javascript:alert(1)" },
    ],
  }));
  await page.goto("/epics");
  const actions = (id: string) => card(page, id).getByRole("group", { name: `Open ${id}` });
  const first = actions("example-app-42");
  await expect(first.getByRole("link")).toHaveCount(2);
  await expect(first.getByRole("link", { name: "Orchestrator of example-app-42", exact: true })).toHaveAttribute(
    "href",
    "/epics/example-app-42/chat/orchestrator",
  );
  await expect(first.getByRole("link", { name: "Summary of example-app-42", exact: true })).toHaveAttribute(
    "href",
    "/epics/example-app-42/summary",
  );
  // Nothing on the page opens T3 Code, as a browser cannot.
  await expect(page.locator('a[href^="t3-thread:"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: /in T3 Code/ })).toHaveCount(0);

  const orchestrator = (id: string) => actions(id).getByRole("button", { name: `Orchestrator of ${id}`, exact: true });
  for (const id of ["example-app-50", "example-app-51"]) {
    await expect(orchestrator(id)).toHaveAttribute("aria-disabled", "true");
    await expect(orchestrator(id)).toHaveAccessibleDescription("No agent is known to run this epic");
    // It is no part of the row, so it does not open it.
    await orchestrator(id).click({ force: true });
    await expect(title(page, id)).toHaveAttribute("aria-expanded", "false");
  }
  const summary = actions("example-app-50").getByRole("button", { name: "Summary of example-app-50", exact: true });
  await expect(summary).toHaveAttribute("aria-disabled", "true");
  await expect(summary).toHaveAccessibleDescription("No summary published yet");
  await expect(actions("example-app-51").getByRole("link", { name: "Summary of example-app-51" })).toHaveCount(1);
  // The keyboard gets to a disabled one, too, for its reason.
  await summary.focus();
  await expect(summary).toBeFocused();
  // A phone has no pointer for the title of a button, so the open card says why.
  await title(page, "example-app-50").click();
  await expect(
    card(page, "example-app-50").getByText("No agent is known to run this epic. No summary published yet.", { exact: true }),
  ).toBeVisible();
  await shot(page, testInfo, "dashboard-orchestrator");
  await first.getByRole("link", { name: "Orchestrator of example-app-42" }).click();
  await expect(page).toHaveURL("/epics/example-app-42/chat/orchestrator");
  await page.goBack();
  await first.getByRole("link", { name: "Summary of example-app-42" }).click();
  await expect(page).toHaveURL("/epics/example-app-42/summary");
});

test.describe("the logo of the repo", () => {
  test.use({ allowedProblems: [/status of 404/] });

  test("is its first letter when there is none, or when it does not load", async ({ page }) => {
    await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
      epics: [
        golden,
        { ...golden, epic_id: "example-app-50", repo: "example/.notes", icon_url: null },
        { ...golden, epic_id: "example-app-51", repo: "example/web", icon_url: "/api/epics/gone/icon" },
      ],
    }));
    // What fades in is pale for a moment.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/epics");
    const logo = (id: number) => card(page, `example-app-${id}`).locator(".project-icon");
    await expect.poll(() => logo(42).locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(logo(50)).toHaveText("N");
    await expect(logo(51)).toHaveText("W");
    await expect(logo(51).locator("img")).toHaveCount(0);
    const color = (id: number) => logo(id).evaluate((element) => getComputedStyle(element).color);
    expect(await color(50)).not.toBe(await color(51));
    expect(await lowContrast(page.getByRole("main"))).toEqual([]);
  });
});

const NONE = {
  pending: 0,
  running: 0,
  waiting: 0,
  passed: 0,
  merged: 0,
  failed: 0,
  blocked: 0,
  skipped: 0,
};

/** Synthetic epics in every state, next to the golden one. */
async function severalEpics(page: Page): Promise<void> {
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => {
    const epic = (id: number, change: Partial<EpicListItem>): EpicListItem => ({
      ...(golden as EpicListItem),
      epic_id: `example-app-${id}`,
      has_summary: false,
      closed_at: null,
      ...change,
    });
    return {
      epics: [
        epic(60, {
          title: "Share notes with a link",
          status: "active",
          health: healthOf("running", { done: 4, total: 12, running: 2 }),
          phase: "execution",
          updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
          open_hazards: 2,
          nodes: { ...NONE, passed: 4, merged: 1, running: 2, waiting: 1, pending: 6 },
          prs: { open: 2, merged: 1, closed: 0 },
        }),
        epic(61, {
          title: "Move the search index",
          status: "blocked",
          health: healthOf("blocked", { done: 2, total: 7 }),
          phase: "blueprint",
          open_hazards: 1,
          nodes: { ...NONE, passed: 2, blocked: 1, failed: 1, pending: 3 },
          prs: { open: 0, merged: 0, closed: 0 },
        }),
        epic(62, {
          title: "An epic that has only begun",
          status: "planned",
          health: healthOf("planned"),
          phase: "charter",
          nodes: NONE,
          prs: { open: 0, merged: 0, closed: 0 },
        }),
        golden,
        epic(12, {
          title: "The first public release",
          status: "closed",
          provenance: "imported-github",
          has_summary: true,
        }),
        epic(14, {
          title: "A rewrite nobody needed",
          status: "failed",
          health: healthOf("failed", { done: 2, total: 3 }),
          nodes: { ...NONE, passed: 2, failed: 1, skipped: 4 },
        }),
      ],
    };
  });
}

test("filters and the search narrow the list, and it stays so after a visit", async ({
  page,
}, testInfo) => {
  await severalEpics(page);
  await page.goto("/epics");
  await expect(cards(page)).toHaveCount(3);
  await done(page).click();
  await expect(cards(page)).toHaveCount(6);
  for (const id of [60, 61, 62, 12]) await title(page, `example-app-${id}`).click();
  const live = card(page, "example-app-60");
  for (const text of ["In progress", "2 open hazards", "4 / 12 nodes done", "2 running", "1 / 3 PRs"]) {
    await expect(live).toContainText(text);
  }
  await expect(live).toContainText("Updated 5 minutes ago");
  await expect(card(page, "example-app-61")).toContainText("1 open hazard");
  await expect(card(page, "example-app-62")).toContainText("No nodes yet");
  await expect(card(page, "example-app-12")).toContainText("Reconstructed from GitHub");
  await expect(cards(page).getByText("Reconstructed from GitHub")).toHaveCount(1);
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-many");

  await filter(page, /^Active 3$/).click();
  await expect(filter(page, /^Active/)).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page)).toHaveCount(3);
  await filter(page, /^Imported 1$/).click();
  await expect(cards(page)).toHaveCount(1);
  await filter(page, /^Closed 3$/).click();
  await expect(cards(page)).toHaveCount(3);

  // A search looks into the group of done epics, too, also when that is closed.
  await filter(page, /^All/).click();
  await done(page).click();
  await expect(cards(page)).toHaveCount(3);
  const search = page.getByRole("searchbox", { name: "Search epics" });
  await search.fill("OFFLINE app");
  await expect(cards(page)).toHaveCount(1);
  await title(page, "example-app-42").click();
  await page.getByRole("link", { name: "Sequence of example-app-42" }).click();
  await page.goBack();
  await expect(search).toHaveValue("OFFLINE app");
  await expect(cards(page)).toHaveCount(1);

  await search.fill("nothing like this");
  await expect(page.getByText("No epic matches")).toBeVisible();
  await page.getByRole("button", { name: "Show all epics" }).click();
  await expect(cards(page)).toHaveCount(3);
});

/** One epic in trouble for every reason there is, below healthy ones that are newer. */
async function troubledEpics(page: Page): Promise<void> {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => {
    const epic = (id: number, title: string, change: Partial<EpicListItem>): EpicListItem => ({
      ...(golden as EpicListItem),
      epic_id: `example-app-${id}`,
      title,
      status: "active",
      health: healthOf("running"),
      phase: "execution",
      has_summary: false,
      closed_at: null,
      nodes: { ...NONE, passed: 3, pending: 2 },
      updated_at: ago(4),
      ...change,
    });
    return {
      epics: [
        epic(70, "Healthy and new", {}),
        epic(71, "Stuck in the queue", {
          nodes: { ...NONE, passed: 1, running: 2, waiting: 1 },
          waits: { warning: 3, stuck: 0, quiet_since: ago(125) },
        }),
        epic(72, "Open hazards only", { open_hazards: 2 }),
        epic(73, "Two nodes failed", {
          open_hazards: 1,
          nodes: { ...NONE, passed: 3, failed: 2, blocked: 1 },
        }),
        { ...(golden as EpicListItem), open_hazards: 1 },
        epic(74, "Waits for a decision", { status: "blocked", health: healthOf("blocked") }),
      ],
    };
  });
}

const order = (page: Page) =>
  cards(page).evaluateAll((all) => all.map((element) => element.getAttribute("data-epic")));

test("epics with a problem come first, and say why", async ({ page }, testInfo) => {
  await troubledEpics(page);
  await page.goto("/epics");
  await expect(cards(page)).toHaveCount(5);
  await done(page).click();
  await expect(cards(page)).toHaveCount(6);
  const id = (number: number) => `example-app-${number}`;
  expect(await order(page)).toEqual([73, 74, 71, 72, 70, 42].map(id));

  const problem = (number: number) => card(page, id(number)).locator("[data-attention]");
  await expect(problem(73)).toHaveAttribute("data-attention", "error");
  await expect(problem(73)).toHaveText(/^Needs attention/);
  for (const reason of ["2 nodes failed", "1 node blocked", "1 open hazard"]) {
    await expect(problem(73)).toContainText(reason);
  }
  await expect(problem(74)).toHaveText(/^Needs attention.*Epic blocked$/);
  await expect(problem(71)).toHaveAttribute("data-attention", "warning");
  await expect(problem(71)).toHaveText(/^Warning.*3 long waits, quiet for up to 2h 0[56]m$/);
  await expect(problem(72)).toHaveText(/^Warning.*2 open hazards$/);
  await expect(problem(70)).toHaveCount(0);
  for (const number of [72, 42]) await title(page, id(number)).click();
  // The reason has said it already. An epic that is over has no reason, so there the badge stays.
  await expect(card(page, id(72)).getByText("2 open hazards")).toHaveCount(1);
  await expect(problem(42)).toHaveCount(0);
  await expect(card(page, id(42)).getByText("1 open hazard")).toHaveCount(1);
  // Not by the color alone: another word, and another icon.
  const icon = (number: number) => problem(number).locator("svg").first().innerHTML();
  expect(await icon(73)).not.toBe(await icon(72));
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-problems");

  // The same order under a filter and in a search.
  await filter(page, /^Active/).click();
  await expect(cards(page)).toHaveCount(5);
  expect(await order(page)).toEqual([73, 74, 71, 72, 70].map(id));
  await page.getByRole("searchbox", { name: "Search epics" }).fill("a e s");
  await expect(cards(page)).toHaveCount(4);
  expect(await order(page)).toEqual([73, 74, 71, 72].map(id));
});

test("the health has the same words on the card and in the switcher", async ({ page }, testInfo) => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const blocker = { id: "1", node: "issue:43", since: minutesAgo(18), summary: "Which port should it use?" };
  const states = [
    ["needs_you", "Needs you", healthOf("needs_you", { blockers: [{ ...blocker, kind: "question" }] })],
    ["running", "In progress", healthOf("running", { blockers: [{ ...blocker, kind: "limit" }] })],
    ["blocked", "Blocked", healthOf("blocked", { blockers: [{ ...blocker, kind: "released" }] })],
    ["planned", "Planned", healthOf("planned")],
    ["done", "Done", healthOf("done")],
  ] as const;
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
    // The log still says "active", also of the one whose issue was closed on GitHub.
    epics: states.map(([id, , health]) => ({
      ...golden,
      epic_id: id.replace("_", "-"),
      title: `Epic ${id}`,
      status: "active",
      health,
    })),
  }));
  await page.goto("/epics");
  await done(page).click();
  for (const [id, word] of states) {
    await expect(card(page, id.replace("_", "-")).getByText(word, { exact: true })).toBeVisible();
  }
  const problem = (id: string) => card(page, id).locator("[data-attention]");
  await expect(problem("needs-you")).toHaveText(/^Needs attention.*1 open question for 1[89]m$/);
  await expect(problem("running")).toHaveText(/^Warning.*1 usage limit for 1[89]m$/);
  await expect(problem("blocked")).toHaveText(/^Needs attention.*Epic blocked, 1 node free to go on for 1[89]m$/);
  await expect(problem("done")).toHaveCount(0);
  await expect(filter(page, /^Closed 1$/)).toBeVisible();
  await shot(page, testInfo, "dashboard-health");
});

/** Serves a list that changes when `send` tells the page about news, which works once. */
async function changingEpics(page: Page, list: () => Partial<EpicListItem>[]): Promise<() => void> {
  const news = Promise.withResolvers<void>();
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    connections += 1;
    if (connections > 1) return;
    await news.promise;
    const changed = 'event: epic.changed\ndata: {"epic_id":"example-app-81","last_seq":81}\n\n';
    await route.fulfill({ contentType: "text/event-stream", body: changed });
  });
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
    epics: list().map((epic) => ({ ...golden, title: `Epic ${epic.epic_id}`, ...epic })),
  }));
  return news.resolve;
}
const active = (id: number, nodes: Partial<EpicListItem["nodes"]> = {}): Partial<EpicListItem> => ({
  epic_id: `example-app-${id}`,
  status: "active",
  health: healthOf("running"),
  closed_at: null,
  nodes: { ...NONE, passed: 1, pending: 1, ...nodes },
});
const over = (id: number): Partial<EpicListItem> => ({ epic_id: `example-app-${id}` });

test("a card that moves up keeps its element and the focus", async ({ page }) => {
  let failed = 0;
  const send = await changingEpics(page, () => [active(80), active(81, { failed })]);
  await page.goto("/epics");
  await expect(cards(page)).toHaveCount(2);
  expect(await order(page)).toEqual(["example-app-80", "example-app-81"]);
  const moving = card(page, "example-app-81");
  await title(page, "example-app-81").click();
  const link = moving.getByRole("link", { name: "Sequence of example-app-81" });
  await link.focus();
  await moving.evaluate((element) => element.setAttribute("data-same", ""));
  failed = 1;
  send();
  await expect(moving).toContainText("1 node failed");
  expect(await order(page)).toEqual(["example-app-81", "example-app-80"]);
  await expect(moving).toHaveAttribute("data-same", "");
  await expect(link).toBeFocused();
});

for (const isOpen of [true, false]) {
  test(`an epic that ends keeps the focus, with the done ones ${isOpen ? "open" : "closed"}`, async ({ page }) => {
    let hasEnded = false;
    const send = await changingEpics(page, () => [active(80), hasEnded ? over(81) : active(81), over(79)]);
    await page.goto("/epics");
    await expect(cards(page)).toHaveCount(2);
    if (isOpen) await done(page).click();
    await title(page, "example-app-81").click();
    const link = page.getByRole("link", { name: "Sequence of example-app-81" });
    await link.focus();
    hasEnded = true;
    send();
    await expect(page.getByRole("button", { name: "Done 2" })).toBeVisible();
    await expect(isOpen ? link : done(page)).toBeFocused();
  });
}

test("a new epic does not close what somebody reads", async ({ page }) => {
  let isNew = false;
  const send = await changingEpics(page, () => [...(isNew ? [active(80)] : []), over(78), over(79)]);
  await page.goto("/epics");
  // Nothing else is there to see, so they are open.
  await expect(cards(page)).toHaveCount(2);
  await title(page, "example-app-79").click();
  isNew = true;
  send();
  await expect(card(page, "example-app-80")).toBeVisible();
  await expect(card(page, "example-app-79")).toContainText("nodes done");
  await expect(title(page, "example-app-79")).toBeFocused();
  // The next visit begins with what is in progress.
  await page.reload();
  await expect(done(page)).toHaveAttribute("aria-expanded", "false");
});

test("without an epic the list says what will happen", async ({ page }) => {
  await page.route("**/api/epics", (route) => route.fulfill({ json: { epics: [] } }));
  await page.goto("/epics");
  await expect(page.getByText("No epics yet")).toBeVisible();
  await expect(page.getByText(/^Ask an agent to/)).toBeVisible();
});

test("placeholders stand in until the first answer", async ({ page }) => {
  const answer = Promise.withResolvers<void>();
  await page.route("**/api/{epics,stream}", async (route) => {
    await answer.promise;
    await route.continue();
  });
  await page.goto("/epics");
  await expect(page.getByLabel("Loading the epics")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  answer.resolve();
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByLabel("Loading the epics")).toHaveCount(0);
});

test("reduced motion stops every animation of the page", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await severalEpics(page);
  await page.goto("/epics");
  await expect(cards(page)).toHaveCount(3);
  await title(page, "example-app-60").click();
  const moving = await page
    .getByRole("main")
    .evaluate((main) =>
      main.getAnimations({ subtree: true }).map((item) => (item as CSSAnimation).animationName),
    );
  expect(moving.filter((name) => name?.startsWith("kaiba-"))).toEqual([]);
});

test("on a phone everything to tap is large enough", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo));
  await page.goto("/epics");
  await expect(cards(page)).toHaveCount(1);
  await title(page, "example-app-42").click();
  const targets = page.getByRole("main").locator("button:not(.epic-title), input, article a").filter({ visible: true });
  for (const target of await targets.all()) {
    const box = await target.boundingBox();
    expect(
      Math.round((box?.height ?? 0) * 100) / 100,
      await target.innerText(),
    ).toBeGreaterThanOrEqual(44);
  }
});

test.describe("without the server", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });

  test("the page keeps what it knows and says since when", async ({ page }, testInfo) => {
    let down = false;
    await page.goto("/epics");
    await expect(cards(page)).toHaveCount(1);
    // A new page load that gets its answers over REST, and then no stream.
    await page.route("**/api/stream", (route) =>
      down ? route.fulfill({ status: 502 }) : route.continue(),
    );
    down = true;
    await page.reload();
    const banner = page.getByText(/^No connection since \d\d:\d\d:\d\d\.$/);
    await expect(banner).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    await shot(page, testInfo, "dashboard-lost");
    // Another view tells the same time, however long the visitor waited.
    const since = await banner.textContent();
    await page.waitForTimeout(1_100);
    await title(page, "example-app-42").click();
    await page.getByRole("link", { name: "Summary of example-app-42" }).click();
    await expect(page.locator(".summary-hero")).toBeVisible();
    await expect(banner).toHaveText(since ?? "");
    await page.goBack();
    down = false;
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
  });

  test("a list that cannot be loaded can be tried again", async ({ page }) => {
    let broken = true;
    await page.route("**/api/epics", (route) =>
      broken
        ? route.fulfill({ status: 500, json: { error: "Internal server error" } })
        : route.continue(),
    );
    await page.goto("/epics");
    await expect(page.getByRole("alert")).toContainText("Internal server error");
    broken = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(cards(page)).toHaveCount(1);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});
