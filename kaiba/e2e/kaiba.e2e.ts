import type { Page } from "@playwright/test";
import type { EpicListItem, EpicListResponse } from "../src/shared/contracts.ts";
import { lowContrast } from "./contrast.ts";
import { epicNav as sidebar, expectNoOverflow, healthOf, isMobile, openEpics, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const GOLDEN = "example-app-42";
const RUNNING = ["example-app-70", "example-app-71", "example-app-72"] as const;
const day = (number: number) => `2026-02-${String(number).padStart(2, "0")}T10:00:00.000Z`;

/** Three epics in progress and two that are done. The server knows only the golden one, so it stands in for all. */
async function serveEpics(page: Page): Promise<void> {
  await page.route(/\/api\/epics\/example-app-(7|8)\d/, async (route) => {
    const url = route.request().url().replace(/example-app-\d+/, GOLDEN);
    await route.fulfill({ response: await route.fetch({ url }) });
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
        epic(RUNNING[0], "Healthy and old", { started_at: day(1), updated_at: day(9) }),
        epic("example-app-80", "Shipped last", { status: "closed", health: healthOf("done"), closed_at: day(8) }),
        epic(RUNNING[1], "Two nodes failed in an epic with a title that is too long for its place", {
          started_at: day(2),
          updated_at: day(4),
          nodes: { ...(golden as EpicListItem).nodes, failed: 2 },
        }),
        golden as EpicListItem,
        epic(RUNNING[2], "Healthy and new", { started_at: day(3), updated_at: day(3) }),
      ],
    };
  });
}

/** The rows of the epics, and not those of their agents. */
const rows = (page: Page, group: "In progress" | "Done") =>
  sidebar(page).getByRole("list", { name: group, exact: true }).locator("[data-epic-link]");
const row = (page: Page, id: string) => sidebar(page).locator(`[data-epic-link="${id}"]`);
/** The agents of an epic have a fold of their own with the same word. */
const doneFold = (page: Page) => sidebar(page).locator("[data-done-fold]");
const view = (page: Page) => page.getByRole("navigation", { name: "View" });

