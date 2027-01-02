import type { Page } from "@playwright/test";
import type { EpicDetail, EpicListResponse } from "../src/shared/contracts.ts";
import type { NodeSessionsResponse } from "../src/shared/sessions.ts";
import type { NodeThread, ThreadQuestion } from "../src/shared/truth.ts";
import { epicNav, expectNoOverflow, isMobile, openEpics, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "example-app-42";
const TITLE = "Offline mode for the example app";
/** The chat of the epic, which leads to the one of its orchestrator. */
const CHAT = `/epics/${EPIC}/chat`;
const ORCHESTRATOR = `${CHAT}/orchestrator`;
const NODE_CHAT = `/epics/${EPIC}/chat/issue:43`;

const tab = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });
/** From any page to the chat of the epic. */
async function openPage(page: Page): Promise<void> {
  await tab(page, "Kaiba").click();
  await tab(page, "Chat").click();
}
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

const message = (page: Page) => page.getByRole("textbox", { name: "Message to Claude Code" });
const toOrchestrator = (page: Page) => page.getByRole("textbox", { name: "Message to T3 Code" });
const log = (page: Page) => page.getByRole("region", { name: "Session log" });
/** The agents of the golden epic, below its row in the list of epics. */
const agents = (page: Page) => epicNav(page).getByRole("list", { name: `Agents of ${TITLE}` });
const agentRows = (page: Page) => agents(page).locator("[data-agent]");

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const thread = (state: NodeThread["state"], minutes: number, question: ThreadQuestion | null = null): NodeThread => ({
  host: "t3code",
  url: "t3-thread://v2/example/43",
  title: null,
  role: null,
  state,
  since: ago(minutes),
  updated_at: ago(0),
  question,
  reset_at: null,
  linked_by: "event",
});
/** What the agents of some nodes do. All others are finished. */
const observe = (page: Page, threads: Record<string, NodeThread>) =>
  patchJson<EpicDetail>(page, `/api/epics/${EPIC}`, (detail) => {
    for (const [id, observed] of Object.entries(threads)) {
      detail.truth.nodes[id] = { status: "running", reason: "thread", thread: observed, pr: null };
    }
    return detail;
  });

/** Every test has a chat of its own in the fixture server. */
test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": `${testId}-${repeatEachIndex}-${retry}` });
});

test("the chat page opens from its tab and its address, and survives a reload", async ({ page }, testInfo) => {
  await page.goto("/epics");
  await openPage(page);
  await expect(page).toHaveURL(ORCHESTRATOR);
  await expect(page).toHaveTitle(`Chat · orchestrator · ${EPIC} · Kaiba`);
  await expect(tab(page, "Chat")).toHaveAttribute("aria-current", "page");
  for (const isReload of [false, true]) {
    if (isReload) await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible();
    await expect(toOrchestrator(page)).toBeInViewport({ ratio: 1 });
  }
  await expectNoOverflow(page);
  await shot(page, testInfo, "chat-page");
});

test("no page has a button of the assistant or one that listens", async ({ page }) => {
  for (const path of ["/epics", "/world", "/settings", `/epics/${EPIC}/canvas`, `/epics/${EPIC}/summary`]) {
    await page.goto(path);
    await expect(page.getByRole("banner").getByText("Live", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /assistant|voice activity/i })).toHaveCount(0);
    await expect(page.locator("[data-floating-vad-button]")).toHaveCount(0);
  }
});

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("the assistant", () => {
  test("can lead to another page", async ({ page }) => {
    await page.goto("/chat");
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("open: summary");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page).toHaveURL(`/epics/${EPIC}/summary`);
  });
});

