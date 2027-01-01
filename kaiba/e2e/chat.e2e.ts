import type { Locator, Page } from "@playwright/test";
import { isMobile, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "/epics/example-app-42";
const CANVAS = `${EPIC}/canvas`;

const launcher = (page: Page) => page.getByRole("button", { name: "Open assistant" });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const card = (page: Page) => page.locator("[data-action]");
const confirm = (page: Page) => page.getByRole("button", { name: "Start the run" });

/** Every test has a chat of its own in the fixture server. */
let chatName = "";
test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  chatName = `${testId}-${repeatEachIndex}-${retry}`;
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": chatName });
});

async function openChat(page: Page): Promise<void> {
  await launcher(page).click();
  await expect(composer(page)).toBeEnabled();
}

async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

const fromFixture = (page: Page, path: string): Promise<unknown> =>
  page.evaluate(async (path) => (await fetch(`/api/fixture/${path}`)).json(), path);

test.describe("the conversation", () => {
  test("goes on over pages and a reload, and knows the page", async ({ page }, testInfo) => {
    await page.goto(CANVAS);
    await openChat(page);
    await say(page, "first question");
    await expect(page.getByText(`You said "first question" on ${CANVAS}.`)).toBeVisible();

    // The chat of a phone covers the tabs, so there it has to be closed for them.
    if (isMobile(testInfo)) await page.getByRole("button", { name: "Close assistant" }).click();
    await page.getByRole("navigation").getByRole("link", { name: "World", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "World" })).toBeVisible();
    if (isMobile(testInfo)) await openChat(page);
    await expect(page.getByText('You said "first question"')).toBeVisible();
    await say(page, "second question");
    await expect(page.getByText('You said "second question" on /world.')).toBeVisible();

    await page.reload();
    await expect(launcher(page)).toBeVisible();
    await openChat(page);
    await expect(page.getByText('You said "first question"')).toBeVisible();
    await expect(page.getByText('You said "second question"')).toBeVisible();

    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page.getByText('You said "first question"')).toHaveCount(0);
  });

  test("opens a page once, and not again when it is restored", async ({ page }, testInfo) => {
    await page.goto("/world");
    await openChat(page);
    await say(page, "open: summary");
    await expect(page).toHaveURL(`${EPIC}/summary`);
    await expect(page.getByText("Done.")).toBeVisible();
    // The same conversation on another page leaves that page alone.
    await page.goto("/world");
    await openChat(page);
    const link = page.getByRole("link").filter({ hasText: `${EPIC}/summary` });
    await expect(link).toBeVisible();
    await expect(page).toHaveURL("/world");
    await link.click();
    await expect(page).toHaveURL(`${EPIC}/summary`);
    if (isMobile(testInfo)) await expect(launcher(page)).toBeVisible();
  });

  test("stops an answer", async ({ page }) => {
    await page.goto("/");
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
    await page.goto("/");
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
    await page.goto("/");
    await openChat(page);
    await say(page, "epic: Make it work offline");
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(card(page)).toHaveAttribute("data-action", "dismissed");
    await expect(confirm(page)).toHaveCount(0);
    expect(await fromFixture(page, "runs")).toEqual([]);
  });

  test("says how it ended", async ({ page }) => {
    await page.goto("/");
    await openChat(page);
    await say(page, "oneshot: This ends soon");
    await confirm(page).click();
    await expect(card(page)).toHaveAttribute("data-action", "finished");
  });

  test.describe("that the server refuses", () => {
    test.use({ allowedProblems: [/status of (409|429|500|502|503)/] });

    test("is expired after ten minutes", async ({ page }) => {
      await page.goto("/");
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
      await page.goto("/");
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
      await page.goto("/");
      await openChat(page);
      await say(page, "oneshot: This cannot start");
      await confirm(page).click();
      await expect(card(page)).toHaveAttribute("data-action", "failed");
      await expect(card(page).getByRole("alert")).toContainText("is not on the PATH");
    });
  });
});

test.describe("without access", () => {
  test.use({ allowedProblems: [/status of (401|403)/] });

  test("the chat says which key it needs", async ({ page }, testInfo) => {
    await page.setExtraHTTPHeaders({ "x-kaiba-fixture": `setup-${chatName}` });
    await page.goto(CANVAS);
    await launcher(page).click();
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
      await page.goto("/");
      await launcher(page).click();
      await expect(page.getByText("KAIBA_OPERATORS")).toBeVisible();
      await expect(composer(page)).toBeDisabled();
      // The rest of Kaiba stays open to read.
      await expect(page.getByRole("link", { name: /Offline mode for the example app/ })).toBeAttached();
    }
  });
});

