import type { Locator, Page } from "@playwright/test";
import type { EpicDetail, EpicListItem, EpicListResponse } from "../src/shared/contracts.ts";
import type { NodeThread } from "../src/shared/truth.ts";
import { epicNav, expectNoOverflow, healthOf, isMobile, openEpics, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "example-app-42";
const TITLE = "Offline mode for the example app";
const OTHER = "example-app-70";
const OTHER_TITLE = "Share notes with a link";
const SHIPPED = "example-app-80";
const CANVAS = `/epics/${EPIC}/canvas`;
const CHAT = `/epics/${EPIC}/chat/orchestrator`;
const NODE_CHAT = `/epics/${EPIC}/chat/issue:43`;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const day = (number: number) => `2026-02-${String(number).padStart(2, "0")}T10:00:00.000Z`;
const thread = (host: NodeThread["host"], state: NodeThread["state"], minutes: number): NodeThread => ({
  host,
  url: "t3-thread://v2/example/43",
  title: null,
  role: null,
  state,
  since: ago(minutes),
  updated_at: ago(0),
  question: null,
  reset_at: null,
  linked_by: "event",
});

/** Two epics in progress and one that is done. The golden one has two agents at work and the others done. */
async function serve(page: Page): Promise<void> {
  // The server knows only the golden epic, so it stands in for the others.
  await page.route(/\/api\/epics\/example-app-(70|80)\b/, async (route) => {
    const { pathname } = new URL(route.request().url());
    const id = /example-app-\d+/.exec(pathname)![0];
    const response = await route.fetch({ url: route.request().url().replace(id, EPIC) });
    if (pathname !== `/api/epics/${id}`) return route.fulfill({ response });
    const detail = (await response.json()) as EpicDetail;
    await route.fulfill({ response, json: { ...detail, state: { ...detail.state, epic_id: id } } });
  });
  await patchJson<EpicDetail>(page, `/api/epics/${EPIC}`, (detail) => {
    detail.truth.epic = { status: "active", closed_at: null };
    detail.truth.coordinator = { ...thread("t3code", "running", 20), role: "orchestrator" };
    for (const [id, observed] of [
      ["issue:43", thread("claudeAgent", "running", 12)],
      ["issue:44", thread("codex", "asking", 5)],
    ] as const) {
      detail.truth.nodes[id] = { status: "running", reason: "thread", thread: observed, pr: null };
    }
    return detail;
  });
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => {
    const epic = (id: string, title: string, change: Partial<EpicListItem>): EpicListItem => ({
      ...(golden as EpicListItem),
      epic_id: id,
      title,
      status: "active",
      closed_at: null,
      health: healthOf("running", { done: 3, total: 8 }),
      ...change,
    });
    return {
      epics: [
        epic(EPIC, TITLE, { started_at: day(2), updated_at: day(9) }),
        epic(OTHER, OTHER_TITLE, { repo: "example/notes-web", icon_url: null, started_at: day(1), updated_at: day(4) }),
        epic(SHIPPED, "Shipped last", { status: "closed", health: healthOf("done"), closed_at: day(8) }),
      ],
    };
  });
}

const row = (page: Page, id: string) => epicNav(page).locator(`[data-epic-link="${id}"]`);
const chevron = (page: Page, title: string) => epicNav(page).getByRole("button", { name: `Agents of ${title}` });
const agents = (page: Page, title = TITLE) => epicNav(page).getByRole("list", { name: `Agents of ${title}` });
const agentRows = (page: Page) => agents(page).locator("[data-agent]");
const doneFold = (page: Page) => epicNav(page).locator("[data-done-fold]");
const agentFold = (page: Page) => agents(page).getByRole("button", { name: /^Done \d+$/ });
const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error("It is not visible");
  return found;
};

