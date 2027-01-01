import type { Locator, Page } from "@playwright/test";
import type { EpicEvent, WorldSnapshot } from "../src/shared/contracts.ts";
import { fold } from "../src/shared/fold.ts";
import type { Blocker, EpicHealthState } from "../src/shared/health.ts";
import type { NodeThread, NodeTruth } from "../src/shared/truth.ts";
import { syntheticEpic } from "../tests/client/replay/synthetic.ts";
import { fixtureTruth } from "./fixtures/truth.ts";
import { serveLive } from "./live.ts";
import { expectNoOverflow, hideEpics, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

test.beforeEach(({ page }) => hideEpics(page));

// The status of the epic, the two views of the node panel, and how the panels share the canvas. The server
// observes the threads, so here every answer about them comes from the test.

const CANVAS = "/epics/example-app-42/canvas";
const NOW = Date.parse("2026-01-05T11:30:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const QUESTION = "Should the queue use IndexedDB or a file?";
const thread = (state: NodeThread["state"], more: Partial<NodeThread> = {}): NodeThread => ({
  host: "t3code",
  url: "t3-thread://v2/example/44",
  title: "Queue edits while offline",
  role: null,
  state,
  since: ago(12),
  updated_at: ago(1),
  question: null,
  reset_at: null,
  linked_by: "event",
  ...more,
});
const asking = thread("asking", {
  question: {
    id: "q1",
    asked_at: ago(12),
    questions: [
      {
        header: "Storage",
        question: QUESTION,
        options: [
          { label: "IndexedDB", description: "" },
          { label: "A file", description: "" },
        ],
        multi: false,
      },
    ],
  } as NodeThread["question"],
});
const ASKS: Partial<NodeTruth> = { status: "waiting", reason: "thread", thread: asking };
const blockers: Blocker[] = [
  { id: "a", node: "issue:45", kind: "quiet", since: ago(839), summary: "Nothing has happened there for a long time" },
  { id: "b", node: "issue:44", kind: "question", since: ago(12), summary: QUESTION },
  { id: "c", node: null, kind: "limit", since: ago(5), summary: "Its usage limit is used up until 14:00 UTC" },
];

const card = (page: Page, id: string) => page.locator(`[data-node="${id}"]`);
const inspector = (page: Page) => page.locator(".inspector[data-open]");
const status = (page: Page) => page.getByTestId("epic-status");
const news = (page: Page) => page.getByTestId("status-news");
const chatButton = (page: Page) => inspector(page).locator(".node-chat");
const field = (page: Page) => inspector(page).getByRole("textbox", { name: /^Message to/ });
const option = (page: Page, name: string) => inspector(page).getByRole("button", { name, exact: true });
const side = (page: Page, name: string) => page.getByRole("complementary", { name });
const worldPanel = (page: Page) => page.getByRole("region", { name: "World", exact: true });
const worldButton = (page: Page) => page.getByRole("button", { name: "World", exact: true });
const jobsButton = (page: Page) => page.getByRole("button", { name: /^Jobs/ });
const alertsButton = (page: Page) => page.getByRole("button", { name: /^(Alerts:|No alerts)/ });
/** They can be open already, from the first look at a wide canvas. */
async function openJobs(page: Page) {
  if ((await jobsButton(page).getAttribute("aria-expanded")) === "false") await jobsButton(page).click();
  await expect(side(page, "Live jobs")).toBeVisible();
}
const isView = (page: Page, view: "overview" | "chat") => expect(inspector(page)).toHaveAttribute("data-view", view);

async function start(page: Page, address = CANVAS, seq = 36) {
  const live = await serveLive(page, seq);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({ ...body, ts: new Date(NOW).toISOString() }));
  return { live, open: () => open(page, address) };
}
async function open(page: Page, address = CANVAS) {
  await page.goto(address);
  await expect(card(page, "phase:charter")).toBeVisible({ timeout: 15_000 });
}
async function choose(page: Page, id: string) {
  await card(page, id).focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toHaveAttribute("data-about", id);
}
async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("The element is not visible");
  return found;
}
/** What has slid in is where it stays. */
const still = (locator: Locator) =>
  locator.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).filter((each) => each.effect?.getTiming().iterations !== Infinity).map(({ finished }) => finished.catch(() => {}))),
  );

