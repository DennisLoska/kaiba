import type { Page } from "@playwright/test";
import { expectNoOverflow, isMobile, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "example-app-42";
const NODE_CHAT = `/chat/${EPIC}/issue:43`;

const tab = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });
const launcher = (page: Page) => page.getByRole("button", { name: "Open assistant" });
const sidebar = (page: Page) => page.getByRole("button", { name: "Close assistant" });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

/** Every test has a chat of its own in the fixture server. */
test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": `${testId}-${repeatEachIndex}-${retry}` });
});

async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

test("the chat page opens from its tab and its address, and survives a reload", async ({ page }, testInfo) => {
  await page.goto("/");
  await tab(page, "Chat").click();
  await expect(page).toHaveURL("/chat");
  await expect(page).toHaveTitle("Chat · Kaiba");
  await expect(tab(page, "Chat")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1, name: "Chat" })).toBeVisible();
  await expect(composer(page)).toBeEnabled();
  await expect(composer(page)).toBeInViewport({ ratio: 1 });
  await expect(launcher(page)).toHaveCount(0);
  await expectNoOverflow(page);
  await say(page, "hello");
  await expect(page.getByText('You said "hello" on /chat.')).toBeVisible();
  await shot(page, testInfo, "chat-page");
  await page.reload();
  await expect(page.getByText('You said "hello" on /chat.')).toBeVisible();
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
  await tab(page, "Chat").click();
  await expect(page.getByRole("heading", { level: 1, name: "Chat" })).toBeVisible();
  await expect(sidebar(page)).toHaveCount(0);
  await expect(launcher(page)).toHaveCount(0);
  await expect(page.getByText('You said "from the sidebar" on /world.')).toBeVisible();
  await expect(composer(page)).toHaveValue("a draft");
  await say(page, "from the page");
  await expect(page.getByText('You said "from the page" on /chat.')).toBeVisible();
  await tab(page, "World").click();
  if (isMobile(testInfo)) await launcher(page).click();
  // Next to a page it was open before, so it comes back by itself.
  await expect(sidebar(page)).toBeVisible();
  await expect(page.getByText('You said "from the page" on /chat.')).toBeVisible();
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
    await expect(page.getByRole("banner").getByRole("button", { name: /^Epic: Offline mode/ })).toBeVisible();
  }
  await expect(message).toBeInViewport({ ratio: 1 });
  await expectNoOverflow(page);
  await shot(page, testInfo, "node-chat");
  await page.getByRole("link", { name: "Show on the canvas" }).click();
  await expect(page).toHaveURL(`/epics/${EPIC}/canvas?node=issue:43`);
  await page.goBack();
  await page.getByRole("link", { name: "Back to the chat" }).click();
  await expect(page).toHaveURL("/chat");
});

test("an unknown node and a malformed address say so", async ({ page }) => {
  await page.goto(`/chat/${EPIC}/release:v9.9.9`);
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
    await expect(page).toHaveURL("/chat");
    await expect(composer(page)).toBeEnabled();
  });
});