test("the chat with the agent of a node opens from its address and after a reload", async ({ page }, testInfo) => {
  await page.goto(NODE_CHAT);
  const message = page.getByRole("textbox", { name: "Message to Claude Code" });
  for (const isReload of [false, true]) {
    if (isReload) await page.reload();
    await expect(page).toHaveTitle(`Chat · issue:43 · ${EPIC} · Kaiba`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add a transactional note store");
    await expect(tab(page, "Chat")).toHaveAttribute("aria-current", "page");
    await expect(message).toBeVisible();
    await expect(page.locator(".chat-header [data-agent-role]")).toHaveText("implementer");
  }
  await expect(message).toBeInViewport({ ratio: 1 });
  await expectNoOverflow(page);
  await shot(page, testInfo, "node-chat");
  await page.getByRole("button", { name: "More about this chat" }).click();
  await page.getByRole("menuitem", { name: "Show on the canvas" }).click();
  await expect(page).toHaveURL(`/epics/${EPIC}/canvas?node=issue:43`);
  await page.goBack();
  await openEpics(page);
  await agentRows(page).first().click();
  await expect(page).toHaveURL(ORCHESTRATOR);
  await expect(toOrchestrator(page)).toBeVisible();
});

test("the agents of the epic show who needs somebody first", async ({ page }, testInfo) => {
  await observe(page, { "issue:43": thread("running", 12), "issue:44": thread("limited", 90) });
  await page.goto(CHAT);
  await openEpics(page);
  const rows = agentRows(page);
  await expect(rows).toHaveText([
    /^OrchestratorDone$/,
    /implementer#44Quota used up1h 30m$/,
    /^Add a transactional note storeimplementer#43Working12m$/,
  ]);
  await expect(rows.nth(1)).toHaveAttribute("data-phase", "limited");
  await expect(rows.nth(2).getByRole("img", { name: "T3 Code" })).toBeVisible();
  await shot(page, testInfo, "chat-agents");

  await agents(page).getByRole("button", { name: /^Done \d+$/ }).click();
  await expect(rows.nth(3)).toContainText("Done");
  await rows.nth(2).click();
  await expect(page).toHaveURL(NODE_CHAT);
  await expect(message(page)).toBeVisible();
  // The sheet of a phone is in front of the chat, so it goes.
  await expect(epicNav(page)).toBeVisible({ visible: !isMobile(testInfo) });
  await expect(log(page)).toBeVisible();
});

test("a keyboard is enough to pick an agent and to write to it", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has no keyboard of its own");
  await observe(page, { "issue:43": thread("running", 12) });
  await page.goto(CHAT);
  await expect(toOrchestrator(page)).toBeFocused();
  await expect(agentRows(page).nth(1)).toBeVisible();
  // Out of the field, and into the list of epics, at the row of the page.
  await page.keyboard.press("Escape");
  await expect(agentRows(page).first()).toBeFocused();
  await page.keyboard.press("j");
  await expect(agentRows(page).nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(NODE_CHAT);
  await expect(message(page)).toBeFocused();
  const text = `By keyboard, ${testInfo.project.name}`;
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(log(page).getByText(text)).toBeVisible();
  await expect(message(page)).toHaveValue("");
});

test("the log of an agent has most of the page", async ({ page }, testInfo) => {
  await page.goto(NODE_CHAT);
  await expect(message(page)).toBeVisible();
  const share = await page.evaluate(() => {
    const height = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().height ?? 0;
    return height(".agent-log-scroller") / height(".chat-page");
  });
  expect(share).toBeGreaterThanOrEqual(0.6);
  // Nothing may move the page itself, as its header would be gone.
  expect(await page.getByRole("main").evaluate((main) => main.scrollHeight - main.clientHeight)).toBe(0);
  if (isMobile(testInfo)) return;
  await expect(page.getByRole("heading", { level: 1 })).toBeInViewport({ ratio: 1 });
});

test("the options of a question fill the field, and the user sends it", async ({ page }, testInfo) => {
  const question: ThreadQuestion = {
    id: "q",
    asked_at: ago(3),
    questions: [
      {
        header: "Storage",
        question: "Which store should keep the notes?",
        multi: false,
        options: [
          { label: "IndexedDB", description: "Works everywhere" },
          { label: "SQLite", description: "Faster" },
        ],
      },
    ],
  };
  await observe(page, { "issue:43": thread("asking", 3, question) });
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/messages")) posts++;
  });
  await page.goto(NODE_CHAT);
  await expect(page.getByTestId("session-state")).toHaveText("Has a question");
  await expect(page.getByText("Which store should keep the notes?")).toBeVisible();
  await page.getByRole("button", { name: "SQLite" }).click();
  await expect(message(page)).toHaveValue("SQLite");
  await page.getByRole("button", { name: "IndexedDB" }).click();
  await expect(message(page)).toHaveValue("IndexedDB");
  await expect(page.getByRole("button", { name: "IndexedDB" })).toHaveAttribute("aria-pressed", "true");
  expect(posts).toBe(0);
  await shot(page, testInfo, "chat-question");
  const text = `IndexedDB for ${testInfo.project.name}`;
  await message(page).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(log(page).getByText(text)).toBeVisible();
  expect(posts).toBe(1);
});

