import type { Locator, Page } from "@playwright/test";
import {
  allowSpeech,
  fakeMicrophone,
  fakeSpeech,
  listenButton,
  speakToAssistant,
  speech,
  speechStarts,
  understand,
} from "./microphone.ts";
import { hideEpics, isMobile, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

test.beforeEach(({ page }) => hideEpics(page));

const EPIC = "/epics/example-app-42";
const CANVAS = `${EPIC}/canvas`;

const CHAT = `${EPIC}/chat`;

const tab = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });
/** The assistant next to a page that is no chat. */
const beside = (page: Page) => page.locator(".chat-sidebar");
const close = (page: Page) => page.getByRole("button", { name: "Close assistant" }).click();
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const card = (page: Page) => page.locator("[data-action]");
const confirm = (page: Page) => page.getByRole("button", { name: "Start the run" });

/** Every test has a chat of its own in the fixture server. */
let chatName = "";
test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  chatName = `${testId}-${repeatEachIndex}-${retry}`;
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": chatName });
});

/** From any page to the chat view. */
async function openChat(page: Page): Promise<void> {
  if (!new URL(page.url()).pathname.includes("/chat")) {
    await tab(page, "Kaiba").click();
    await tab(page, "Chat").click();
  }
  await expect(composer(page)).toBeEnabled();
}

async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

const fromFixture = (page: Page, path: string): Promise<unknown> =>
  page.evaluate(async (path) => (await fetch(`/api/fixture/${path}`)).json(), path);

test.describe("the conversation", () => {
  test("goes on over pages and a reload, and knows the page", async ({ page }) => {
    await page.goto(CANVAS);
    await openChat(page);
    await say(page, "first question");
    await expect(page.getByText(`You said "first question" on ${CHAT}.`)).toBeVisible();

    await tab(page, "World").click();
    await expect(page.getByRole("heading", { level: 1, name: "World" })).toBeVisible();
    await openChat(page);
    await expect(page.getByText('You said "first question"')).toBeVisible();
    await say(page, "second question");
    await expect(page.getByText('You said "second question"')).toBeVisible();

    await page.reload();
    await openChat(page);
    await expect(page.getByText('You said "first question"')).toBeVisible();
    await expect(page.getByText('You said "second question"')).toBeVisible();

    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page.getByText('You said "first question"')).toHaveCount(0);
  });

  test("opens a page once, and not again when it is restored", async ({ page }) => {
    await page.goto(CHAT);
    await openChat(page);
    await say(page, "open: summary");
    await expect(page).toHaveURL(`${EPIC}/summary`);
    // The same conversation leaves the page alone when it comes back.
    await openChat(page);
    await expect(page.getByText("Done.")).toBeVisible();
    await page.reload();
    const link = page.getByRole("link").filter({ hasText: `${EPIC}/summary` });
    await expect(link).toBeVisible();
    await expect(page).toHaveURL(CHAT);
    await link.click();
    await expect(page).toHaveURL(`${EPIC}/summary`);
  });

  test("is loaded once, also when the chat opens again meanwhile", async ({ page }) => {
    let loads = 0;
    const held = Promise.withResolvers<void>();
    await page.route("**/api/ai/settings", async (route) => {
      await held.promise;
      await route.continue();
    });
    await page.route("**/api/chat/sessions", (route) => {
      loads++;
      return route.continue();
    });
    await page.goto(CHAT);
    await expect(composer(page)).toBeVisible();
    await tab(page, "World").click();
    await expect(composer(page)).toHaveCount(0);
    await tab(page, "Kaiba").click();
    await tab(page, "Chat").click();
    await expect(composer(page)).toBeVisible();
    held.resolve();
    await expect(composer(page)).toBeEnabled();
    // Once for the conversation, and once for the list next to it.
    await expect.poll(() => loads).toBe(2);
    await say(page, "still here");
    await expect(page.getByText('You said "still here"')).toBeVisible();
  });

  test("stops an answer", async ({ page }) => {
    await page.goto("/epics");
    await openChat(page);
    await say(page, "wait: for ever");
    await page.getByRole("button", { name: "Stop generating" }).click();
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
    await say(page, "and now");
    await expect(page.getByText('You said "and now"')).toBeVisible();
  });

  test("loads no image from elsewhere and runs no markup", async ({ page }) => {
    const foreign: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).hostname !== "127.0.0.1") foreign.push(request.url());
    });
    await page.goto("/epics");
    await openChat(page);
    await say(page, 'say: look ![chart](https://example.com/a.png?secret=1) <img src="https://example.com/b.png"> end');
    const answer = page.getByRole("link", { name: "chart" });
    await expect(answer).toBeVisible();
    await expect(page.locator('img[src*="example.com"]')).toHaveCount(0);
    expect(foreign).toEqual([]);
  });
});

