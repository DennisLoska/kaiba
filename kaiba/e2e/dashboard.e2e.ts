import type { Page } from "@playwright/test";
import type { EpicListItem, EpicListResponse } from "../src/shared/contracts.ts";
import { expectNoOverflow, healthOf, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const card = (page: Page, id: string) => page.locator(`[data-epic="${id}"]`);
const cards = (page: Page) => page.locator("[data-epic]");
const filter = (page: Page, name: RegExp) =>
  page.getByRole("group", { name: "Filter epics" }).getByRole("button", { name });

test("shows the epic over the full width", async ({ page }, testInfo) => {
  await page.goto("/");
  const epic = card(page, "example-app-42");
  await expect(epic).toContainText("Done");
  await expect(epic).toContainText("13 / 13 nodes done");
  await expect(epic).toContainText("1 skipped");
  await expect(epic).toContainText("4 / 4 PRs merged");
  await expect(epic.locator("time")).toHaveAttribute("datetime", "2026-01-05T13:23:00.960Z");
  await expect(epic).not.toContainText("hazard");

  // Nothing stands beside the list any more.
  const [list, heading] = await Promise.all([
    page.getByRole("region", { name: "Epics" }).boundingBox(),
    page.getByRole("main").locator("header, div").first().boundingBox(),
  ]);
  const padding = isMobile(testInfo) ? 32 : 48;
  expect(list?.width).toBe((heading?.width ?? 0) - padding);
  await expect(page.locator("[data-lease], [data-quota], [data-gpu]")).toHaveCount(0);
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-full");
});

test("the links of a card lead to the epic", async ({ page }) => {
  await page.goto("/");
  for (const view of ["Canvas", "Sequence", "Summary"]) {
    await page.getByRole("link", { name: `${view} of example-app-42` }).click();
    await expect(page).toHaveURL(`/epics/example-app-42/${view.toLowerCase()}`);
    await page.goBack();
  }
  // The card is one big link to the canvas.
  await card(page, "example-app-42").click({ position: { x: 12, y: 60 } });
  await expect(page).toHaveURL("/epics/example-app-42/canvas");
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
          health: healthOf("running"),
          phase: "execution",
          updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
          open_hazards: 2,
          nodes: { ...NONE, passed: 4, merged: 1, running: 2, waiting: 1, pending: 6 },
          prs: { open: 2, merged: 1, closed: 0 },
        }),
        epic(61, {
          title: "Move the search index",
          status: "blocked",
          health: healthOf("blocked"),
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
        epic(13, { title: "A rewrite nobody needed", status: "failed", health: healthOf("failed") }),
      ],
    };
  });
}

test("filters and the search narrow the list, and it stays so after a visit", async ({
  page,
}, testInfo) => {
  await severalEpics(page);
  await page.goto("/");
  await expect(cards(page)).toHaveCount(6);
  const live = card(page, "example-app-60");
  for (const text of ["In progress", "2 open hazards", "5 / 14 nodes done", "2 running", "1 / 3 PRs"]) {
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

  const search = page.getByRole("searchbox", { name: "Search epics" });
  await search.fill("OFFLINE app");
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole("link", { name: "Sequence of example-app-42" }).click();
  await page.goBack();
  await expect(search).toHaveValue("OFFLINE app");
  await expect(cards(page)).toHaveCount(1);

  await search.fill("nothing like this");
  await expect(page.getByText("No epic matches")).toBeVisible();
  await page.getByRole("button", { name: "Show all epics" }).click();
  await expect(cards(page)).toHaveCount(6);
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
  await page.goto("/");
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
  await page.goto("/");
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
  await page.getByRole("banner").getByRole("button", { name: /^Epic: / }).click();
  for (const [id, word] of states) {
    await expect(page.getByRole("menuitemradio").filter({ hasText: `Epic ${id}` })).toContainText(word);
  }
});

test("a card that moves up keeps its element and the focus", async ({ page }) => {
  let failed = 0;
  let send = () => {};
  const news = new Promise<void>((resolve) => {
    send = resolve;
  });
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    connections += 1;
    if (connections > 1) return;
    await news;
    const changed = 'event: epic.changed\ndata: {"epic_id":"example-app-81","last_seq":81}\n\n';
    await route.fulfill({ contentType: "text/event-stream", body: changed });
  });
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
    epics: [80, 81].map((id) => ({
      ...golden,
      epic_id: `example-app-${id}`,
      title: `Epic ${id}`,
      status: "active",
      health: healthOf("running"),
      nodes: { ...NONE, passed: 1, failed: id === 81 ? failed : 0 },
    })),
  }));
  await page.goto("/");
  await expect(cards(page)).toHaveCount(2);
  expect(await order(page)).toEqual(["example-app-80", "example-app-81"]);
  const moving = card(page, "example-app-81");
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