test.describe("voice", () => {
  /** A microphone that is quiet, then hears one sound for a second, and is quiet again. */
  test.beforeEach(({ page }) =>
    page.addInitScript(() => {
      const open = () => {
        const context = new AudioContext();
        const target = context.createMediaStreamDestination();
        const tone = new OscillatorNode(context, { frequency: 220 });
        const volume = new GainNode(context, { gain: 0.001 });
        volume.gain.setValueAtTime(0.5, context.currentTime + 1);
        volume.gain.setValueAtTime(0.001, context.currentTime + 2);
        tone.connect(volume).connect(target);
        tone.start();
        return Promise.resolve(target.stream);
      };
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: open });
    }),
  );

  test("push-to-talk writes into the composer and sends nothing", async ({ page }) => {
    await page.goto("/");
    await openChat(page);
    await page.getByRole("button", { name: "Start voice input" }).click();
    await expect(page.getByRole("group", { name: "Voice recording" })).toBeVisible();
    // A recording of no length would have nothing to transcribe.
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Stop recording" }).click();
    await expect(composer(page)).toHaveValue("Spoken words");
    await expect(page.getByText("You said")).toHaveCount(0);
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
    await expect(launcher(page)).toBeVisible();
    await expect(listen).toHaveCount(0);

    await page.goto("/settings");
    await page.getByRole("switch", { name: "Offer hands-free listening" }).click();
    await page.goto(CANVAS);
    await expect(listen).toBeVisible();
    await expect(root).not.toHaveAttribute("data-worklet");
    await listen.click();
    await expect(page.getByText(`You said "Spoken words" on ${CANVAS}.`)).toBeVisible({ timeout: 15_000 });
    await expect(root).toHaveAttribute("data-worklet", /^\/assets\/vad-worklet-.+\.js$/);
  });
});

test.describe("the button of the chat", () => {
  /** The controls right below one of `buttons`. A node of the canvas can be moved away. */
  const coveredBy = (buttons: Locator) =>
    buttons.evaluateAll((own) => {
      const covered = new Set<string | null>();
      const steps = [0.02, 0.25, 0.5, 0.75, 0.98];
      for (const { left, top, width, height } of own.map((element) => element.getBoundingClientRect())) {
        for (const x of steps) {
          for (const y of steps) {
            const below = document
              .elementsFromPoint(left + x * width, top + y * height)
              .find((element) => !own.some((button) => button.contains(element)));
            const control = below?.closest("a[href], button:not(.node-card), input, [role=switch]");
            if (control) covered.add(control.ariaLabel ?? control.textContent);
          }
        }
      }
      return [...covered];
    });

  for (const isPhone of [false, true]) {
    const sizes = isPhone
      ? [{ width: 320, height: 568 }, { width: 390, height: 844 }]
      : [{ width: 1280, height: 800 }, { width: 1600, height: 900 }];
    for (const viewport of sizes) {
      test(`covers nothing at ${viewport.width} px`, async ({ page }, testInfo) => {
        test.skip(isMobile(testInfo) !== isPhone, "a size of the other kind of device");
        await page.setViewportSize(viewport);
        await page.addInitScript(() => localStorage.setItem("kaiba:chat:listen", "on"));
        const paths = ["/", "/world", "/settings", CANVAS, `${EPIC}/sequence`, `${EPIC}/summary`];
        for (const path of [...paths, `${CANVAS}?node=issue:43`]) {
          await page.goto(path);
          await expect(page.getByRole("main")).not.toBeEmpty();
          const buttons = page.locator(".chat-button");
          await expect(buttons).toHaveCount(2);
          if (path.includes("?")) await expect(page.locator(".inspector[data-open]")).toBeVisible();
          // The end of a page is what nobody can scroll away from the button.
          await page.evaluate(() => {
            for (const element of document.querySelectorAll("html, main, main *")) element.scrollTop = 1e6;
          });
          await expect.poll(() => coveredBy(buttons), { message: path }).toEqual([]);
          await expect(launcher(page)).toBeInViewport({ ratio: 1 });
          await launcher(page).click({ trial: true });
        }
      });
    }
  }

  test("leaves every tab reachable next to the open chat", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "the chat covers a phone");
    for (const width of [1280, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(CANVAS);
      await openChat(page);
      for (const tab of await page.getByRole("navigation").getByRole("link").all()) {
        await tab.click({ trial: true });
      }
      await page.getByRole("button", { name: /Alerts/ }).click({ trial: true });
    }
    await shot(page, testInfo, "chat-open");
  });

  test("Escape closes the chat, and the button comes back", async ({ page }) => {
    await page.goto("/");
    await openChat(page);
    await composer(page).press("Escape");
    await expect(launcher(page)).toBeVisible();
  });
});