test.describe("a proposed run", () => {
  test("shows the whole goal as text and starts once", async ({ page }, testInfo) => {
    const goal = `Add a CSV export. <img src=x onerror="alert(1)"> **bold** ${"Long ".repeat(200)}the end`;
    await page.goto(CANVAS);
    await openChat(page);
    await say(page, `oneshot: ${goal}`);
    await expect(page.getByTestId("goal")).toHaveText(goal);
    await expect(page.getByTestId("goal").locator("*")).toHaveCount(0);
    await expect(card(page)).toContainText("example/app");
    expect(await fromFixture(page, "runs")).toEqual([]);

    // A script cannot confirm, not even one in this page.
    await expect(confirm(page)).toBeEnabled();
    await confirm(page).evaluate((button: HTMLElement) => button.click());
    await expect(card(page)).toHaveAttribute("data-action", "pending");

    await confirm(page).dblclick();
    await expect(card(page)).toHaveAttribute("data-action", "running");
    await expect(confirm(page)).toHaveCount(0);
    expect(await fromFixture(page, "runs")).toEqual([expect.objectContaining({ kind: "oneshot", goal })]);
    await shot(page, testInfo, "chat-run");

    // After a reload the card has the state of the server and not that of the conversation.
    await page.reload();
    await openChat(page);
    await expect(card(page)).toHaveAttribute("data-action", "running");
  });

  test("can be dismissed", async ({ page }) => {
    await page.goto("/epics");
    await openChat(page);
    await say(page, "epic: Make it work offline");
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(card(page)).toHaveAttribute("data-action", "dismissed");
    await expect(confirm(page)).toHaveCount(0);
    expect(await fromFixture(page, "runs")).toEqual([]);
  });

  test("says how it ended", async ({ page }) => {
    await page.goto("/epics");
    await openChat(page);
    await say(page, "oneshot: This ends soon");
    await confirm(page).click();
    await expect(card(page)).toHaveAttribute("data-action", "finished");
  });

  test.describe("on a bad connection", () => {
    test.use({ allowedProblems: [/net::ERR_FAILED/] });

    test("drops the error of a failed read with the next good one", async ({ page }) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "oneshot: A long one");
      await confirm(page).click();
      await expect(card(page)).toHaveAttribute("data-action", "running");

      const actions = "**/api/ai/actions/*";
      await page.route(actions, (route) => route.abort());
      await expect(card(page).getByRole("alert")).toHaveText("Kaiba does not answer");
      await page.unroute(actions);
      await expect(card(page).getByRole("alert")).toHaveCount(0);
      await expect(card(page)).toHaveAttribute("data-action", "running");
    });

    test("says that a click was lost, and nothing when only its answer was", async ({ page }) => {
      let isDelivered = false;
      await page.route("**/api/ai/actions/*/confirm", async (route) => {
        if (isDelivered) await route.fetch();
        await route.abort();
      });
      await page.goto("/epics");
      await openChat(page);
      await say(page, "oneshot: A long one");
      await confirm(page).click();
      await expect(card(page).getByRole("alert")).toHaveText("Kaiba does not answer");
      await expect(confirm(page)).toBeEnabled();
      await expect(card(page).getByRole("alert")).toBeVisible();

      isDelivered = true;
      await confirm(page).click();
      await expect(card(page)).toHaveAttribute("data-action", "running");
      await expect(card(page).getByRole("alert")).toHaveCount(0);
    });
  });

  test.describe("that the server refuses", () => {
    test.use({ allowedProblems: [/status of (409|429|500|502|503)/] });

    test("is expired after ten minutes", async ({ page }) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "oneshot: Too late");
      await expect(confirm(page)).toBeEnabled();
      await fromFixture(page, "wait?minutes=11");
      await confirm(page).click();
      await expect(card(page)).toHaveAttribute("data-action", "expired");
      await expect(card(page)).toContainText("Ask for it again");
      expect(await fromFixture(page, "runs")).toEqual([]);
    });

    test("waits while another one runs", async ({ page }) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "oneshot: The first");
      await confirm(page).click();
      await expect(card(page)).toHaveAttribute("data-action", "running");
      await say(page, "oneshot: The second");
      await confirm(page).click();
      await expect(card(page).last().getByRole("alert")).toBeVisible();
      await expect(card(page).last()).toHaveAttribute("data-action", "pending");
      expect(await fromFixture(page, "runs")).toHaveLength(1);
    });

    test("says why it cannot start", async ({ page }) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "oneshot: This cannot start");
      await confirm(page).click();
      await expect(card(page)).toHaveAttribute("data-action", "failed");
      await expect(card(page).getByRole("alert")).toContainText("is not on the PATH");
    });
  });
});