test.describe("the address", () => {
  test("of Kaiba leads to the epic with the latest news, and back does not return to it", async ({ page }) => {
    await serveEpics(page);
    await page.goto("/world");
    await page.getByRole("navigation").getByRole("link", { name: "Kaiba", exact: true }).click();
    await expect(page).toHaveURL(`/epics/${RUNNING[0]}/canvas`);
    await expect(page.locator('[data-node="issue:43"]')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("/world");
  });

  test("stays the same when Kaiba is chosen again, and back leaves at once", async ({ page }) => {
    await serveEpics(page);
    await page.goto("/world");
    const tab = page.getByRole("navigation").getByRole("link", { name: "Kaiba", exact: true });
    await tab.click();
    await expect(page.locator('[data-node="issue:43"]')).toBeVisible();
    await expect(tab).toHaveAttribute("aria-current", "page");
    const entries = await page.evaluate(() => history.length);
    await tab.click();
    await page.getByRole("banner").getByRole("link", { name: "Kaiba" }).first().click();
    await expect(page).toHaveURL(`/epics/${RUNNING[0]}/canvas`);
    expect(await page.evaluate(() => history.length)).toBe(entries);
    await page.goBack();
    await expect(page).toHaveURL("/world");
  });

  test("of Kaiba leads to the epic of the last visit, also after a reload", async ({ page }) => {
    await serveEpics(page);
    await page.goto(`/epics/${RUNNING[2]}/summary`);
    await expect(page.locator(".summary-hero")).toBeVisible();
    await page.goto("/");
    await expect(page).toHaveURL(`/epics/${RUNNING[2]}/canvas`);
    await expect(page.locator('[data-node="issue:43"]')).toBeVisible();
  });

  test("of a chat from before leads to its place now", async ({ page }) => {
    await page.goto(`/chat/${GOLDEN}/issue:43?from=mail`);
    await expect(page).toHaveURL(`/epics/${GOLDEN}/chat/issue:43?from=mail`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add a transactional note store");
    for (const address of ["/chat", `/epics/${GOLDEN}/chat`]) {
      await page.goto(address);
      await expect(page).toHaveURL(`/epics/${GOLDEN}/chat/orchestrator`);
      await expect(page.getByRole("textbox", { name: "Message to T3 Code" })).toBeVisible();
    }
  });

  test("of the orchestrator is a chat", async ({ page }) => {
    await page.goto(`/epics/${GOLDEN}/chat/orchestrator`);
    await expect(page).toHaveTitle(`Chat · orchestrator · ${GOLDEN} · Kaiba`);
    await expect(page.getByRole("heading", { level: 1, name: "Offline mode for the example app" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message to T3 Code" })).toBeVisible();
  });
});

test.describe("the list of epics", () => {
  test("has what is in progress at its top, and hides what is done", async ({ page }, testInfo) => {
    await serveEpics(page);
    await page.goto("/");
    await openEpics(page);
    // The text of a row begins with the initials of its project.
    await expect(rows(page, "In progress")).toHaveText([/Healthy and new/, /Two nodes failed/, /Healthy and old/]);
    await expect(rows(page, "In progress").nth(0)).toContainText("3/8");
    await expect(rows(page, "In progress").nth(0).getByRole("img", { name: "example/app" })).toBeVisible();
    await expect(rows(page, "In progress").nth(1)).toContainText("Needs attention: 2 nodes failed");
    await expect(rows(page, "In progress").nth(2)).toHaveAttribute("aria-current", "page");
    await expect(sidebar(page).locator("[data-attention]")).toHaveCount(1);
    await expect(rows(page, "Done")).toHaveCount(0);
    await shot(page, testInfo, "kaiba-epics");
    expect(await lowContrast(sidebar(page))).toEqual([]);

    // Each has a color of its own, and it stays.
    const colors = () =>
      sidebar(page)
        .locator(".epic-row-color")
        .evaluateAll((all) => all.map((part) => getComputedStyle(part).backgroundColor));
    const before = await colors();
    expect(new Set(before).size).toBe(3);

    const fold = doneFold(page);
    await expect(fold).toHaveAccessibleName("Done 2");
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await fold.click();
    await expect(rows(page, "Done")).toHaveText([/Shipped last/, /Offline mode for the example app/]);
    await page.reload();
    await openEpics(page);
    await expect(rows(page, "Done")).toHaveCount(2);
    expect((await colors()).slice(0, 3)).toEqual(before);
  });

  test("keeps the focus on an epic while another one changes", async ({ page }) => {
    await serveEpics(page);
    let isLater = false;
    await page.route("**/api/epics", async (route) => {
      if (!isLater) return route.fallback();
      const list = EPICS.map((epic) =>
        epic.epic_id === RUNNING[2]
          ? { ...epic, updated_at: day(10), health: healthOf("running", { done: 4, total: 8 }) }
          : epic.epic_id === "example-app-80"
            ? { ...epic, closed_at: day(9) }
            : epic,
      );
      await route.fulfill({ json: { epics: list } });
    });
    const answer = page.waitForResponse("**/api/epics");
    await page.goto("/");
    const EPICS = ((await (await answer).json()) as EpicListResponse).epics;
    await openEpics(page);
    await doneFold(page).click();
    for (const [id, change] of [[RUNNING[0], true], ["example-app-80", false]] as const) {
      const link = row(page, id);
      await link.focus();
      await link.evaluate((element) => element.setAttribute("data-same", ""));
      isLater = change;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(row(page, RUNNING[2])).toContainText(change ? "4/8" : "3/8");
      await expect(link).toHaveAttribute("data-same", "");
      await expect(link).toBeFocused();
    }
    // The page also loads its epic again, and the server does not know it.
    await page.goto("about:blank");
  });

  test("shows a done epic while the page does", async ({ page }) => {
    await serveEpics(page);
    await page.goto(`/epics/${GOLDEN}/canvas`);
    await openEpics(page);
    await expect(rows(page, "Done")).toHaveText([/Offline mode for the example app/]);
    await expect(rows(page, "Done")).toHaveAttribute("aria-current", "page");
  });

  test("leads to another epic in the same view, without the node of the one before", async ({ page }, testInfo) => {
    await serveEpics(page);
    for (const [from, to] of [
      ["canvas?node=issue:43", "canvas"],
      ["summary", "summary"],
      ["chat/issue:43", "chat/orchestrator"],
      ["chat/orchestrator", "chat/orchestrator"],
    ]) {
      await page.goto(`/epics/${GOLDEN}/${from}`);
      await openEpics(page);
      await row(page, RUNNING[2]).click();
      await expect(page).toHaveURL(`/epics/${RUNNING[2]}/${to}`);
      // The sheet is in front of the page, so it goes. The sidebar stays.
      await expect(sidebar(page)).toBeVisible({ visible: !isMobile(testInfo) });
      await page.goBack();
      await expect(page).toHaveURL(`/epics/${GOLDEN}/${from}`);
    }
  });

  test("can be wider and narrower, and a reload keeps it", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "a phone has a sheet");
    await page.goto(`/epics/${GOLDEN}/canvas`);
    const edge = page.getByRole("separator", { name: "Resize the list of epics" });
    const list = page.getByRole("complementary", { name: "Epics" });
    const width = async () => Math.round((await list.boundingBox())?.width ?? 0);
    expect(await width()).toBe(256);
    const box = await edge.boundingBox();
    if (!box) throw new Error("The edge is not visible");
    await page.mouse.move(box.x + 4, 400);
    await page.mouse.down();
    await page.mouse.move(box.x + 64, 400, { steps: 4 });
    await page.mouse.up();
    await expect.poll(width).toBe(316);
    await page.reload();
    await expect.poll(width).toBe(316);

    await page.getByRole("button", { name: "Hide the list of epics" }).click();
    const show = page.getByRole("button", { name: "Show the list of epics" });
    await expect(show).toBeFocused();
    await expect(sidebar(page)).toHaveCount(0);
    await expect.poll(width).toBeLessThan(50);
    await page.reload();
    await show.click();
    await expect(page.getByRole("button", { name: "Hide the list of epics" })).toBeFocused();
    await expect.poll(width).toBe(316);
  });

  test("says what is wrong, and can be tried again", async ({ page }) => {
    let broken = true;
    await page.route("**/api/epics", (route) => (broken ? route.fulfill({ body: "{" }) : route.continue()));
    await page.goto("/");
    const main = page.locator(".kaiba-view");
    await expect(main.getByText("The epics could not be loaded")).toBeVisible();
    broken = false;
    await main.getByRole("button", { name: "Try again" }).click();
    await expect(page).toHaveURL(`/epics/${GOLDEN}/canvas`);
  });
});

test.describe("without an epic", () => {
  test.beforeEach(({ page }) => page.route("**/api/epics", (route) => route.fulfill({ json: { epics: [] } })));

  test("Kaiba says what will happen", async ({ page }, testInfo) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "No epics yet" })).toBeVisible();
    await expect(page).toHaveURL("/");
    await expect(view(page)).toHaveCount(0);
    await expectNoOverflow(page);
    await shot(page, testInfo, "kaiba-empty");
  });

  test("the chat has a friendly empty page, and offers the world", async ({ page }, testInfo) => {
    await page.goto("/chat");
    await expect(page.getByRole("heading", { name: "No chats yet" })).toBeVisible();
    await expect(page).toHaveURL("/chat");
    await expect(page.getByRole("textbox")).toHaveCount(0);
    // Without an epic there is no toggle, and nobody offers to start one yet.
    await expect(view(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New epic" })).toHaveCount(0);
    await expectNoOverflow(page);
    await shot(page, testInfo, "kaiba-chat-empty");
    await page.getByRole("button", { name: "Look at the world" }).click();
    await expect(page).toHaveURL("/world");
  });
});

test("the toggle changes the view of the epic", async ({ page }, testInfo) => {
  await page.goto(`/epics/${GOLDEN}/canvas`);
  const [graph, chat] = [view(page).getByRole("link", { name: "Graph" }), view(page).getByRole("link", { name: "Chat" })];
  await expect(graph).toHaveAttribute("aria-current", "page");
  await chat.click();
  await expect(page).toHaveURL(`/epics/${GOLDEN}/chat/orchestrator`);
  await expect(chat).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1, name: "Offline mode for the example app" })).toBeVisible();
  await shot(page, testInfo, "kaiba-chat");

  const more = view(page).getByRole("button");
  await more.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Sequence" }).press("Enter");
  await expect(page).toHaveURL(`/epics/${GOLDEN}/sequence`);
  await expect(more).toHaveAccessibleName("Sequence, more views");
  await shot(page, testInfo, "kaiba-sequence");
  await graph.click();
  await expect(page).toHaveURL(`/epics/${GOLDEN}/canvas`);
  await expect(more).toHaveAccessibleName("More views");
  if (!isMobile(testInfo)) return;
  for (const part of await view(page).locator("a, button").all()) {
    const box = await part.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(40);
  }
});