test("a row of an epic has its color, its project and its name", async ({ page }, testInfo) => {
  await serve(page);
  await page.goto(CANVAS);
  await openEpics(page);
  const golden = row(page, EPIC);
  const icon = golden.getByRole("img", { name: "example/app" });
  await expect.poll(() => icon.locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  // Without a logo, the initials of the project.
  const other = row(page, OTHER).getByRole("img", { name: "example/notes-web" });
  await expect(other).toHaveText("NW");
  await expect(other.locator("img")).toHaveCount(0);

  const [color, logo, name] = await Promise.all(
    [golden.locator(".epic-row-color"), icon, golden.locator(".epic-row-title")].map(box),
  );
  expect(color!.x + color!.width).toBeLessThanOrEqual(logo!.x);
  expect(logo!.x + logo!.width).toBeLessThanOrEqual(name!.x);
  await expect(golden.locator(".epic-row-title")).toHaveText(TITLE);
  const colors = await epicNav(page)
    .locator(".epic-row-color")
    .evaluateAll((all) => all.map((part) => getComputedStyle(part).backgroundColor));
  expect(colors).not.toContain("rgba(0, 0, 0, 0)");
  await expectNoOverflow(page);
  await shot(page, testInfo, "sidebar-rows");
});

test("an epic opens to its orchestrator, then its agents, then the done ones", async ({ page }, testInfo) => {
  await serve(page);
  await page.goto(CANVAS);
  await openEpics(page);
  // The epic of the page shows its agents by itself, another one by its chevron.
  await expect(chevron(page, TITLE)).toHaveAttribute("aria-expanded", "true");
  await expect(chevron(page, OTHER_TITLE)).toHaveAttribute("aria-expanded", "false");
  await expect(agents(page, OTHER_TITLE)).toHaveCount(0);
  await chevron(page, OTHER_TITLE).click();
  await expect(chevron(page, OTHER_TITLE)).toHaveAttribute("aria-expanded", "true");
  await expect(agents(page, OTHER_TITLE).locator("[data-agent]").first()).toBeVisible();
  await chevron(page, OTHER_TITLE).click();
  await expect(chevron(page, OTHER_TITLE)).toHaveAttribute("aria-expanded", "false");
  await expect(agents(page, OTHER_TITLE)).toBeHidden();

  const rows = agentRows(page);
  await expect(rows).toHaveText([/^Orchestrator/, /#44Has a question5m$/, /#43Working12m$/]);
  for (const [index, provider] of ["T3 Code", "Codex", "Claude Code"].entries()) {
    await expect(rows.nth(index).getByRole("img", { name: provider })).toBeVisible();
  }
  const fold = agentFold(page);
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  // Below the agents that are at work.
  expect((await box(fold)).y).toBeGreaterThan((await box(rows.nth(2))).y);
  await shot(page, testInfo, "sidebar-agents");
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await expect(rows.nth(3)).toContainText("Done");

  await rows.nth(2).click();
  await expect(page).toHaveURL(NODE_CHAT);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add a transactional note store");
  await openEpics(page);
  await expect(agentRows(page).nth(2)).toHaveAttribute("aria-current", "page");
});

test("what is open stays open after a reload, and what was closed stays closed", async ({ page }) => {
  await serve(page);
  await page.goto(CANVAS);
  await openEpics(page);
  await chevron(page, OTHER_TITLE).click();
  await agentFold(page).click();
  await expect(agentRows(page).nth(3)).toBeVisible();
  await page.reload();
  await openEpics(page);
  for (const title of [TITLE, OTHER_TITLE]) await expect(chevron(page, title)).toHaveAttribute("aria-expanded", "true");
  await expect(agentFold(page)).toHaveAttribute("aria-expanded", "true");

  // Also the epic of the page.
  await chevron(page, TITLE).click();
  await expect(chevron(page, TITLE)).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await openEpics(page);
  await expect(chevron(page, OTHER_TITLE)).toHaveAttribute("aria-expanded", "true");
  await expect(chevron(page, TITLE)).toHaveAttribute("aria-expanded", "false");
});

test("the done epics are pinned to the bottom, and grow upward", async ({ page }, testInfo) => {
  await serve(page);
  await page.goto(CANVAS);
  await openEpics(page);
  const header = doneFold(page);
  await expect(header).toHaveAccessibleName("Done 1");
  await expect(header).toHaveAttribute("aria-expanded", "false");
  /** From the end of the list of epics to the end of the done section. */
  const below = async () => {
    const [nav, section] = await Promise.all([box(epicNav(page)), box(page.locator(".done-section").last())]);
    return Math.round(nav.y + nav.height - section.y - section.height);
  };
  await expect.poll(below).toBe(0);
  const before = (await box(header)).y;
  // Nothing but the header, so it is at the bottom.
  const nav = await box(epicNav(page));
  expect(nav.y + nav.height - before - (await box(header)).height).toBeLessThanOrEqual(8);
  await expect(row(page, SHIPPED)).toHaveCount(0);

  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, SHIPPED)).toBeVisible();
  await expect.poll(async () => (await box(header)).y).toBeLessThan(before - 30);
  expect((await box(row(page, SHIPPED))).y).toBeGreaterThan((await box(header)).y);
  await expect.poll(below).toBe(0);
  await shot(page, testInfo, "sidebar-done");

  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await expect(row(page, SHIPPED)).toBeHidden();
  await expect.poll(async () => Math.round((await box(header)).y)).toBe(Math.round(before));
});

test.describe("with a keyboard", () => {
  test.beforeEach(({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "a phone has no keyboard of its own");
    return serve(page);
  });

  /** Which of the rows that are in sight has the focus. */
  const at = (page: Page) =>
    epicNav(page).evaluate((nav) =>
      [...nav.querySelectorAll("[data-stop]")]
        .filter((each) => !each.closest(".fold:not([data-open])"))
        .indexOf(document.activeElement!),
    );

  test("the keys of Vim move through the sidebar, open and close, and lead on", async ({ page }) => {
    await page.goto(CANVAS);
    await expect(agentRows(page)).toHaveCount(3);
    await page.keyboard.press("e");
    const epic = row(page, EPIC);
    await expect(epic).toBeFocused();
    const boss = agentRows(page).first();
    const asking = agentRows(page).nth(1);
    await page.keyboard.press("j");
    await expect(boss).toBeFocused();
    await page.keyboard.press("j");
    await expect(asking).toBeFocused();
    await page.keyboard.press("k");
    await expect(boss).toBeFocused();
    await page.keyboard.press("Control+n");
    await expect(asking).toBeFocused();
    await page.keyboard.press("Control+p");
    await expect(boss).toBeFocused();

    // From an agent, h leads to its epic, and then closes it.
    await page.keyboard.press("h");
    await expect(epic).toBeFocused();
    await page.keyboard.press("h");
    await expect(chevron(page, TITLE)).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("l");
    await expect(chevron(page, TITLE)).toHaveAttribute("aria-expanded", "true");
    await expect(epic).toBeFocused();
    await page.keyboard.press("l");
    await expect(boss).toBeFocused();

    await page.keyboard.press("G");
    await expect(doneFold(page)).toBeFocused();
    await page.keyboard.press("l");
    await expect(doneFold(page)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("l");
    await expect(row(page, SHIPPED)).toBeFocused();
    await page.keyboard.press("k");
    await page.keyboard.press("h");
    await expect(doneFold(page)).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await expect(epic).toBeFocused();

    await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(CHAT);
    // Who picked an agent writes to it, once its chat is there.
    await expect(page.getByRole("textbox", { name: "Message to T3 Code" })).toBeFocused();
    await epic.focus();
    await page.keyboard.press("G");
    await page.keyboard.press("k");
    await expect(row(page, OTHER)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`/epics/${OTHER}/chat/orchestrator`);
    // Its requests for the made up epic are answered before the routes are gone.
    await expect(page.getByRole("textbox", { name: "Message to T3 Code" })).toBeVisible();
  });

  test("Ctrl+D and Ctrl+U go half a page", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.goto(CANVAS);
    await expect(agentRows(page)).toHaveCount(3);
    await row(page, EPIC).focus();
    const half = await row(page, EPIC).evaluate((element) =>
      Math.max(1, Math.floor(element.closest("nav")!.clientHeight / 2 / (element as HTMLElement).offsetHeight)),
    );
    expect(half).toBeGreaterThan(1);
    await page.keyboard.press("Control+d");
    await expect.poll(() => at(page)).toBe(half);
    await page.keyboard.press("Control+u");
    await expect.poll(() => at(page)).toBe(0);
  });

  test("the epics page moves from card to card, and not while somebody types", async ({ page }) => {
    await page.goto("/epics");
    const card = (id: string) => page.locator(`article[data-epic="${id}"]`);
    const done = page.getByRole("button", { name: "Done 1" });
    await expect(card(EPIC)).toBeVisible();
    // Until something of the list has the focus, the arrows scroll the page.
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("body")).toBeFocused();
    await page.keyboard.press("j");
    await expect(card(EPIC)).toBeFocused();
    await page.keyboard.press("j");
    await expect(card(OTHER)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(done).toBeFocused();
    await page.keyboard.press("k");
    await expect(card(OTHER)).toBeFocused();
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await expect(card(EPIC)).toBeFocused();
    await page.keyboard.press("G");
    await expect(done).toBeFocused();
    await page.keyboard.press("Control+u");
    await expect(card(EPIC)).toBeFocused();
    await page.keyboard.press("Control+d");
    await expect(done).toBeFocused();

    await page.keyboard.press("l");
    await expect(done).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("l");
    await expect(card(SHIPPED)).toBeFocused();
    const title = card(SHIPPED).locator("h3").getByRole("button");
    await page.keyboard.press("l");
    await expect(title).toHaveAttribute("aria-expanded", "true");
    await expect(card(SHIPPED)).toBeFocused();
    await page.keyboard.press("h");
    await expect(title).toHaveAttribute("aria-expanded", "false");

    const search = page.getByRole("searchbox", { name: "Search epics" });
    await search.focus();
    await page.keyboard.type("jkgGhl");
    await page.keyboard.press("Control+n");
    await expect(search).toHaveValue("jkgGhl");
    await expect(search).toBeFocused();
    await search.fill("");

    await card(OTHER).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`/epics/${OTHER}/canvas`);
  });

  test("f toggles full screen, but not while somebody types", async ({ page }) => {
    const isFull = () => page.evaluate(() => document.fullscreenElement !== null);
    await page.goto("/epics");
    await expect(page.locator("article[data-epic]").first()).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search epics" });
    await search.focus();
    await page.keyboard.press("f");
    await expect(search).toHaveValue("f");
    expect(await isFull()).toBe(false);
    await search.fill("");
    await search.blur();
    for (const modified of ["Control+f", "Alt+f"]) {
      await page.keyboard.press(modified);
      expect(await isFull()).toBe(false);
    }
    await page.keyboard.press("f");
    await expect.poll(isFull).toBe(true);
    await page.keyboard.press("f");
    await expect.poll(isFull).toBe(false);
  });
});