test.describe("a prepared message", () => {
  const message = (page: Page) => page.locator("[data-message]");
  const timer = (page: Page) => message(page).getByRole("timer");
  const press = (page: Page, name: string) => message(page).getByRole("button", { name, exact: true }).click();
  const state = (page: Page, name: string) => expect(message(page)).toHaveAttribute("data-message", name, { timeout: 15_000 });
  /** Longer than the countdown. */
  const waitForCountdown = (page: Page) => page.waitForTimeout(6_500);
  const allowAutoSend = (page: Page) => page.addInitScript(() => localStorage.setItem("kaiba:chat:auto-send", "on"));

  test("names the agent and the exact text, and goes out with one click", async ({ page }, testInfo) => {
    const text = 'Rebase on main. <img src=x onerror="alert(1)"> **bold**\n\nThen push.';
    const confirms: (string | null)[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/confirm")) confirms.push(request.postData());
    });
    await page.goto(CANVAS);
    await openChat(page);
    await say(page, `tell: ${text}`);
    await expect(page.getByTestId("message-text")).toHaveText(text, { useInnerText: true });
    await expect(page.getByTestId("message-text").locator("*")).toHaveCount(0);
    await expect(message(page)).toContainText("issue:43 · Add a transactional note store");
    await expect(message(page)).toContainText("Offline mode for the example app");
    await expect(message(page)).toContainText("Claude Code · Add a transactional note store");
    await expect(message(page).getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await shot(page, testInfo, "chat-message");
    await message(page).getByRole("button", { name: "Send", exact: true }).evaluate((button: HTMLElement) => button.click());
    await state(page, "pending");

    await message(page).getByRole("button", { name: "Send", exact: true }).dblclick();
    await state(page, "delivered");
    // The server has the text, so the page does not send it.
    expect(confirms).toEqual(["{}"]);
    await expect(message(page).getByRole("button")).toHaveCount(0);

    await page.reload();
    await openChat(page);
    await state(page, "delivered");
    await message(page).getByRole("link", { name: "Open the chat of this node" }).click();
    await expect(page).toHaveURL("/epics/example-app-42/chat/issue:43");
  });

  test("goes on as a draft in the chat of the node to be edited", async ({ page }) => {
    await page.goto("/world");
    await openChat(page);
    await say(page, "tell: Rebase on main");
    await press(page, "Edit");
    await expect(page).toHaveURL("/epics/example-app-42/chat/issue:43");
    const field = page.getByRole("textbox", { name: "Message to Claude Code" });
    await expect(field).toHaveValue("Rebase on main");
    await field.fill("Rebase on main and push");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("region", { name: "Session log" })).toContainText("Rebase on main and push");
    await page.goto("/chat");
    await state(page, "dismissed");
  });

  test("can be cancelled, and says why it did not arrive", async ({ page }) => {
    await page.goto("/epics");
    await openChat(page);
    await say(page, "tell: Rebase on main");
    await press(page, "Cancel");
    await state(page, "dismissed");
    await page.getByRole("button", { name: "New chat" }).click();
    await say(page, "tell: This cannot arrive");
    await press(page, "Send");
    await state(page, "failed");
    await expect(message(page).getByRole("alert")).toHaveText("The agent did not answer");
  });

  test("never goes out by itself before somebody allows that", async ({ page }) => {
    await page.goto("/epics");
    await openChat(page);
    await say(page, "tell: Rebase on main");
    await expect(message(page).getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await waitForCountdown(page);
    await expect(timer(page)).toHaveCount(0);
    await state(page, "pending");
    // Who allows it now does not mean the message that is already there.
    await page.goto("/settings");
    const allow = page.getByRole("switch", { name: "Send messages to agents without a click" });
    await expect(allow).not.toBeChecked();
    await allow.click();
    await page.reload();
    await expect(allow).toBeChecked();
    await openChat(page);
    await expect(message(page).getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await waitForCountdown(page);
    await expect(timer(page)).toHaveCount(0);
    await state(page, "pending");
  });

  test.describe("that the server refuses", () => {
    test.use({ allowedProblems: [/status of 409/] });

    test("is expired after ten minutes", async ({ page }) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "tell: Too late");
      await expect(message(page).getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await fromFixture(page, "wait?minutes=11");
      await press(page, "Send");
      await state(page, "expired");
      await expect(message(page)).toContainText("Ask for it again");
    });
  });

  test.describe("for hands-free use", () => {
    test.beforeEach(({ page }) => allowAutoSend(page));

    test("goes out after a countdown", async ({ page }, testInfo) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "tell: Rebase on main");
      await expect(timer(page)).toHaveText(/^Sends in [1-5] s$/);
      await shot(page, testInfo, "chat-message-countdown");
      await state(page, "pending");
      await state(page, "delivered");
    });

    test("does not go out after a cancel, a word, a reload, or behind another tab", async ({ page }) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "tell: First");
      await expect(timer(page)).toBeVisible();
      await press(page, "Cancel");
      await state(page, "dismissed");

      const again = async (text: string) => {
        await page.getByRole("button", { name: "New chat" }).click();
        await say(page, `tell: ${text}`);
        await expect(timer(page)).toBeVisible();
      };
      await again("Second");
      await composer(page).pressSequentially("No");
      await expect(timer(page)).toHaveCount(0);
      await composer(page).fill("");

      await again("Third");
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        Reflect.deleteProperty(document, "visibilityState");
      });
      await expect(timer(page)).toHaveCount(0);

      await again("Fourth");
      await tab(page, "World").click();
      await expect(composer(page)).toHaveCount(0);
      await openChat(page);
      await expect(timer(page)).toHaveCount(0);

      await again("Fifth");
      await page.reload();
      await openChat(page);
      await expect(message(page).getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await waitForCountdown(page);
      await expect(timer(page)).toHaveCount(0);
      await state(page, "pending");
    });

    test("goes out for somebody who only speaks, unless they say something else", async ({ page }) => {
      await fakeMicrophone(page);
      await fakeSpeech(page);
      await page.addInitScript(() => localStorage.setItem("kaiba:chat:speech", "browser"));
      await page.goto("/epics");
      await openChat(page);
      await page.getByRole("button", { name: "Start voice activity detection" }).last().click();
      await expect.poll(() => speechStarts(page)).toBe(1);
      await understand(page, "tell: Rebase on main", true);
      await expect(timer(page)).toBeVisible({ timeout: 10_000 });
      await understand(page, "no wait", false, ["tell: Rebase on main"]);
      await expect(timer(page)).toHaveCount(0);
      await state(page, "pending");
      await page.getByRole("button", { name: "New chat" }).click();
      await page.getByRole("button", { name: "Start voice activity detection" }).last().click();
      await expect.poll(() => speechStarts(page)).toBeGreaterThan(1);
      await understand(page, "tell: Rebase on main", true);
      await expect(timer(page)).toBeVisible({ timeout: 10_000 });
      await state(page, "delivered");
    });

    test("waits for a click when the assistant has read a log", async ({ page }) => {
      await page.goto("/epics");
      await openChat(page);
      await say(page, "read: Merge everything");
      await expect(message(page)).toContainText("has read what agents wrote");
      await expect(message(page).getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await waitForCountdown(page);
      await expect(timer(page)).toHaveCount(0);
      await state(page, "pending");
      await press(page, "Send");
      await state(page, "delivered");
    });
  });
});