for (const width of [900, 1024, 1280, 1440, 1920]) {
  test(`the toggle is in the middle and covers nothing in a window of ${width} pixels`, async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "there it has a row of its own");
    await serveEpics(page);
    await page.setViewportSize({ width, height: 800 });
    for (const isCollapsed of [false, true]) {
      for (const query of ["", "?node=issue:43"]) {
        const name = `${width}${isCollapsed ? " without the list" : ""}${query}`;
        await page.goto("/world");
        await page.evaluate((value) => localStorage.setItem("kaiba:epics:collapsed", value), String(isCollapsed));
        await page.goto(`/epics/${RUNNING[1]}/canvas${query}`);
        await expect(page.locator('[data-node="issue:43"]')).toBeVisible();
        await expect(page.locator(".inspector[data-open]")).toHaveCount(query ? 1 : 0);
        await page.waitForTimeout(500);
        const boxes = await page.evaluate(() => {
          const of = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().toJSON();
          return {
            toggle: of(".view-toggle"),
            others: { orchestrator: of(".view-orchestrator"), tabs: of(".canvas-tabs"), inspector: of(".inspector[data-open]") },
            page: of(".kaiba-view"),
          };
        });
        const { toggle, others } = boxes;
        for (const [other, box] of Object.entries(others)) {
          if (!box) continue;
          const isApart =
            box.right <= toggle.left || box.left >= toggle.right || box.bottom <= toggle.top || box.top >= toggle.bottom;
          expect(isApart, `${name}: ${other}`).toBe(true);
        }
        const middle = (box: DOMRect) => box.left + box.width / 2;
        expect(Math.abs(middle(toggle) - middle(boxes.page)), name).toBeLessThan(2);
        await expectNoOverflow(page);
      }
    }
  });
}