test("? lists the shortcuts", async ({ page }, testInfo) => {
  await serve(page);
  await page.goto("/epics");
  await expect(page.locator("article[data-epic]").first()).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await page.keyboard.press("?");
  for (const text of ["Lists", "Anywhere", "Move down and up", "Half a page", "Full screen", "Go to the epics"]) {
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  }
  await expectNoOverflow(page);
  await shot(page, testInfo, "shortcuts");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("?");
  await expect(dialog).toHaveCount(0);

  // A finger has no use for the button that says so.
  const button = page.getByRole("button", { name: "Keyboard shortcuts" });
  if (isMobile(testInfo)) return void (await expect(button).toBeHidden());
  await button.click();
  await expect(dialog).toBeVisible();
});

test("the World button is at the right of the view bar, in its middle", async ({ page }, testInfo) => {
  await serve(page);
  const bar = page.locator(".view-bar");
  const button = page.getByRole("button", { name: "World state" });
  const epics = page.getByRole("button", { name: "Epics", exact: true });
  for (const width of isMobile(testInfo) ? [320, 360, 390] : [768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of [CHAT, NODE_CHAT, `/epics/${EPIC}/sequence`, `/epics/${EPIC}/summary`]) {
      const where = `${width} ${path}`;
      await page.goto(path);
      await expect(button).toBeVisible();
      const [frame, own, toggle] = await Promise.all([bar, button, page.getByRole("navigation", { name: "View" })].map(box));
      expect(frame!.x + frame!.width - own!.x - own!.width, where).toBeLessThanOrEqual(16);
      expect(Math.abs(own!.y + own!.height / 2 - (frame!.y + frame!.height / 2)), where).toBeLessThanOrEqual(1.5);
      expect(own!.x, where).toBeGreaterThanOrEqual(toggle!.x + toggle!.width - 0.5);
      // Neither is the button for the epics below the toggle.
      if (await epics.isVisible()) {
        const left = await box(epics);
        expect(left.x + left.width, where).toBeLessThanOrEqual(toggle!.x + 0.5);
      }
      await expectNoOverflow(page);
    }
  }
  await page.goto(CHAT);
  await expect(button).toBeVisible();
  await shot(page, testInfo, "view-bar-chat");
  // The canvas has a tab of its own for the world.
  await page.goto(CANVAS);
  await expect(page.locator('[data-node="phase:charter"]')).toBeVisible();
  await expect(button).toBeHidden();
});

test("on a phone the sheet has the epics and their agents", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo), "a wide window has them beside the page");
  await serve(page);
  await page.goto(CHAT);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITLE);
  await expect(epicNav(page)).toHaveCount(0);
  await openEpics(page);
  await expect(agentRows(page)).toHaveCount(3);
  for (const target of [row(page, EPIC), chevron(page, TITLE), agentRows(page).nth(1), agentFold(page), doneFold(page)]) {
    expect((await box(target)).height).toBeGreaterThanOrEqual(44);
  }
  await shot(page, testInfo, "sidebar-sheet");
  await agentRows(page).nth(2).click();
  await expect(page).toHaveURL(NODE_CHAT);
  await expect(epicNav(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add a transactional note store");
});