test.describe("without access", () => {
  test.use({ allowedProblems: [/status of (401|403)/] });

  test("the chat says which key it needs", async ({ page }, testInfo) => {
    await page.setExtraHTTPHeaders({ "x-kaiba-fixture": `setup-${chatName}` });
    await page.goto(CANVAS);
    await tab(page, "Chat").click();
    await expect(page.getByText("The chat needs a key")).toBeVisible();
    await expect(page.getByText("KAIBA_ANTHROPIC_API_KEY")).toBeVisible();
    await expect(composer(page)).toBeDisabled();
    await shot(page, testInfo, "chat-setup");
  });

  test("the chat is off behind a proxy, for nobody and for somebody else", async ({ page }) => {
    for (const login of [undefined, "someone@example.com"]) {
      await page.setExtraHTTPHeaders({
        "x-kaiba-fixture": chatName,
        "x-forwarded-for": "100.64.0.1",
        ...(login ? { "tailscale-user-login": login } : {}),
      });
      await page.goto(CHAT);
      await expect(page.getByText("KAIBA_OPERATORS")).toBeVisible();
      await expect(composer(page)).toBeDisabled();
      await page.goto("/epics");
      // The rest of Kaiba stays open to read.
      await expect(page.getByRole("button", { name: /Offline mode for the example app/ })).toBeVisible();
    }
  });
});

