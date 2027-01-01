import type { Page } from "@playwright/test";
import type { EpicDetail } from "../src/shared/contracts.ts";
import type { NodeThread, ThreadQuestion } from "../src/shared/truth.ts";
import { expectNoOverflow, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "example-app-42";
/** The assistant next to the epic. */
const CHAT = `/epics/${EPIC}/chat`;
const NODE_CHAT = `/epics/${EPIC}/chat/issue:43`;

const tab = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });
/** From any page to the chat of the epic. */
async function openPage(page: Page): Promise<void> {
  await tab(page, "Kaiba").click();
  await tab(page, "Chat").click();
}
const launcher = (page: Page) => page.getByRole("button", { name: "Open assistant" });
const sidebar = (page: Page) => page.getByRole("button", { name: "Close assistant" });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

const message = (page: Page) => page.getByRole("textbox", { name: "Message to Claude Code" });
const log = (page: Page) => page.getByRole("region", { name: "Session log" });
const chats = (page: Page) => page.getByRole("region", { name: "Chats" });
/** On a phone the list is a sheet. */
async function openList(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "All chats" });
  await expect(page.locator(".chat-page")).toBeVisible();
  if (await button.isVisible()) await button.click();
  await expect(chats(page)).toBeVisible();
}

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

async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

test("the chat page opens from its tab and its address, and survives a reload", async ({ page }, testInfo) => {
  await page.goto("/epics");
  await openPage(page);
  await expect(page).toHaveURL(CHAT);
  await expect(page).toHaveTitle(`Chat · ${EPIC} · Kaiba`);
  await expect(tab(page, "Chat")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
  await expect(composer(page)).toBeEnabled();
  await expect(composer(page)).toBeInViewport({ ratio: 1 });
  await expect(launcher(page)).toHaveCount(0);
  await expectNoOverflow(page);
  await say(page, "hello");
  await expect(page.getByText(`You said "hello" on ${CHAT}.`)).toBeVisible();
  await shot(page, testInfo, "chat-page");
  await page.reload();
  await expect(page.getByText(`You said "hello" on ${CHAT}.`)).toBeVisible();
  await expect(composer(page)).toBeEnabled();
});

test("the page and the sidebar show the same conversation", async ({ page }, testInfo) => {
  await page.goto("/world");
  await launcher(page).click();
  await expect(composer(page)).toBeEnabled();
  await say(page, "from the sidebar");
  await expect(page.getByText('You said "from the sidebar" on /world.')).toBeVisible();
  await composer(page).fill("a draft");
  if (isMobile(testInfo)) await sidebar(page).click();
  await openPage(page);
  await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
  await expect(sidebar(page)).toHaveCount(0);
  await expect(launcher(page)).toHaveCount(0);
  await expect(page.getByText('You said "from the sidebar" on /world.')).toBeVisible();
  await expect(composer(page)).toHaveValue("a draft");
  await say(page, "from the page");
  await expect(page.getByText(`You said "from the page" on ${CHAT}.`)).toBeVisible();
  await tab(page, "World").click();
  if (isMobile(testInfo)) await launcher(page).click();
  // Next to a page it was open before, so it comes back by itself.
  await expect(sidebar(page)).toBeVisible();
  await expect(page.getByText(`You said "from the page" on ${CHAT}.`)).toBeVisible();
});

test("the chat page can lead to another page", async ({ page }) => {
  await page.goto("/chat");
  await expect(composer(page)).toBeEnabled();
  await say(page, "open: summary");
  await expect(page).toHaveURL(`/epics/${EPIC}/summary`);
  await expect(launcher(page)).toBeVisible();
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
    await expect(launcher(page)).toHaveCount(0);
  }
  await expect(message).toBeInViewport({ ratio: 1 });
  await expectNoOverflow(page);
  await shot(page, testInfo, "node-chat");
  await page.getByRole("button", { name: "More about this chat" }).click();
  await page.getByRole("menuitem", { name: "Show on the canvas" }).click();
  await expect(page).toHaveURL(`/epics/${EPIC}/canvas?node=issue:43`);
  await page.goBack();
  await openList(page);
  await chats(page).getByRole("link", { name: "Assistant", exact: true }).click();
  await expect(page).toHaveURL(CHAT);
  await expect(composer(page)).toBeVisible();
});