test("the title bar says how the epic is in every state, without a need for color", async ({ page }, testInfo) => {
  const { live, open } = await start(page);
  const states: [EpicHealthState, string][] = [
    ["running", "In progress"],
    ["needs_you", "Needs you"],
    ["blocked", "Blocked"],
    ["done", "Done"],
    ["planned", "Planned"],
    ["failed", "Failed"],
  ];
  live.observe({}, { state: "running", done: 3, total: 8, blockers: [] });
  await open();
  const icons = new Set<string>();
  for (const [state, words] of states) {
    live.observe({}, { state, done: 3, total: 8, blockers: [] });
    await live.waitsChanged();
    await expect(status(page)).toHaveAttribute("data-state", state);
    await expect(status(page)).toContainText(words);
    await expect(status(page)).toContainText("3/8");
    await expect(status(page)).toHaveAccessibleName(`Epic status: ${words}, 3 of 8 done`);
    await expect(status(page)).toBeInViewport({ ratio: 1 });
    icons.add(await status(page).locator(".epic-status-word svg").evaluate((icon) => icon.innerHTML));
  }
  expect(icons.size).toBe(states.length);
  await expectNoOverflow(page);
  await shot(page, testInfo, "status-failed");
});

test("the oldest blocker shows, and every blocker leads to where it can be solved", async ({ page }, testInfo) => {
  const { live, open } = await start(page);
  live.observe({ "issue:44": ASKS }, { state: "needs_you", done: 3, total: 8, blockers });
  await open();
  await expect(status(page)).toContainText("Needs you");
  await expect(status(page)).toContainText("#45");
  await expect(status(page)).toContainText("13h 59m");
  await expect(status(page)).toHaveAccessibleName(/3 blockers, the oldest is #45 for 13h 59m$/);

  await status(page).click();
  const list = page.getByRole("dialog", { name: "What stands in the way" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByRole("listitem").nth(0)).toContainText("Quiet for too long");
  await expect(list.getByRole("listitem").nth(1)).toContainText(`Has a question: ${QUESTION}`);
  await expect(list.getByRole("listitem").nth(2)).toContainText("Coordinator");
  await expect(list.getByRole("listitem").nth(2)).toContainText("Usage limit");
  await still(list);
  await shot(page, testInfo, "status-blockers");

  // Escape only closes the list.
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(status(page)).toBeFocused();

  // A node opens its overview.
  await page.keyboard.press("Enter");
  await list.getByRole("button", { name: /Quiet for too long/ }).click();
  await expect(list).toHaveCount(0);
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:45");
  await isView(page, "overview");

  // A question opens the chat where it can be answered.
  await status(page).click();
  await list.getByRole("button", { name: /Has a question/ }).click();
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:44");
  await isView(page, "chat");
  await expect(inspector(page).locator('[data-panel="chat"]').getByText(QUESTION)).toBeVisible();
});

test("the blocker of the coordinator leads to its thread", async ({ page }) => {
  const { live, open } = await start(page);
  live.observe({}, { state: "needs_you", blockers: [blockers[2]!] });
  live.coordinate(thread("limited", { url: "t3-thread://v2/example/coordinator" }));
  await open();
  await status(page).click();
  await expect(page.getByRole("link", { name: /Coordinator/ })).toHaveAttribute("href", "t3-thread://v2/example/coordinator");
});

test("a change of the status is read out once, and what stays is not", async ({ page }) => {
  const { live, open } = await start(page);
  live.observe({}, { state: "running", done: 3, total: 8 });
  await open();
  await expect(status(page)).toContainText("In progress");
  await expect(news(page)).toHaveText("");
  await news(page).evaluate((element) => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver(() => said.push(element.textContent ?? "")).observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  const said = () => page.evaluate(() => Reflect.get(window, "said") as string[]);
  live.observe({}, { state: "needs_you", done: 3, total: 8 });
  await live.waitsChanged();
  await expect(news(page)).toHaveText("The epic is now: Needs you, 3 of 8 done");
  // More is done, and it is still the turn of the user.
  live.observe({}, { state: "needs_you", done: 4, total: 8 });
  await live.waitsChanged();
  await expect(status(page)).toContainText("4/8");
  expect(await said()).toEqual(["The epic is now: Needs you, 3 of 8 done"]);
});

test("a replay shows the status of its moment, from the events alone", async ({ page }) => {
  const { live, open } = await start(page, CANVAS, 80);
  live.observe({ "issue:44": ASKS }, { state: "needs_you", done: 1, total: 8, blockers });
  await open();
  await expect(status(page)).toContainText("Needs you");
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await page.getByLabel("Position in the history").fill("30");
  await expect(status(page)).toHaveAttribute("title", "As of event 30");
  await expect(status(page)).not.toContainText("Needs you");
  await expect(news(page)).toHaveText("");
  await page.getByRole("button", { name: "Jump to live" }).first().click();
  await expect(status(page)).toContainText("Needs you");
  await expect(news(page)).toHaveText("");
});

test("what is observed shows on the card, in the counts, in the jobs and in the panel", async ({ page }) => {
  const { live, open } = await start(page);
  // The log says it waits. Its agent is at work again.
  live.observe({ "issue:45": { status: "running", reason: "thread", thread: thread("running", { since: ago(4) }) } });
  await open();
  await expect(card(page, "issue:45")).toHaveAccessibleName(/, Running/);
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  // #44, #45 and the phase around them. Nothing waits any more.
  const filters = page.getByRole("complementary", { name: "Canvas settings" });
  await expect(filters.getByRole("button", { name: /^Running/ })).toHaveText(/3$/);
  await expect(filters.getByRole("button", { name: /^Waiting/ })).toHaveText(/0$/);
  await settings.click();
  await choose(page, "issue:45");
  await expect(inspector(page).getByTestId("chips")).toContainText("Running");
  await expect(inspector(page).getByTestId("node-now")).toContainText("Its agent has been working for 4m");
  await expect(inspector(page).getByTestId("difference")).toHaveText(/^Running: its agent works, the log still says \w+$/);
  await page.keyboard.press("Escape");
  await openJobs(page);
  await expect(side(page, "Live jobs").locator('[data-job="issue:45"]')).toContainText("Its agent has been working for 4m");
  await expect(side(page, "Live jobs").locator('[data-job="issue:45"]').getByLabel("Running", { exact: true })).toBeVisible();
});

test("the overview of a node needs no scrolling, and has one way to the chat", async ({ page }, testInfo) => {
  const { open } = await start(page);
  await open();
  await choose(page, "issue:45");
  const body = inspector(page).locator('[data-panel="overview"]');
  await expect(inspector(page).getByTestId("key-facts")).toBeVisible();
  await still(inspector(page));
  if (!isMobile(testInfo)) expect(await body.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
  await expect(chatButton(page)).toBeInViewport({ ratio: 1 });
  await expect(inspector(page).getByRole("tab")).toHaveCount(0);
  await expectNoOverflow(page);
  await shot(page, testInfo, "node-overview");
});

test("Escape leaves the chat first and the panel second, also where the chat is opened by a link", async ({ page }) => {
  const { open } = await start(page, `${CANVAS}?node=issue:43&view=chat`);
  await open();
  await isView(page, "chat");
  await expect(field(page)).toBeVisible({ timeout: 15_000 });
  await field(page).focus();
  await page.keyboard.press("Escape");
  await isView(page, "overview");
  await expect(chatButton(page)).toBeFocused();
  await expect(page).toHaveURL(`${CANVAS}?node=issue:43`);
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  await expect(card(page, "issue:43")).toBeFocused();
  await expect(page).toHaveURL(CANVAS);
});

test("one click on a job leads to its chat, where one can write at once", async ({ page }, testInfo) => {
  const { live, open } = await start(page);
  live.observe({ "issue:45": ASKS });
  await open();
  await openJobs(page);
  const jobs = side(page, "Live jobs");
  await still(jobs);
  await shot(page, testInfo, "jobs-rows");
  await expect(jobs.locator('[data-job="issue:45"]')).toContainText(`Asks: ${QUESTION}`);
  await expect(jobs.getByRole("button", { name: "Answer #45" })).toBeVisible();
  await jobs.getByRole("button", { name: "Chat with #44" }).click();
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:44");
  await isView(page, "chat");
  await expect(field(page)).toBeVisible();
  if (isMobile(testInfo)) await field(page).tap();
  else await expect(field(page)).toBeFocused();
  await page.keyboard.type("How far are you?");
  await expect(field(page)).toHaveValue("How far are you?");
  await shot(page, testInfo, "node-chat");
});

test("the alert about a question opens the chat at that question", async ({ page }, testInfo) => {
  const { live, open } = await start(page);
  live.observe({ "issue:44": ASKS }, { state: "needs_you", blockers });
  await open();
  await alertsButton(page).click();
  const alert = side(page, "Alerts").locator("[data-alert]", { hasText: QUESTION });
  await expect(alert).toBeVisible();
  await alert.getByRole("button", { name: /^Answer/ }).click();
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:44");
  await isView(page, "chat");
  const choice = option(page, "IndexedDB");
  await expect(choice).toBeInViewport({ ratio: 1 });
  await expect(choice).toBeFocused();
  await still(inspector(page));
  await shot(page, testInfo, "node-question");
});

test("an answer opens the agent that asks, also after a look at its reviewer", async ({ page }) => {
  const { live, open } = await start(page);
  live.observe({ "issue:44": ASKS }, { state: "needs_you", blockers });
  await open();
  await choose(page, "issue:44");
  await chatButton(page).click();
  const title = inspector(page).locator('[data-panel="chat"]').getByRole("heading", { level: 3 });
  const own = await title.textContent();
  await inspector(page).getByRole("button", { name: "More about this chat" }).click();
  await page.getByRole("menuitemradio", { checked: false }).first().click();
  await expect(title).not.toHaveText(own!);
  await inspector(page).getByRole("button", { name: "Close the panel" }).click();
  await alertsButton(page).click();
  await side(page, "Alerts").getByRole("button", { name: /^Answer/ }).click();
  await expect(title).toHaveText(own!);
  await expect(option(page, "IndexedDB")).toBeFocused();
});

test("the world has a button on the right, and is remembered", async ({ page }, testInfo) => {
  const { open } = await start(page);
  await open();
  await expect(worldButton(page)).toHaveAttribute("aria-expanded", "false");
  await worldButton(page).click();
  await expect(worldPanel(page)).toBeVisible();
  await expect(worldButton(page)).toHaveAttribute("aria-expanded", "true");
  await still(worldPanel(page));
  await expectNoOverflow(page);
  await shot(page, testInfo, "canvas-world");
  await page.reload();
  await expect(card(page, "phase:charter")).toBeVisible({ timeout: 15_000 });
  // On a phone it would be in front of the canvas, so there it starts closed.
  if (isMobile(testInfo)) await expect(worldPanel(page)).toHaveCount(0);
  else {
    await expect(worldPanel(page)).toBeVisible();
    await worldButton(page).click();
    await expect(worldPanel(page)).toHaveCount(0);
  }
});

test("the jobs, the alerts, the world and the node never cover each other", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const { live, open } = await start(page);
  live.observe({ "issue:44": ASKS }, { state: "needs_you", done: 3, total: 8, blockers });
  const widths = isMobile(testInfo) ? [320, 390, 600, 767] : [768, 1024, 1280, 1400, 1920, 2560];
  const panels = ["#canvas-jobs[data-open]", "#canvas-alerts[data-open]", ".world-panel", ".inspector[data-open]", ".canvas-head"];
  // The sheet of a node is in front of the buttons at the bottom of a phone.
  const places = [...panels, ...(isMobile(testInfo) ? [] : [".canvas-sides"])];
  /** Which two are in front of each other, once all of them have arrived. */
  const covered = () =>
    page.evaluate((selectors) => {
      const shown = selectors.flatMap((selector) =>
        [...document.querySelectorAll<HTMLElement>(selector)]
          .filter((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
          .map((element) => ({ selector, at: element.getBoundingClientRect() }))
          .filter(({ at }) => at.width > 1 && at.height > 1),
      );
      const isOutside = shown.filter(({ at }) => at.left < -0.5 || at.right > innerWidth + 0.5);
      const pairs = shown.flatMap((a, index) =>
        shown
          .slice(index + 1)
          .filter((b) => a.at.left < b.at.right - 0.5 && b.at.left < a.at.right - 0.5 && a.at.top < b.at.bottom - 0.5 && b.at.top < a.at.bottom - 0.5)
          .map((b) => `${a.selector} and ${b.selector}`),
      );
      return [...isOutside.map(({ selector }) => `${selector} is outside`), ...pairs];
    }, places);
  for (const width of widths) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await open();
    for (const opener of [worldButton(page), jobsButton(page), alertsButton(page)]) {
      if ((await opener.getAttribute("aria-expanded")) === "false") await opener.click();
      await expect.poll(covered, { message: `${width}px` }).toEqual([]);
    }
    await choose(page, "issue:44");
    await expect.poll(covered, { message: `${width}px with a node` }).toEqual([]);
    await chatButton(page).click();
    await expect.poll(covered, { message: `${width}px with a chat` }).toEqual([]);
    await expectNoOverflow(page);
  }
});

test("a phone pulls the panel up and down with a finger", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo), "only a phone has a sheet");
  const { open } = await start(page);
  await open();
  await choose(page, "issue:45");
  await still(inspector(page));
  const session = await page.context().newCDPSession(page);
  const pull = async (by: number) => {
    const at = await box(inspector(page).locator("[data-sheet-handle]"));
    const [x, y] = [at.x + 60, at.y + 24];
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", dy: number) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: y + dy }] });
    await touch("touchStart", 0);
    for (let step = 1; step <= 6; step += 1) await touch("touchMove", (by * step) / 6);
    await touch("touchEnd", by);
  };
  const before = (await box(inspector(page))).height;
  await pull(-220);
  await expect(inspector(page)).toHaveAttribute("data-tall", "");
  await expect.poll(async () => (await box(inspector(page))).height).toBeGreaterThan(before + 40);
  // Less than a third of its height only makes it lower again, however fast it is.
  await pull(200);
  await expect(inspector(page)).not.toHaveAttribute("data-tall");
  await still(inspector(page));
  await pull(450);
  await expect(inspector(page)).toHaveCount(0);
});

test("a refresh animates no card again, and keeps the list where it is", async ({ page }) => {
  const { live, open } = await start(page);
  live.observe({ "issue:44": ASKS }, { state: "needs_you", blockers });
  await open();
  await status(page).click();
  const row = page.getByRole("button", { name: /Has a question/ });
  await row.focus();
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const began: string[] = [];
    Object.assign(window, { began });
    for (const kind of ["animationstart", "transitionrun"]) {
      document.addEventListener(kind, (event) => {
        const on = (event.target as Element).closest("[data-node], .epic-blockers, .epic-status");
        if (on) began.push(`${kind} ${on.getAttribute("data-node") ?? on.className}`);
      }, true);
    }
  });
  for (let turn = 0; turn < 3; turn += 1) {
    const answer = page.waitForResponse((response) => response.url().endsWith("/api/epics/example-app-42"));
    await live.waitsChanged();
    await (await answer).finished();
    await page.waitForTimeout(150);
  }
  expect(await page.evaluate(() => Reflect.get(window, "began"))).toEqual([]);
  await expect(row).toBeFocused();
});

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("the panel and its views are there at once", async ({ page }) => {
    const { open } = await start(page);
    await open();
    await choose(page, "issue:45");
    const moving = () =>
      inspector(page).evaluate((element) =>
        element
          .getAnimations({ subtree: true })
          .filter((each) => {
            const frames = (each.effect as KeyframeEffect).getKeyframes();
            // The kit ends the motion of its own parts at once, which takes them less than a frame.
            if (Number(each.effect?.getTiming().duration) < 1) return false;
            return frames.some((frame) => "transform" in frame || "translate" in frame || "scale" in frame);
          }).length,
      );
    expect(await moving()).toBe(0);
    await chatButton(page).click();
    await isView(page, "chat");
    expect(await moving()).toBe(0);
    await inspector(page).getByRole("button", { name: /^Back to/ }).click();
    await isView(page, "overview");
    expect(await moving()).toBe(0);
  });
});