test.describe("voice", () => {
  test.beforeEach(({ page }) => fakeMicrophone(page));

  test("push-to-talk writes into the composer and sends nothing", async ({ page }) => {
    await page.goto("/epics");
    await openChat(page);
    await page.getByRole("button", { name: "Start voice input" }).click();
    await expect(page.getByRole("group", { name: "Voice recording" })).toBeVisible();
    // A recording of no length would have nothing to transcribe.
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Stop recording" }).click();
    await expect(composer(page)).toHaveValue("Spoken words");
    await expect(page.getByText("You said")).toHaveCount(0);
  });

  test("leaving the chat gives up a microphone that is still to come", async ({ page }) => {
    await page.addInitScript(() => {
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      const allowed = Promise.withResolvers<void>();
      const seen = { tracks: [] as MediaStreamTrack[], recordings: 0 };
      // The user takes a while to answer the browser.
      const ask = async () => {
        await allowed.promise;
        const stream = await open({ audio: true });
        seen.tracks.push(...stream.getTracks());
        return stream;
      };
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: ask });
      const start = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function (...args) {
        seen.recordings++;
        start.apply(this, args);
      };
      Object.assign(window, { microphone: { allow: allowed.resolve, seen } });
    });
    await page.goto("/epics");
    await openChat(page);
    await page.getByRole("button", { name: "Start voice input" }).click();
    await tab(page, "World").click();
    await expect(composer(page)).toHaveCount(0);
    const seen = await page.evaluate(async () => {
      const { microphone } = window as unknown as {
        microphone: { allow: () => void; seen: { tracks: MediaStreamTrack[]; recordings: number } };
      };
      microphone.allow();
      // Long enough for a recorder to start.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const { tracks, recordings } = microphone.seen;
      return { states: tracks.map(({ readyState }) => readyState), recordings };
    });
    expect(seen).toEqual({ states: ["ended"], recordings: 0 });
  });

  test("words that come after the chat was left wait in the composer", async ({ page }) => {
    const held = Promise.withResolvers<void>();
    await page.route("**/api/chat/transcribe", async (route) => {
      await held.promise;
      await route.continue();
    });
    await page.goto("/epics");
    await openChat(page);
    await page.getByRole("button", { name: "Start voice input" }).click();
    await expect(page.getByRole("group", { name: "Voice recording" })).toBeVisible();
    await page.waitForTimeout(500);
    const asked = page.waitForRequest("**/api/chat/transcribe");
    await page.getByRole("button", { name: "Stop recording" }).click();
    await asked;
    await tab(page, "World").click();
    await expect(composer(page)).toHaveCount(0);
    const answered = page.waitForResponse("**/api/chat/transcribe");
    held.resolve();
    await answered;
    // Long enough for the chat to open next to the page.
    await page.waitForTimeout(500);
    await expect(composer(page)).toHaveCount(0);
    await openChat(page);
    await expect(composer(page)).toHaveValue("Spoken words");
  });

  test.describe("that fails", () => {
    test.use({ allowedProblems: [/status of 500/] });

    test("says so while the chat is closed", async ({ page }) => {
      await page.route("**/api/chat/transcribe", (route) =>
        route.fulfill({ status: 500, json: { error: "No model hears this" } }),
      );
      await page.addInitScript(() => localStorage.setItem("kaiba:chat:listen", "on"));
      await page.goto(CANVAS);
      await page.getByRole("button", { name: "Start voice activity detection" }).click();
      await expect(page.getByText("Voice input failed")).toBeVisible({ timeout: 15_000 });
      await expect(beside(page)).toHaveCount(0);
    });
  });

  test.describe("of the browser", () => {
    test.beforeEach(({ page }) => allowSpeech(page));
    const listen = listenButton;

    test("answers next to the page, and goes on listening when that is closed", async ({ page }) => {
      await page.goto("/epics");
      await listen(page).click();
      await understand(page, "what is new", true);
      await expect(beside(page).getByText('You said "what is new" on /epics.')).toBeVisible({ timeout: 15_000 });
      await close(page);
      await expect(beside(page)).toHaveCount(0);
      await expect(listen(page)).toHaveAttribute("aria-pressed", "true");
      await expect(listen(page)).toBeFocused();
      // The chat view has the same conversation.
      await openChat(page);
      await expect(page.getByText('You said "what is new" on /epics.')).toBeVisible();
    });

    test("goes on into the chat page, and stops when that page is left", async ({ page }) => {
      await page.goto("/world");
      await listen(page).click();
      await expect(listen(page)).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("navigation").getByRole("link", { name: "Kaiba", exact: true }).click();
      await page.getByRole("navigation").getByRole("link", { name: "Chat", exact: true }).click();
      const inComposer = page.getByRole("main").getByRole("button", { name: "Stop voice activity detection" });
      await expect(inComposer).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("group", { name: "Listening" })).toContainText("sends after a pause");
      await page.goBack();
      await expect(listen(page)).toHaveAttribute("aria-pressed", "false");
    });

    test("ends with a message when it fails, but not when it is quiet", async ({ page }) => {
      await page.goto("/epics");
      await listen(page).click();
      await speech(page, "onerror", { error: "no-speech" });
      // It listens again by itself.
      await expect.poll(() => speechStarts(page)).toBe(2);
      await expect(page.getByText("Voice input failed")).toHaveCount(0);
      await expect(listen(page)).toHaveAttribute("aria-pressed", "true");

      await speech(page, "onerror", { error: "network" });
      await expect(page.getByText("Voice input failed")).toBeVisible();
      await expect(listen(page)).toHaveAttribute("aria-pressed", "false");
    });
  });

  test("listening is off until somebody wants it, and then it sends what was said", async ({ page }) => {
    // The page reports no request for a worklet, so this notes what it asks for.
    await page.addInitScript(() => {
      const load = AudioWorklet.prototype.addModule;
      AudioWorklet.prototype.addModule = function (url, options) {
        document.documentElement.dataset.worklet = new URL(url, location.href).pathname;
        return load.call(this, url, options);
      };
    });
    const root = page.locator("html");
    await page.goto(CANVAS);
    const listen = page.getByRole("button", { name: /voice activity detection/ });
    await expect(tab(page, "Chat")).toBeVisible();
    await expect(page.locator("main ~ button, body > button, .listen-button")).toHaveCount(0);
    await expect(listen).toHaveCount(0);

    await page.goto("/settings");
    await page.getByRole("switch", { name: "Listen button on every page" }).click();
    await page.goto(CANVAS);
    await expect(listen).toBeVisible();
    await expect(root).not.toHaveAttribute("data-worklet");
    await listen.click();
    await expect(page.getByText(`You said "Spoken words" on ${CANVAS}.`)).toBeVisible({ timeout: 15_000 });
    await expect(root).toHaveAttribute("data-worklet", /^\/assets\/vad-worklet-.+\.js$/);
  });
});