test("the list shows who needs somebody first, and finds the others", async ({ page }, testInfo) => {
  await observe(page, { "issue:43": thread("running", 12), "issue:44": thread("limited", 90) });
  await page.goto("/chat");
  await openList(page);
  const agents = chats(page).getByRole("region", { name: "Offline mode for the example app" });
  const rows = agents.getByRole("link");
  await expect(rows).toHaveText([/#44Quota used up1h 30m$/, /^Add a transactional note store#43Working12m$/]);
  await expect(agents.getByRole("heading")).toContainText("1 need attention");
  await shot(page, testInfo, "chat-list");

  await agents.getByRole("button", { name: /\d+ finished/ }).click();
  await expect(rows.nth(2)).toContainText("Done");
  const search = page.getByRole("searchbox", { name: "Search the agents" });
  await search.fill("43 note");
  await expect(rows).toHaveCount(1);
  await search.fill("nobody has this name");
  await expect(rows).toHaveCount(0);
  await search.fill("");
  await rows.nth(1).click();
  await expect(page).toHaveURL(NODE_CHAT);
  await expect(message(page)).toBeVisible();
  // The sheet of a phone is in front of the chat, so it goes.
  await expect(chats(page)).toBeVisible({ visible: !isMobile(testInfo) });
  await expect(log(page)).toBeVisible();
});

test("a keyboard is enough to pick an agent and to write to it", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has no keyboard of its own");
  await observe(page, { "issue:43": thread("running", 12) });
  await page.goto("/chat");
  await expect(composer(page)).toBeFocused();
  await expect(chats(page).getByRole("link", { name: /note store/ })).toBeVisible();
  for (let steps = 0; steps < 40; steps++) {
    await page.keyboard.press("Shift+Tab");
    if (await page.getByRole("searchbox").evaluate((field) => field === document.activeElement)) break;
  }
  await page.keyboard.type("note store");
  await expect(chats(page).getByRole("link")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(chats(page).getByRole("link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(message(page)).toBeFocused();
  const text = `By keyboard, ${testInfo.project.name}`;
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(log(page).getByText(text)).toBeVisible();
  await expect(message(page)).toHaveValue("");
});

test("older conversations with the assistant can be opened again", async ({ page }) => {
  await page.goto("/chat");
  await expect(composer(page)).toBeEnabled();
  await say(page, "the first chat");
  await expect(page.getByText(`You said "the first chat" on ${CHAT}.`)).toBeVisible();
  await page.getByRole("button", { name: /^(Start a new|New) chat$/ }).click();
  await say(page, "the second chat");
  await expect(page.getByText(`You said "the second chat" on ${CHAT}.`)).toBeVisible();
  await openList(page);
  const saved = chats(page).getByRole("list", { name: "Saved chats" }).getByRole("button");
  await expect(saved).toHaveCount(2);
  await expect(saved.first()).toHaveAttribute("aria-current", "true");
  await saved.last().click();
  await expect(page.getByText(`You said "the first chat" on ${CHAT}.`)).toBeVisible();
  await expect(page.getByText('You said "the second chat"')).toHaveCount(0);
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

test("the world panel has a place, and a desktop remembers it", async ({ page }, testInfo) => {
  await page.goto("/chat");
  const show = page.getByRole("button", { name: "Show the world panel" });
  const panel = page.getByRole("region", { name: "World" });
  const row = panel.getByRole("link", { name: /^CPU/ });
  await show.click();
  await expect(row).toBeVisible();
  await shot(page, testInfo, "chat-world");
  if (isMobile(testInfo)) {
    const sheet = page.getByRole("dialog", { name: "World" });
    // The list of rows is above the sheet, and only the list closes with it.
    await sheet.getByRole("button", { name: "Choose rows" }).click();
    await page.getByRole("menuitemcheckbox", { name: "CPU" }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole("menuitemcheckbox", { name: "CPU" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(row).toBeVisible();
    await sheet.getByRole("button", { name: "Close the world panel" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(show).toBeFocused();
    await show.click();
    await expect(row).toBeVisible();
    await page.touchscreen.tap(10, 400);
    await expect(sheet).toHaveCount(0);
    await show.click();
    await row.click();
    await expect(page).toHaveURL(/\/world#/);
    await page.goBack();
    await expect(composer(page)).toBeEnabled();
    await expect(sheet).toHaveCount(0);
    return;
  }
  await page.reload();
  await expect(row).toBeVisible();
  await expectNoOverflow(page);
  await page.goto(NODE_CHAT);
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "Hide the world panel" }).click();
  await expect(panel).toHaveCount(0);
  await show.click();
  await panel.getByRole("button", { name: "Close the world panel" }).click();
  await expect(panel).toHaveCount(0);
  await expect(show).toBeFocused();
  await page.reload();
  await expect(message(page)).toBeVisible();
  await expect(panel).toHaveCount(0);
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
    await expect(page).toHaveURL(CHAT);
    await expect(composer(page)).toBeEnabled();
  });
});