test.describe("the epic switcher", () => {
  // The fixture server knows only one of the epics.
  test.use({ allowedProblems: [/Failed to load resource/] });
  const banner = (page: Page) => page.getByRole("banner");
  const switcher = (page: Page) => banner(page).getByRole("button", { name: /^Epic: / });
  const choices = (page: Page) => page.getByRole("menuitemradio");
  const tab = (page: Page, name: string) =>
    page.getByRole("navigation").getByRole("link", { name, exact: true });

  test("lists every epic with its problem, and marks the selected one", async ({
    page,
  }, testInfo) => {
    await troubledEpics(page);
    await page.goto("/");
    await expect(switcher(page)).toHaveAccessibleName(
      "Epic: Two nodes failed. Needs attention: 2 nodes failed, 1 node blocked, 1 open hazard",
    );
    await expect(switcher(page)).toHaveAttribute("title", "Two nodes failed");
    await switcher(page).click();
    await expect(choices(page)).toHaveCount(6);
    const titles = await choices(page).evaluateAll((all) =>
      all.map((item) => item.querySelector("[data-title]")?.textContent),
    );
    expect(titles).toEqual([
      "Two nodes failed",
      "Waits for a decision",
      "Stuck in the queue",
      "Open hazards only",
      "Healthy and new",
      "Offline mode for the example app",
    ]);
    await expect(choices(page).nth(0)).toContainText("2 nodes failed");
    await expect(choices(page).nth(2)).toContainText("3 long waits, quiet for up to 2h 0");
    await expect(choices(page).nth(4)).toContainText("In progress");
    await expect(choices(page).nth(5)).toContainText("Done");
    await expect(choices(page).nth(5)).toContainText("example-app-42");
    await expect(page.getByRole("menuitemradio", { checked: true })).toHaveCount(1);
    await expect(choices(page).nth(0)).toBeChecked();
    await expectNoOverflow(page);
    await page.screenshot({
      path: `.verify/screenshots/switcher-${testInfo.project.name}.png`,
      animations: "disabled",
    });
  });

  test("keeps the view, drops the query, and back returns", async ({ page }) => {
    await troubledEpics(page);
    await page.goto("/epics/example-app-42/canvas?node=issue:43");
    await expect(switcher(page)).toHaveAccessibleName("Epic: Offline mode for the example app");
    await switcher(page).click();
    await choices(page).filter({ hasText: "Healthy and new" }).click();
    await expect(page).toHaveURL("/epics/example-app-70/canvas");
    await expect(switcher(page)).toHaveAccessibleName("Epic: Healthy and new");
    await expect(tab(page, "Summary")).toHaveAttribute("href", "/epics/example-app-70/summary");
    await page.goBack();
    await expect(page).toHaveURL("/epics/example-app-42/canvas?node=issue:43");
    await expect(switcher(page)).toHaveAccessibleName("Epic: Offline mode for the example app");
  });

  test("stays on the dashboard and on the world, where the tabs follow it", async ({ page }) => {
    await troubledEpics(page);
    for (const [path, title, id] of [
      ["/", "Healthy and new", "example-app-70"],
      ["/world", "Open hazards only", "example-app-72"],
    ] as const) {
      if (path === "/") await page.goto(path);
      else await tab(page, "World").click();
      await switcher(page).click();
      await choices(page).filter({ hasText: title }).click();
      await expect(choices(page)).toHaveCount(0);
      await expect(page).toHaveURL(path);
      for (const view of ["Canvas", "Sequence", "Summary"]) {
        await expect(tab(page, view)).toHaveAttribute("href", `/epics/${id}/${view.toLowerCase()}`);
      }
    }
    // The epic visited last stays selected.
    await page.getByRole("navigation").getByRole("link", { name: "Dashboard" }).click();
    await page.getByRole("link", { name: "Summary of example-app-42" }).click();
    await tab(page, "World").click();
    await expect(tab(page, "Canvas")).toHaveAttribute("href", "/epics/example-app-42/canvas");
  });

  test("the first of the list, once chosen, stays when another one moves up", async ({ page }) => {
    let failed = 0;
    await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
      epics: [80, 81].map((id) => ({
        ...golden,
        epic_id: `example-app-${id}`,
        title: `Epic ${id}`,
        status: "active",
        health: healthOf("running"),
        nodes: { ...NONE, passed: 1, failed: id === 81 ? failed : 0 },
      })),
    }));
    let down = true;
    await page.route("**/api/stream", (route) =>
      down ? route.fulfill({ status: 502 }) : route.continue(),
    );
    await page.goto("/");
    await switcher(page).click();
    await choices(page).first().click();
    await expect(choices(page)).toHaveCount(0);
    failed = 1;
    down = false;
    await expect(card(page, "example-app-81")).toContainText("1 node failed", { timeout: 10_000 });
    expect(await order(page)).toEqual(["example-app-81", "example-app-80"]);
    await expect(tab(page, "Canvas")).toHaveAttribute("href", "/epics/example-app-80/canvas");
  });

  test("works with the keyboard, and keeps its keys from the canvas", async ({ page }) => {
    await troubledEpics(page);
    await page.goto("/epics/example-app-42/canvas");
    const node = page.locator('[data-node="issue:43"]');
    await expect(node).toBeVisible();
    // Until the opening flight has ended.
    let last = await node.boundingBox();
    await expect(async () => {
      const now = await node.boundingBox();
      const same = JSON.stringify(now) === JSON.stringify(last);
      last = now;
      expect(same).toBe(true);
    }).toPass({ intervals: [150] });

    await switcher(page).focus();
    await page.keyboard.press("Enter");
    await expect(choices(page).first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(choices(page).nth(1)).toBeFocused();
    for (const key of ["j", "l", "g", "+", "0"]) await page.keyboard.press(key);
    await page.waitForTimeout(400);
    expect(await node.boundingBox()).toEqual(last);
    await page.keyboard.press("Escape");
    await expect(choices(page)).toHaveCount(0);
    await expect(switcher(page)).toBeFocused();
    await expect(page).toHaveURL("/epics/example-app-42/canvas");

    // The first letters of a title lead to it.
    await page.keyboard.press("ArrowDown");
    await expect(choices(page).first()).toBeFocused();
    await page.keyboard.type("hea");
    await expect(choices(page).filter({ hasText: "Healthy and new" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/epics/example-app-70/canvas");
    await expect(switcher(page)).toBeFocused();
  });

  test("a long list scrolls, and stays on the screen", async ({ page }) => {
    await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
      epics: Array.from({ length: 40 }, (_, index) => ({
        ...golden,
        epic_id: `example-app-${100 + index}`,
        title: `Epic number ${index} with a title that goes on for longer than the list is wide, and on`,
      })),
    }));
    await page.goto("/");
    await switcher(page).click();
    await expect(choices(page)).toHaveCount(40);
    const menu = await page.getByRole("menu").boundingBox();
    const height = page.viewportSize()?.height ?? 0;
    const width = page.viewportSize()?.width ?? 0;
    if (!menu) throw new Error("The list is not visible");
    expect(menu.y + menu.height).toBeLessThanOrEqual(height);
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(width);
    await page.keyboard.press("End");
    await expect(choices(page).last()).toBeFocused();
    await expect(choices(page).last()).toBeInViewport();
    await expectNoOverflow(page);
  });

  test("on a phone it is large enough for a thumb", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo));
    await troubledEpics(page);
    await page.goto("/world");
    expect((await switcher(page).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await switcher(page).tap();
    for (const choice of await choices(page).all()) {
      expect((await choice.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  });
});

test("without an epic the list says what will happen", async ({ page }) => {
  await page.route("**/api/epics", (route) => route.fulfill({ json: { epics: [] } }));
  await page.goto("/");
  await expect(page.getByText("No epics yet")).toBeVisible();
  await expect(page.getByText(/^Ask an agent to/)).toBeVisible();
});

test("placeholders stand in until the first answer", async ({ page }) => {
  const answer = Promise.withResolvers<void>();
  await page.route("**/api/{epics,stream}", async (route) => {
    await answer.promise;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByLabel("Loading the epics")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  answer.resolve();
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByLabel("Loading the epics")).toHaveCount(0);
});

test("reduced motion stops every animation of the page", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await severalEpics(page);
  await page.goto("/");
  await expect(cards(page)).toHaveCount(6);
  const moving = await page
    .getByRole("main")
    .evaluate((main) =>
      main.getAnimations({ subtree: true }).map((item) => (item as CSSAnimation).animationName),
    );
  expect(moving.filter((name) => name?.startsWith("kaiba-"))).toEqual([]);
});

test("on a phone everything to tap is large enough", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo));
  await page.goto("/");
  await expect(cards(page)).toHaveCount(1);
  const targets = page.getByRole("main").locator("button, input, article a:not(.epic-title)");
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
    await page.goto("/");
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
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("Internal server error");
    broken = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(cards(page)).toHaveCount(1);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});
