import type { Page } from "@playwright/test";
import { fakeMicrophone, fakeSpeech, speechStarts, understand } from "./microphone.ts";
import { hideEpics, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

test.beforeEach(({ page }) => hideEpics(page));

const EPIC = "/epics/example-app-42";
const CANVAS = `${EPIC}/canvas`;

const CHAT = `${EPIC}/chat`;

const tab = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });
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

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("the conversation", () => {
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

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("a proposed run", () => {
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

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("a prepared message", () => {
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

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("without access", () => {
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

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("voice", () => {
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
});