test("the frame of the chat is there in a tenth of a second", async ({ page }, testInfo) => {
  const { open } = await start(page);
  await open();
  const times: number[] = [];
  // Each node makes a chat of its own, so every one of them is a first opening.
  for (const id of ["issue:43", "issue:44", "issue:45", "issue:46", "issue:example-docs-7"]) {
    await choose(page, id);
    await still(inspector(page));
    times.push(
      await page.evaluate(async () => {
        const frame = () => new Promise<number>(requestAnimationFrame);
        const panel = document.querySelector<HTMLElement>(".inspector")!;
        const from = performance.now();
        panel.querySelector<HTMLElement>(".node-chat")!.click();
        while (panel.dataset.view !== "chat" || !panel.querySelector('[data-panel="chat"] .chat-header')) await frame();
        await frame();
        return performance.now() - from;
      }),
    );
    await inspector(page).getByRole("button", { name: /^Back to/ }).click();
  }
  const sorted = times.toSorted((a, b) => a - b);
  console.log(`${testInfo.project.name}: the first openings of 5 chats took ${times.map((time) => time.toFixed(0)).join(", ")} ms`);
  // The median, as a busy machine takes single frames away.
  expect(sorted[2]).toBeLessThan(100);
});

test("60 nodes pan smoothly next to the open panel", async ({ page }, testInfo) => {
  const events: EpicEvent[] = syntheticEpic(60, 600);
  const state = fold(events)!;
  const ids = Object.keys(state.nodes).filter((id) => id.startsWith("issue:"));
  const observed = fixtureTruth(state);
  for (const id of ids) Object.assign(observed.truth.nodes[id]!, { status: "running", reason: "thread", thread: thread("running") });
  const inTheWay = ids.slice(0, 3).map((node): Blocker => ({ id: node, node, kind: "question", since: ago(12), summary: QUESTION }));
  const health = { ...observed.health, state: "needs_you", blockers: inTheWay };
  await page.route("**/api/epics/example-large-1**", (route) =>
    route.fulfill({ json: { state, truth: observed.truth, health, hazards: [], handoffs: [], has_summary: false } }),
  );
  await page.route("**/api/epics/example-large-1/events?**", (route) =>
    route.fulfill({ json: { events, last_seq: events.length, has_more: false } }),
  );
  await page.goto("/epics/example-large-1/canvas");
  await expect(page.locator("[data-node]")).toHaveCount(60);
  await expect(status(page)).toContainText("Needs you");
  await choose(page, ids[0]!);
  await expect(inspector(page).getByTestId("node-now")).toBeVisible();
  await still(inspector(page));
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable", { timeDomain: "threadTicks" });
  const worked = async () =>
    (await session.send("Performance.getMetrics")).metrics.find(({ name }) => name === "TaskDuration")!.value * 1_000;
  const before = await worked();
  const TURNS = 120;
  const frames = await page.evaluate(async (turns) => {
    const stage = document.querySelector<HTMLElement>(".canvas-stage")!;
    const frame = () => new Promise<number>(requestAnimationFrame);
    const at = (kind: string, x: number, y: number) =>
      stage.dispatchEvent(
        new PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y }),
      );
    // No real pointer has this number, so it cannot be captured.
    stage.setPointerCapture = () => {};
    at("pointerdown", 200, 300);
    const times: number[] = [];
    let last = await frame();
    for (let turn = 1; turn <= turns; turn += 1) {
      at("pointermove", 200 + Math.sin(turn / 12) * 120, 300 + Math.cos(turn / 12) * 90);
      const now = await frame();
      times.push(now - last);
      last = now;
    }
    at("pointerup", 200, 300);
    return times.sort((a, b) => a - b);
  }, TURNS);
  const perFrame = ((await worked()) - before) / TURNS;
  const share = (part: number) => frames[Math.floor(frames.length * part)]!.toFixed(1);
  console.log(
    `${testInfo.project.name}: a pan with 60 nodes takes ${perFrame.toFixed(1)} ms of work per frame, ` +
      `half of the frames took ${share(0.5)} ms, 95 % at most ${share(0.95)} ms`,
  );
  // The work of the page itself, as the time on the clock also counts the turns of other processes.
  expect(perFrame).toBeGreaterThan(0);
  expect(perFrame).toBeLessThan(16);
});