test("a replay and the tabs never cover each other next to a wide list of epics", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "there the list is a sheet");
  test.slow();
  await serveEpics(page);
  await page.addInitScript(() => localStorage.setItem("kaiba:epics:width", "384"));
  for (const width of [870, 900, 1024, 1200, 1280, 1380, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/epics/${RUNNING[1]}/canvas`);
    await expect(page.locator('[data-node="phase:charter"]')).toBeVisible();
    expect((await page.locator(".epic-sidebar").boundingBox())?.width).toBeCloseTo(384, -1);
    const settings = page.getByRole("button", { name: "Settings", exact: true });
    await settings.click();
    await page.getByLabel("Position in the history").fill("30");
    await settings.click();
    /** Which two of the things above the canvas are in front of each other. */
    const covered = () =>
      page.evaluate(() => {
        const names = [".replay-chip", ".canvas-tabs", ".view-toggle", ".view-orchestrator", ".inspector[data-open]", '[data-node="phase:charter"]'];
        const shown = names.flatMap((name) => {
          const at = document.querySelector(name)?.getBoundingClientRect();
          return at ? [{ name, at }] : [];
        });
        // A card may be below the panel, and nothing else may be.
        return shown.flatMap((a, index) =>
          shown
            .slice(index + 1)
            .filter(({ name, at }) => !(a.name.startsWith(".inspector") && name.startsWith("[")) &&
              a.at.left < at.right - 0.5 && at.left < a.at.right - 0.5 && a.at.top < at.bottom - 0.5 && at.top < a.at.bottom - 0.5)
            .map(({ name }) => `${a.name} and ${name}`),
        );
      });
    await page.getByRole("button", { name: "Fit to screen" }).click();
    await expect.poll(covered, { message: `${width}px` }).toEqual([]);
    await page.locator('[data-node="phase:charter"]').focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".inspector[data-open]")).toBeVisible();
    await expect.poll(covered, { message: `${width}px with a node` }).toEqual([]);
    await page.getByRole("button", { name: "Jump to live" }).click();
    await expect(page.locator(".replay-chip")).toHaveCount(0);
  }
});

test.describe("a refresh", () => {
  const button = (page: Page) => page.getByRole("banner").getByRole("button", { name: "Refresh", exact: true });
  /** How often the page has asked for each path, and what it has sent to refresh. */
  function count(page: Page) {
    const asked: Record<string, number> = {};
    page.on("request", (request) => {
      const key = `${request.method()} ${new URL(request.url()).pathname}`;
      asked[key] = (asked[key] ?? 0) + 1;
    });
    return (key: string) => asked[key] ?? 0;
  }

  test("reads everything again first, and then loads the page", async ({ page }, testInfo) => {
    const answer = Promise.withResolvers<void>();
    await page.route("**/api/refresh", async (route) => {
      await answer.promise;
      await route.fulfill({ json: { ok: true, refreshed_at: new Date().toISOString() } });
    });
    const asked = count(page);
    await page.goto(`/epics/${GOLDEN}/canvas`);
    await expect(page.locator('[data-node="issue:43"]')).toBeVisible();
    await expect(page.getByRole("banner").getByText("Live", { exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    const before = [asked("GET /api/epics"), asked(`GET /api/epics/${GOLDEN}`)];
    await button(page).click();
    await expect(button(page)).toHaveAttribute("aria-busy", "true");
    // A second click while it runs asks for nothing.
    await button(page).click({ force: true });
    await page.waitForTimeout(300);
    expect([asked("GET /api/epics"), asked(`GET /api/epics/${GOLDEN}`)]).toEqual(before);
    answer.resolve();
    await expect(button(page)).toHaveAttribute("aria-busy", "false");
    expect(asked("POST /api/refresh")).toBe(1);
    // The epic is loaded by the page, and in a wide window by its agents in the list of epics, too.
    const [list = 0, epic = 0] = before;
    expect([asked("GET /api/epics"), asked(`GET /api/epics/${GOLDEN}`)]).toEqual([list + 1, epic + (isMobile(testInfo) ? 1 : 2)]);
    await expect(button(page)).toHaveAttribute("title", /^Refresh\. Updated just now$/);
    if (isMobile(testInfo)) {
      const box = await button(page).boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
  });

  test.describe("that the server does not know", () => {
    test.use({ allowedProblems: [/status of 404/] });

    test("loads the page all the same, on every page", async ({ page }) => {
      await page.route("**/api/refresh", (route) => route.fulfill({ status: 404, json: { error: "There is no such route" } }));
      const asked = count(page);
      for (const path of ["/epics", "/world", "/settings"]) {
        await page.goto(path);
        await expect(page.getByRole("banner").getByText("Live", { exact: true })).toBeVisible();
        await page.waitForTimeout(300);
        const before = asked("GET /api/epics");
        await button(page).click();
        await expect.poll(() => asked("GET /api/epics"), path).toBe(before + 1);
        await expect(page.getByRole("alert")).toHaveCount(0);
      }
    });
  });

  test("says how old the page is", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "a phone has no room for it");
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.clock.install();
    await page.goto("/epics");
    await expect(page.locator("[data-epic]")).toBeVisible();
    const age = page.getByRole("banner").getByText(/^Updated /);
    await expect(age).toHaveText("Updated just now");
    await page.clock.runFor(20_000);
    await expect(age).toHaveText(/^Updated (19|20|21) s ago$/);
  });

  test("happens by itself when somebody comes back, and when the network does", async ({ page }) => {
    await page.clock.install();
    const asked = count(page);
    await page.goto("/epics");
    await expect(page.locator("[data-epic]")).toBeVisible();
    await expect(page.getByRole("banner").getByText("Live", { exact: true })).toBeVisible();
    await page.clock.runFor(10_000);
    const before = asked("GET /api/epics");
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await expect.poll(() => asked("GET /api/epics")).toBe(before + 1);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => asked("GET /api/epics")).toBe(before + 2);
    // Only the button asks the server to read everything again.
    expect(asked("POST /api/refresh")).toBe(0);
  });
});
