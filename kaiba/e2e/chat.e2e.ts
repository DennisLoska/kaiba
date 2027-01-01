import type { Locator, Page } from "@playwright/test";
import { isMobile, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "/epics/example-app-42";
const CANVAS = `${EPIC}/canvas`;

const launcher = (page: Page) => page.getByRole("button", { name: "Open assistant" });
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
    if (isMobile(testInfo)) await close(page);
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
    await page.goto("/");
    await launcher(page).click();
    await close(page);
    await launcher(page).click();
    held.resolve();
    await expect(composer(page)).toBeEnabled();
    await say(page, "still here");
    await expect(page.getByText('You said "still here"')).toBeVisible();
    expect(loads).toBe(1);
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

  test.describe("on a bad connection", () => {
    test.use({ allowedProblems: [/net::ERR_FAILED/] });

    test("drops the error of a failed read with the next good one", async ({ page }) => {
      await page.goto("/");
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
      await page.goto("/");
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
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: open, configurable: true });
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

  test("closing the chat gives up a microphone that is still to come", async ({ page }) => {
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
    await page.goto("/");
    await openChat(page);
    await page.getByRole("button", { name: "Start voice input" }).click();
    await close(page);
    await expect(launcher(page)).toBeVisible();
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

  test("words that come after the chat was closed wait in the composer", async ({ page }) => {
    const held = Promise.withResolvers<void>();
    await page.route("**/api/chat/transcribe", async (route) => {
      await held.promise;
      await route.continue();
    });
    await page.goto("/");
    await openChat(page);
    await page.getByRole("button", { name: "Start voice input" }).click();
    await expect(page.getByRole("group", { name: "Voice recording" })).toBeVisible();
    await page.waitForTimeout(500);
    const asked = page.waitForRequest("**/api/chat/transcribe");
    await page.getByRole("button", { name: "Stop recording" }).click();
    await asked;
    await close(page);
    const answered = page.waitForResponse("**/api/chat/transcribe");
    held.resolve();
    await (await answered).finished();
    // Long enough for the chat to open again.
    await page.waitForTimeout(500);
    await expect(launcher(page)).toBeVisible();
    await launcher(page).click();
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
      await expect(launcher(page)).toBeVisible();
    });
  });

  test.describe("of the browser", () => {
    /** Speech recognition that a test drives: `speech(name, detail)` sends an event to the latest one. */
    test.beforeEach(({ page }) =>
      page.addInitScript(() => {
        localStorage.setItem("kaiba:chat:listen", "on");
        localStorage.setItem("kaiba:chat:speech", "browser");
        let latest: Record<string, ((event: unknown) => void) | null> = {};
        let starts = 0;
        class Recognition {
          start() {
            latest = this as unknown as typeof latest;
            starts++;
          }
          stop() {
            latest.onend?.({});
          }
          abort() {}
        }
        Object.assign(window, {
          SpeechRecognition: Recognition,
          webkitSpeechRecognition: Recognition,
          speech: (name: string, detail: object) => latest[name]?.(detail),
          speechStarts: () => starts,
        });
      }),
    );
    const speech = (page: Page, name: string, detail: object) =>
      page.evaluate(([name, detail]) => {
        (window as unknown as { speech: (name: string, detail: object) => void }).speech(name, detail);
      }, [name, detail] as const);
    const starts = (page: Page) =>
      page.evaluate(() => (window as unknown as { speechStarts: () => number }).speechStarts());
    const listen = (page: Page) => page.locator("[data-floating-vad-button]");

    test("goes on listening when the chat is closed", async ({ page }) => {
      await page.goto("/");
      await listen(page).click();
      await expect(listen(page)).toHaveAttribute("aria-pressed", "true");
      await openChat(page);
      await close(page);
      await expect(listen(page)).toHaveAttribute("aria-pressed", "true");
    });

    test("goes on over the chat page, and stops in the chat with an agent", async ({ page }) => {
      await page.goto("/world");
      await listen(page).click();
      await expect(listen(page)).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("navigation").getByRole("link", { name: "Chat", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Chat" })).toBeVisible();
      await page.goBack();
      await expect(listen(page)).toHaveAttribute("aria-pressed", "true");
      // The words would go to the assistant, which nobody sees there. This keeps the page loaded.
      await page.evaluate(() => {
        history.pushState(null, "", "/chat/example-app-42/issue:43");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await expect(page.getByRole("heading", { level: 1, name: "Add a transactional note store" })).toBeVisible();
      await expect(listen(page)).toHaveCount(0);
      await page.goBack();
      await expect(listen(page)).toHaveAttribute("aria-pressed", "false");
    });

    test("ends with a message when it fails, but not when it is quiet", async ({ page }) => {
      await page.goto("/");
      await listen(page).click();
      await speech(page, "onerror", { error: "no-speech" });
      // It listens again by itself.
      await expect.poll(() => starts(page)).toBe(2);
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

test.describe("the button of the chat", () => {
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
  /** The session of a node, which has more controls than the other tabs and is the tallest on a phone. */
  async function openSession(page: Page, view: "canvas" | "sequence"): Promise<void> {
    await page.goto(view === "canvas" ? `${CANVAS}?node=issue:43` : `${EPIC}/sequence`);
    if (view === "sequence") await page.locator('[data-seq="26"] .step-button').click();
    await inspector(page).getByRole("tab", { name: "Session" }).click();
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
        await page.addInitScript(() => localStorage.setItem("kaiba:chat:listen", "on"));
        const paths = ["/", "/world", "/settings", CANVAS, `${EPIC}/sequence`, `${EPIC}/summary`];
        for (const path of paths) {
          await page.goto(path);
          await expect(page.getByRole("main")).not.toBeEmpty();
          const buttons = page.locator(".chat-button");
          await expect(buttons).toHaveCount(2);
          // The end of a page is what nobody can scroll away from the button.
          await page.evaluate(() => {
            for (const element of document.querySelectorAll("html, main, main *")) element.scrollTop = 1e6;
          });
          await expect.poll(() => coveredBy(buttons), { message: path }).toEqual([]);
          await expect(launcher(page)).toBeInViewport({ ratio: 1 });
          await launcher(page).click({ trial: true });
        }
      });

      test(`leaves a session free at ${viewport.width} px`, async ({ page }, testInfo) => {
        test.skip(isMobile(testInfo) !== isPhone, "a size of the other kind of device");
        await page.setViewportSize(viewport);
        await page.addInitScript(() => localStorage.setItem("kaiba:chat:listen", "on"));
        for (const view of ["canvas", "sequence"] as const) {
          await openSession(page, view);
          const buttons = page.locator(".chat-button");
          await expect(buttons).toHaveCount(2);
          await expect.poll(() => coveredBy(buttons, IN_SESSION), { message: view }).toEqual([]);
          await expectInspectorFree(page);
          for (const button of await buttons.all()) {
            await expect(button).toBeInViewport({ ratio: 1 });
            await button.click({ trial: true });
          }
          await shot(page, testInfo, `chat-session-${view}-${viewport.width}`);
          // On a narrower screen the chat covers the inspector until it is closed.
          if (viewport.width < 1280) continue;
          await openChat(page);
          await expectInspectorFree(page);
          await say(page, `about ${view}`);
          await expect(page.getByText(`You said "about ${view}"`)).toBeVisible();
          await expect(inspector(page)).toBeVisible();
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
    await expect(launcher(page)).toBeFocused();
  });

  test("Escape stops an answer before it closes the chat", async ({ page }) => {
    await page.goto("/");
    await openChat(page);
    await say(page, "wait: for ever");
    await expect(page.getByRole("button", { name: "Stop generating" })).toBeVisible();
    await composer(page).press("Escape");
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
    await expect(composer(page)).toBeVisible();
    await composer(page).press("Escape");
    await expect(launcher(page)).toBeFocused();
  });

  for (const view of ["canvas", "sequence"] as const) {
    test(`next to the open chat, Escape closes the inspector of the ${view}`, async ({ page }, testInfo) => {
      test.skip(isMobile(testInfo), "the chat covers a phone");
      for (const isOnPage of [false, true]) {
        await openSession(page, view);
        await openChat(page);
        await expect(composer(page)).toBeFocused();
        if (isOnPage) await composer(page).blur();
        else await inspector(page).focus();
        await page.keyboard.press("Escape");
        await expect(inspector(page)).toHaveCount(0);
        await expect(composer(page)).toBeVisible();
      }
      // Nothing is open on the page, and the chat next to it is no part of it.
      await expect(page.locator("body")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(composer(page)).toBeVisible();

      await openSession(page, view);
      await openChat(page);
      await composer(page).press("Escape");
      await expect(launcher(page)).toBeFocused();
      await expect(inspector(page)).toBeVisible();
    });
  }

  for (const isCovering of [false, true]) {
    const place = isCovering ? "above" : "next to";
    test(`Escape leaves a dialog and not the chat ${place} the page`, async ({ page }, testInfo) => {
      test.skip(isMobile(testInfo) && !isCovering, "the chat covers a phone");
      if (isCovering && !isMobile(testInfo)) await page.setViewportSize({ width: 1024, height: 800 });
      await page.addInitScript(runTurn);
      await openSession(page, "canvas");
      await openChat(page);
      const stop = inspector(page).getByRole("button", { name: "Stop turn" });
      await expect(stop).toHaveAttribute("aria-disabled", "false");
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
    await openSession(page, "canvas");
    await openChat(page);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Escape");
    await expect(launcher(page)).toBeFocused();
    await expect(inspector(page)).toBeVisible();
  });
});