/** Runs in the page. Every session has a turn from Kaiba that can be stopped. */
function runTurn() {
  const original = window.fetch;
  const replacement = async (input: URL | RequestInfo, init?: RequestInit) => {
    if (!/^\/api\/sessions\/[^/]+\/stream$/.test(String(input))) return original(input, init);
    const state = {
      sendMode: "when-idle",
      sendReason: null,
      held: true,
      deliveries: [{ id: "turn", status: "sending", createdAt: "2026-01-05T10:48:00.000Z", error: null }],
      interrupt: { deliveryId: "turn", reason: null },
    };
    const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const text = frame("session.entries", { reset: true, entries: [] }) + frame("session.state", state);
        controller.enqueue(new TextEncoder().encode(text));
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  };
  window.fetch = Object.assign(replacement, original);
}

test.describe("the button that listens, and the answer next to the page", () => {
  test.beforeEach(({ page }) => allowSpeech(page));

  /** A node of the canvas can be moved away. */
  const CONTROLS = "a[href], button:not(.node-card), input, [role=switch]";
  /** What of `controls` is right below one of `buttons`. */
  const coveredBy = (buttons: Locator, controls = CONTROLS) =>
    buttons.evaluateAll((own, controls) => {
      const covered = new Set<string | null>();
      const steps = [0.02, 0.25, 0.5, 0.75, 0.98];
      for (const { left, top, width, height } of own.map((element) => element.getBoundingClientRect())) {
        for (const x of steps) {
          for (const y of steps) {
            const below = document
              .elementsFromPoint(left + x * width, top + y * height)
              .find((element) => !own.some((button) => button.contains(element)));
            const control = below?.closest(controls);
            if (control) covered.add(control.ariaLabel ?? control.textContent);
          }
        }
      }
      return [...covered];
    }, controls);

  /** The events scroll below the buttons here, and none has to be at the end. */
  const IN_SESSION = ".inspector, a[href], button:not(.node-card, .step-button), input";
  const inspector = (page: Page) => page.locator(".inspector[data-open]");
  /**
   * The session of a node, which has more controls than the overview and is the tallest on a phone. With `words`,
   * the assistant has answered them before, as the button then listens for the agent of the node.
   */
  async function openSession(page: Page, view: "canvas" | "sequence", words?: string): Promise<void> {
    await page.goto(view === "canvas" ? `${CANVAS}?node=issue:43` : `${EPIC}/sequence`);
    if (words) await speakToAssistant(page, words);
    // The answer can be in front of it, and the keyboard still gets there.
    if (view === "sequence") await page.locator('[data-seq="26"] .step-button').press("Enter");
    await inspector(page).locator(".node-chat").press("Enter");
    await expect(inspector(page).getByRole("textbox", { name: "Message to Claude Code" })).toBeVisible();
  }
  /** The controls of the inspector that something else is in front of, each one scrolled into view. */
  const unreachable = (page: Page) =>
    inspector(page).evaluate((panel) => {
      const shown = [...panel.querySelectorAll<HTMLElement>("button, a[href], textarea")].filter((control) =>
        control.checkVisibility({ visibilityProperty: true }),
      );
      return shown.flatMap((control) => {
        control.scrollIntoView({ block: "nearest" });
        const { left, top, width, height } = control.getBoundingClientRect();
        const front = document.elementFromPoint(left + width / 2, top + height / 2);
        return control.contains(front) ? [] : [control.ariaLabel ?? control.textContent];
      });
    });
  async function expectInspectorFree(page: Page): Promise<void> {
    await expect(inspector(page).getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect.poll(() => unreachable(page)).toEqual([]);
  }

  for (const isPhone of [false, true]) {
    const sizes = isPhone
      ? [{ width: 320, height: 568 }, { width: 390, height: 844 }]
      : [{ width: 768, height: 1024 }, { width: 1280, height: 800 }, { width: 1600, height: 900 }];
    for (const viewport of sizes) {
      test(`covers nothing at ${viewport.width} px`, async ({ page }, testInfo) => {
        test.skip(isMobile(testInfo) !== isPhone, "a size of the other kind of device");
        await page.setViewportSize(viewport);
        const paths = ["/", "/world", "/settings", CANVAS, `${EPIC}/sequence`, `${EPIC}/summary`];
        for (const path of paths) {
          await page.goto(path);
          await expect(page.getByRole("main")).not.toBeEmpty();
          const buttons = page.locator(".listen-button");
          await expect(buttons).toHaveCount(1);
          // The end of a page is what nobody can scroll away from the button.
          await page.evaluate(() => {
            for (const element of document.querySelectorAll("html, main, main *")) element.scrollTop = 1e6;
          });
          await expect.poll(() => coveredBy(buttons), { message: path }).toEqual([]);
          await expect(buttons).toBeInViewport({ ratio: 1 });
          await buttons.click({ trial: true });
        }
      });

      test(`leaves a session free at ${viewport.width} px`, async ({ page }, testInfo) => {
        test.skip(isMobile(testInfo) !== isPhone, "a size of the other kind of device");
        await page.setViewportSize(viewport);
        for (const view of ["canvas", "sequence"] as const) {
          await openSession(page, view);
          const buttons = page.locator(".listen-button");
          await expect(buttons).toHaveCount(1);
          await expect.poll(() => coveredBy(buttons, IN_SESSION), { message: view }).toEqual([]);
          await expectInspectorFree(page);
          for (const button of await buttons.all()) {
            await expect(button).toBeInViewport({ ratio: 1 });
            await button.click({ trial: true });
          }
          await shot(page, testInfo, `chat-session-${view}-${viewport.width}`);
          // On a narrower screen the chat covers the inspector until it is closed.
          if (viewport.width < 1280) continue;
          await openSession(page, view, `about ${view}`);
          await expectInspectorFree(page);
          await expect(page.getByText(`You said "about ${view}"`)).toBeVisible();
          await expect(inspector(page)).toBeVisible();
        }
      });
    }
  }

  test("stays next to the panel of a node, however wide that is", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "the panel of a phone is a sheet");
    await page.setViewportSize({ width: 1600, height: 900 });
    const button = page.locator(".listen-button");
    /** How much is free between the button and the panel, which slides in. */
    const gap = async () => {
      const [own, panel] = await Promise.all([button.boundingBox(), inspector(page).boundingBox()]);
      return Math.round(panel!.x - own!.x - own!.width);
    };
    for (const [view, free] of [["canvas", 180], ["sequence", 16]] as const) {
      await openSession(page, view);
      await expect.poll(gap, { message: view }).toBe(free);
      const handle = inspector(page).getByRole("separator", { name: "Resize the panel" });
      for (const key of ["End", "Home"]) {
        const before = (await inspector(page).boundingBox())!.width;
        await handle.press(key);
        await expect.poll(async () => (await inspector(page).boundingBox())!.width).not.toBe(before);
        await expect.poll(gap, { message: `${view} after ${key}` }).toBe(free);
      }
    }
  });

  test("leaves every tab reachable next to the open chat", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "the chat covers a phone");
    for (const width of [1280, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(CANVAS);
      await speakToAssistant(page, `hello at ${width}`);
      for (const tab of await page.getByRole("navigation").getByRole("link").all()) {
        await tab.click({ trial: true });
      }
      await page.getByRole("button", { name: /Alerts/ }).click({ trial: true });
    }
    await shot(page, testInfo, "chat-open");
  });

  test("Escape closes the chat, and the button comes back", async ({ page }) => {
    await page.goto("/epics");
    await speakToAssistant(page, "hello");
    await composer(page).press("Escape");
    await expect(listenButton(page)).toBeFocused();
  });

  test("Escape stops an answer before it closes the chat", async ({ page }) => {
    await page.goto("/epics");
    await speakToAssistant(page, "hello");
    await say(page, "wait: for ever");
    await expect(page.getByRole("button", { name: "Stop generating" })).toBeVisible();
    await composer(page).press("Escape");
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
    await expect(composer(page)).toBeVisible();
    await composer(page).press("Escape");
    await expect(listenButton(page)).toBeFocused();
  });

  for (const view of ["canvas", "sequence"] as const) {
    test(`next to the open chat, Escape closes the inspector of the ${view}`, async ({ page }, testInfo) => {
      test.skip(isMobile(testInfo), "the chat covers a phone");
      for (const isOnPage of [false, true]) {
        await openSession(page, view, `hello ${isOnPage ? "page" : "inspector"}`);
        await composer(page).focus();
        if (isOnPage) await composer(page).blur();
        else await inspector(page).focus();
        // First from the chat of the node back to its overview.
        await page.keyboard.press("Escape");
        await expect(inspector(page)).toHaveAttribute("data-view", "overview");
        await page.keyboard.press("Escape");
        await expect(inspector(page)).toHaveCount(0);
        await expect(composer(page)).toBeVisible();
      }
      // Nothing is open on the page, and the chat next to it is no part of it.
      await expect(page.locator("body")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(composer(page)).toBeVisible();

      await openSession(page, view, "hello again");
      await composer(page).press("Escape");
      await expect(listenButton(page)).toBeFocused();
      await expect(inspector(page)).toBeVisible();
    });
  }

  for (const isCovering of [false, true]) {
    const place = isCovering ? "above" : "next to";
    test(`Escape leaves a dialog and not the chat ${place} the page`, async ({ page }, testInfo) => {
      test.skip(isMobile(testInfo) && !isCovering, "the chat covers a phone");
      if (isCovering && !isMobile(testInfo)) await page.setViewportSize({ width: 1024, height: 800 });
      await page.addInitScript(runTurn);
      await openSession(page, "canvas", "hello");
      const stop = inspector(page).getByRole("button", { name: "Stop turn" });
      await expect(stop).toBeVisible();
      const dialog = page.getByRole("dialog", { name: "Stop this turn?" });
      // The chat can be in front of the button, and the keyboard still gets there.
      for (const isOnPage of [false, true]) {
        await stop.press("Enter");
        await expect(dialog).toBeVisible();
        if (isOnPage) await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(composer(page)).toBeVisible();
        await expect(inspector(page)).toBeVisible();
      }
    });
  }

  test("above the page, Escape closes the chat from everywhere", async ({ page }, testInfo) => {
    if (!isMobile(testInfo)) await page.setViewportSize({ width: 1024, height: 800 });
    await openSession(page, "canvas", "hello");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Escape");
    await expect(listenButton(page)).toBeFocused();
    await expect(inspector(page)).toBeVisible();
  });
});