test("who may not write learns it before they type", async ({ page }, testInfo) => {
  let canWrite = false;
  await page.route("**/api/access", (route) =>
    route.fulfill({
      json: { can_write: canWrite, via: "tailnet", reason: canWrite ? null : "This login is not in KAIBA_OPERATORS." },
    }),
  );
  await page.goto(NODE_CHAT);
  await expect(page.getByTestId("no-access")).toContainText("This login is not in KAIBA_OPERATORS.");
  await expect(log(page)).toContainText("I start with a failing test");
  await expect(message(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start voice input" })).toHaveCount(0);
  await shot(page, testInfo, "chat-no-access");
  canWrite = true;
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(message(page)).toBeEnabled();
});

test.describe("the orchestrator", () => {
  const patchEpic = (page: Page, change: (detail: EpicDetail) => void) =>
    patchJson<EpicDetail>(page, `/api/epics/${EPIC}`, (detail) => {
      change(detail);
      return detail;
    });

  test("is the first of its epic, and can be read and written to", async ({ page }, testInfo) => {
    await observe(page, { "issue:43": thread("asking", 12) });
    await page.goto(NODE_CHAT);
    await openEpics(page);
    const first = agentRows(page).first();
    await expect(first).toContainText("Orchestrator");
    await first.click();
    await expect(page).toHaveURL(ORCHESTRATOR);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITLE);
    await expect(page.locator(".chat-header [data-agent-role]")).toHaveText("orchestrator");
    await expect(log(page)).toContainText("All four issues are merged, and the summary is published.");
    await expectNoOverflow(page);
    await shot(page, testInfo, "chat-orchestrator");

    const text = `Start the next wave, ${testInfo.project.name}`;
    await toOrchestrator(page).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(log(page).getByText(text)).toBeVisible();

    await page.getByRole("button", { name: "More about this chat" }).click();
    await expect(page.getByRole("menuitemradio")).toContainText("Runs this epic");
    // The details are those of a node.
    await expect(page.getByRole("menuitem", { name: "Details" })).toHaveCount(0);
    // A browser cannot open a thread of T3 Code.
    await expect(page.getByRole("menuitem", { name: "Open thread" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Show on the canvas" }).click();
    await expect(page).toHaveURL(`/epics/${EPIC}/canvas`);
  });

  test("with a question needs somebody", async ({ page }) => {
    await patchEpic(page, ({ truth }) => {
      truth.epic = { status: "active", closed_at: null };
      truth.coordinator = { ...thread("asking", 5), role: "orchestrator", title: "orchestrator: wave 2" };
    });
    await page.goto(CHAT);
    await openEpics(page);
    const first = agentRows(page).first();
    await expect(first).toHaveText(/^OrchestratorHas a question5m$/);
    await expect(first).toHaveAttribute("data-phase", "asking");
    await expect(first).toHaveAttribute("title", "wave 2");
    await expect(first.getByRole("img", { name: "T3 Code" })).toBeVisible();
  });

  test("that nobody has found says so", async ({ page }) => {
    await patchEpic(page, ({ state }) => {
      delete state.epic.orchestrator_url;
    });
    await patchJson<EpicListResponse>(page, "/api/epics", ({ epics }) => ({
      epics: epics.map((epic) => ({ ...epic, orchestrator_url: null })),
    }));
    await page.route(`**/api/epics/${EPIC}/nodes/orchestrator/sessions`, (route) => route.fulfill({ json: { sessions: [] } }));
    await page.goto(ORCHESTRATOR);
    await expect(page.getByRole("heading", { name: "No orchestrator found" })).toBeVisible();
    await openEpics(page);
    await expect(agentRows(page).first()).toContainText("Not found");
    await expect(agentRows(page).first()).toHaveAttribute("aria-current", "page");
  });

  test("who takes over gets no answer that was meant for the one before", async ({ page }) => {
    const question: ThreadQuestion = {
      id: "q",
      asked_at: ago(1),
      questions: [{ header: "Wave", question: "Start wave 3?", multi: false, options: [{ label: "Yes", description: "Now" }] }],
    };
    let isOver = false;
    await patchEpic(page, ({ truth }) => {
      truth.epic = { status: "active", closed_at: null };
      truth.coordinator = thread("asking", 1, question);
    });
    await page.route(`**/api/epics/${EPIC}/nodes/orchestrator/sessions`, async (route) => {
      const response = await route.fetch();
      const { sessions } = (await response.json()) as NodeSessionsResponse;
      await route.fulfill({ json: { sessions: isOver ? sessions.map((each) => ({ ...each, id: "f".repeat(32) })) : sessions } });
    });
    await page.goto(ORCHESTRATOR);
    await expect(page.getByText("Start wave 3?")).toBeVisible();
    isOver = true;
    await page.getByRole("button", { name: /^Refresh/ }).click();
    await expect(page.getByTestId("chat-notice")).toContainText("no longer listed");
    await expect(page.getByText("Start wave 3?")).toHaveCount(0);
  });

  test("without a session Kaiba can read says where to talk to it", async ({ page }, testInfo) => {
    await page.route(`**/api/epics/${EPIC}/nodes/orchestrator/sessions`, (route) => route.fulfill({ json: { sessions: [] } }));
    await page.goto(ORCHESTRATOR);
    await expect(page.getByRole("heading", { name: "Kaiba cannot read this chat" })).toBeVisible();
    await expect(page.getByText("Open T3 Code on your computer to talk to it.")).toBeVisible();
    // A browser cannot open a thread of T3 Code.
    await expect(page.locator('a[href^="t3-thread:"]')).toHaveCount(0);
    await shot(page, testInfo, "chat-no-session");
  });
});

test.describe("the state of this computer", () => {
  const button = (page: Page) => page.getByRole("button", { name: "World state" });
  const panel = (page: Page) => page.getByRole("region", { name: "World" });
  const row = (page: Page) => panel(page).getByRole("link", { name: /^CPU/ });

  test("comes with the pointer on a card, and goes with it", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "a finger does not hover");
    await page.goto(NODE_CHAT);
    await expect(message(page)).toBeFocused();
    const before = await page.locator(".chat-main").boundingBox();
    await button(page).hover();
    await expect(row(page)).toBeVisible();
    // It is above the chat, which neither moves nor loses the focus.
    expect(await page.locator(".chat-main").boundingBox()).toEqual(before);
    await expect(message(page)).toBeFocused();
    await shot(page, testInfo, "chat-world");
    await row(page).hover();
    await page.waitForTimeout(500);
    await expect(row(page)).toBeVisible();
    await message(page).hover();
    await expect(panel(page)).toHaveCount(0);
    await expect(message(page)).toBeFocused();

    await button(page).hover();
    await expect(row(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(message(page)).toBeFocused();
  });

  test("stays after a click, until Escape or a click elsewhere", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "a finger has a test of its own");
    await page.goto(ORCHESTRATOR);
    await expect(toOrchestrator(page)).toBeVisible();
    await button(page).hover();
    await expect(row(page)).toBeVisible();
    await button(page).click();
    await toOrchestrator(page).hover();
    await page.waitForTimeout(500);
    await expect(row(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(toOrchestrator(page)).toBeFocused();

    // The keyboard goes into the card, and back to its button.
    await button(page).press("Enter");
    await expect(panel(page).getByRole("button", { name: "Choose rows" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(button(page)).toBeFocused();

    // Its list of rows closes before it does.
    await page.keyboard.press("Enter");
    await expect(row(page)).toBeVisible();
    await panel(page).getByRole("button", { name: "Choose rows" }).click();
    await page.getByRole("menuitemcheckbox", { name: "CPU" }).click();
    await expect(row(page)).toHaveCount(0);
    await page.getByRole("menuitemcheckbox", { name: "CPU" }).click();
    await toOrchestrator(page).hover({ force: true });
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(row(page)).toBeVisible();
    await toOrchestrator(page).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(toOrchestrator(page)).toBeFocused();

    await button(page).click();
    await expect(row(page)).toBeVisible();
    await button(page).click();
    await expect(panel(page)).toHaveCount(0);
  });

  test("opens with a tap, and leads to the World page", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), "a mouse has tests of its own");
    await page.goto(NODE_CHAT);
    await button(page).tap();
    await expect(row(page)).toBeVisible();
    await expectNoOverflow(page);
    await shot(page, testInfo, "chat-world");
    await button(page).tap();
    await expect(panel(page)).toHaveCount(0);
    await button(page).tap();
    await expect(row(page)).toBeVisible();
    await page.touchscreen.tap(60, 500);
    await expect(panel(page)).toHaveCount(0);
    await button(page).tap();
    await row(page).tap();
    await expect(page).toHaveURL("/world?tab=host#world-cpu");
    await page.goBack();
    await expect(log(page)).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });
});

test("an unknown node and a malformed address say so", async ({ page }) => {
  await page.goto(`/epics/${EPIC}/chat/release:v9.9.9`);
  await expect(page.getByRole("heading", { name: "Node not found" })).toBeVisible();
  await expect(page.getByText(`The epic ${EPIC} has no node release:v9.9.9.`)).toBeVisible();
  await page.goto(`/chat/${EPIC}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test.describe("an unknown epic", () => {
  test.use({ allowedProblems: [/status of 404/] });

  test("says so, and leads to the chat", async ({ page }) => {
    await page.goto("/chat/example-gone-1/issue:43");
    await expect(page.getByRole("heading", { name: "Epic not found" })).toBeVisible();
    await expect(page.getByText("Kaiba does not know an epic example-gone-1.")).toBeVisible();
    await page.getByRole("button", { name: "Go to the chat" }).click();
    await expect(page).toHaveURL(ORCHESTRATOR);
    await expect(toOrchestrator(page)).toBeVisible();
  });
});
