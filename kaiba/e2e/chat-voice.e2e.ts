import type { Page } from "@playwright/test";
import { allowSpeech, brokenMicrophone, fakeMicrophone, fakeSpeech, speech, speechStarts, understand } from "./microphone.ts";
import { patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

// Speech in the chats with agents, and the ways without a provider. The assistant has its own in chat.e2e.ts.

const EPIC = "example-app-42";
const NODE_CHAT = `/epics/${EPIC}/chat/issue:43`;
const OTHER_CHAT = `/epics/${EPIC}/chat/issue:44`;

const field = (page: Page) => page.getByRole("textbox", { name: /^Message to/ });
const talk = (page: Page) => page.getByRole("button", { name: "Start voice input" });
const listen = (page: Page) => page.getByRole("main").getByRole("button", { name: "Start voice activity detection" });
const listening = (page: Page) => page.getByRole("group", { name: "Listening" });
const setup = (page: Page) => page.getByRole("dialog", { name: "How should Kaiba hear you?" });

test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": `${testId}-${repeatEachIndex}-${retry}` });
});

/** No provider of the chat can turn speech into text. */
const withoutProvider = (page: Page) =>
  patchJson<object>(page, "/api/ai/settings", (settings) => ({ ...settings, capabilities: {} }));
/** Tracks that are still open, which is what the browser shows as a red dot. */
const noteTracks = (page: Page) =>
  page.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const tracks: MediaStreamTrack[] = [];
    const replacement = async (constraints?: MediaStreamConstraints) => {
      const stream = await open(constraints);
      tracks.push(...stream.getTracks());
      return stream;
    };
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: replacement });
    Object.assign(window, { openTracks: () => tracks.filter(({ readyState }) => readyState === "live").length });
  });
const openTracks = (page: Page) =>
  page.evaluate(() => (window as unknown as { openTracks: () => number }).openTracks());
/** The browser asks for the permission until `allowMicrophone`. */
const holdMicrophone = (page: Page) =>
  page.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const allowed = Promise.withResolvers<void>();
    const replacement = (constraints?: MediaStreamConstraints) => allowed.promise.then(() => open(constraints));
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: replacement });
    Object.assign(window, { allowMicrophone: allowed.resolve });
  });
/** Another page without a reload. */
const go = (page: Page, path: string) =>
  page.evaluate((path) => {
    history.pushState(null, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);

test.describe("in the chat with an agent", () => {
  test.beforeEach(async ({ page }) => {
    await fakeMicrophone(page);
    await noteTracks(page);
  });

  test("push-to-talk goes on where the draft ends, and sends nothing", async ({ page }, testInfo) => {
    await page.goto(NODE_CHAT);
    await field(page).fill("Please rebase.");
    await talk(page).click();
    await expect(page.getByRole("group", { name: "Voice recording" })).toBeVisible();
    // A recording of no length would have nothing to transcribe.
    await page.waitForTimeout(500);
    await shot(page, testInfo, "chat-recording");
    await page.getByRole("button", { name: "Stop recording" }).click();
    await expect(field(page)).toHaveValue("Please rebase. Spoken words");
    await expect.poll(() => openTracks(page)).toBe(0);
  });

  test("a recording can be thrown away", async ({ page }) => {
    await page.goto(NODE_CHAT);
    await talk(page).click();
    await page.getByRole("group", { name: "Voice recording" }).getByRole("button", { name: "Cancel" }).click();
    await expect(talk(page)).toBeVisible();
    await expect.poll(() => openTracks(page)).toBe(0);
    await expect(field(page)).toHaveValue("");
  });

  test("listening shows, fills the draft without sending it, and ends with the page", async ({ page }, testInfo) => {
    let posts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/messages")) posts++;
    });
    await page.goto(NODE_CHAT);
    expect(await openTracks(page)).toBe(0);
    await listen(page).click();
    await expect(listening(page)).toContainText("goes into your draft");
    await expect(page.locator(".composer")).not.toHaveAttribute("data-voice", "off");
    await shot(page, testInfo, "chat-listening");
    await expect(field(page)).toHaveValue("Spoken words", { timeout: 15_000 });
    await expect(listening(page)).toBeVisible();
    expect(posts).toBe(0);
    expect(await openTracks(page)).toBe(1);

    // Another agent must not get what was meant for this one.
    await go(page, OTHER_CHAT);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Add a transactional note store");
    await expect(listening(page)).toHaveCount(0);
    await expect.poll(() => openTracks(page)).toBe(0);
    await go(page, NODE_CHAT);
    await expect(field(page)).toHaveValue("Spoken words");
    await expect(listening(page)).toHaveCount(0);
  });

  test("what listens is loaded when somebody wants to listen, and not before", async ({ page }) => {
    // The page reports no request for a worklet, so this notes what it asks for.
    await page.addInitScript(() => {
      const load = AudioWorklet.prototype.addModule;
      AudioWorklet.prototype.addModule = function (url, options) {
        document.documentElement.dataset.worklet = new URL(url, location.href).pathname;
        return load.call(this, url, options);
      };
    });
    await page.goto(NODE_CHAT);
    await expect(listen(page)).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("data-worklet");
    await listen(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-worklet", /^\/assets\/vad-worklet-.+\.js$/);
    await expect(field(page)).toHaveValue("Spoken words", { timeout: 15_000 });
  });

  test("leaving the chat gives up a microphone that is still to come", async ({ page }) => {
    await holdMicrophone(page);
    await page.goto(NODE_CHAT);
    await talk(page).click();
    await expect(page.getByRole("group", { name: "Starting" })).toBeVisible();
    await go(page, "/world");
    await page.evaluate(() => (window as unknown as { allowMicrophone: () => void }).allowMicrophone());
    // Long enough for a recorder to start.
    await page.waitForTimeout(500);
    expect(await openTracks(page)).toBe(0);
  });

  test("the shortcut is for the composer on the page", async ({ page }) => {
    await page.goto(NODE_CHAT);
    await expect(field(page)).toBeVisible();
    await expect(listen(page)).toBeVisible();
    await page.keyboard.press("Alt+v");
    await expect(listening(page)).toContainText("goes into your draft");
    await page.keyboard.press("Alt+v");
    await expect(listening(page)).toHaveCount(0);
  });
});

test.describe("a chat that nobody sees", () => {
  const CANVAS = `/epics/${EPIC}/canvas`;
  const inspector = (page: Page) => page.locator(".inspector[data-open]");
  const inInspector = (page: Page, name: string) => inspector(page).getByRole("button", { name, exact: true });
  const START = "Start voice activity detection";

  test("has no microphone: another view, a closed inspector, another page", async ({ page }) => {
    await fakeMicrophone(page, []);
    await noteTracks(page);
    await page.goto(`${CANVAS}?node=issue:43`);
    await inspector(page).locator(".node-chat").click();
    await inInspector(page, START).click();
    await expect.poll(() => openTracks(page)).toBe(1);
    await inspector(page).getByRole("button", { name: /^Back to/ }).click();
    await expect.poll(() => openTracks(page)).toBe(0);

    await inspector(page).locator(".node-chat").click();
    await inInspector(page, "Start voice input").click();
    await expect.poll(() => openTracks(page)).toBe(1);
    await inspector(page).getByRole("button", { name: /^Close/ }).click();
    await expect.poll(() => openTracks(page)).toBe(0);

    await go(page, NODE_CHAT);
    await expect(field(page)).toBeVisible();
    await listen(page).click();
    await expect.poll(() => openTracks(page)).toBe(1);
    await go(page, "/world");
    await expect.poll(() => openTracks(page)).toBe(0);
  });

  test("the shortcut has nobody to listen for without a composer", async ({ page }) => {
    await fakeMicrophone(page, []);
    await noteTracks(page);
    await page.goto("/world");
    await expect(page.getByRole("heading", { level: 1, name: "World" })).toBeVisible();
    await page.keyboard.press("Alt+v");
    await page.waitForTimeout(500);
    expect(await openTracks(page)).toBe(0);

    // Who may not write has no composer.
    await page.route("**/api/access", (route) => route.fulfill({ json: { can_write: false, via: "tailnet", reason: "No" } }));
    await page.goto(NODE_CHAT);
    await expect(page.getByTestId("no-access")).toBeVisible();
    await page.keyboard.press("Alt+v");
    await page.waitForTimeout(500);
    expect(await openTracks(page)).toBe(0);
    await expect(setup(page)).toHaveCount(0);
  });

  test("a start that waited for the settings is over when the chat was left", async ({ page }) => {
    await fakeMicrophone(page, []);
    await noteTracks(page);
    const held = Promise.withResolvers<void>();
    await page.route("**/api/ai/settings", async (route) => {
      await held.promise;
      await route.continue();
    });
    await page.goto(NODE_CHAT);
    await talk(page).click();
    await go(page, OTHER_CHAT);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Add a transactional note store");
    const answered = page.waitForResponse("**/api/ai/settings");
    held.resolve();
    await answered;
    await page.waitForTimeout(500);
    expect(await openTracks(page)).toBe(0);
    await expect(page.getByRole("group", { name: "Voice recording" })).toHaveCount(0);
  });

  test("a provider comes before the browser, also right after a reload", async ({ page }) => {
    await fakeMicrophone(page);
    await fakeSpeech(page);
    await page.addInitScript(() => localStorage.setItem("kaiba:chat:browser-speech", "yes"));
    await page.route("**/api/ai/settings", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.continue();
    });
    const sound = page.waitForRequest("**/api/chat/transcribe");
    await page.goto(NODE_CHAT);
    await listen(page).click();
    await sound;
    expect(await speechStarts(page)).toBe(0);
  });

  test("new words go to the next composer, and those on their way to the one before", async ({ page }) => {
    await fakeMicrophone(page);
    await noteTracks(page);
    const held = Promise.withResolvers<void>();
    let sounds = 0;
    await page.route("**/api/chat/transcribe", async (route) => {
      const text = ++sounds === 1 ? "For the first" : "For the second";
      const response = await route.fetch();
      if (text === "For the first") await held.promise;
      await route.fulfill({ response, json: { ...(await response.json()), text } });
    });
    await page.goto(NODE_CHAT);
    const first = page.waitForRequest("**/api/chat/transcribe");
    await listen(page).click();
    await first;
    await go(page, OTHER_CHAT);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Add a transactional note store");
    await listen(page).click();
    // The microphone is closed until the words for the one before are there, and the page says so.
    await expect(page.getByRole("group", { name: "Starting" })).toContainText("the microphone is still off");
    await expect.poll(() => openTracks(page)).toBe(0);
    await expect(field(page)).toHaveValue("");
    held.resolve();
    await expect(field(page)).toHaveValue("For the second", { timeout: 15_000 });
    await go(page, NODE_CHAT);
    await expect(field(page)).toHaveValue("For the first");
  });

  test("the last sentence still arrives when the user stops to listen", async ({ page }) => {
    await fakeMicrophone(page);
    await noteTracks(page);
    await page.goto(NODE_CHAT);
    await listen(page).click();
    await expect(listening(page)).toContainText("Hearing you");
    await page.getByRole("button", { name: /stop voice activity detection/i }).click();
    await expect.poll(() => openTracks(page)).toBe(0);
    await expect(field(page)).toHaveValue("Spoken words");
    await expect(listening(page)).toHaveCount(0);
    await expect(talk(page)).toBeVisible();
  });

  test("the last sentence also arrives while the one before is still on its way", async ({ page }) => {
    await fakeMicrophone(page, [1, 3]);
    await noteTracks(page);
    const held = Promise.withResolvers<void>();
    let sounds = 0;
    await page.route("**/api/chat/transcribe", async (route) => {
      const text = ++sounds === 1 ? "One." : "Two.";
      const response = await route.fetch();
      if (text === "One.") await held.promise;
      await route.fulfill({ response, json: { ...(await response.json()), text } });
    });
    await page.goto(NODE_CHAT);
    const first = page.waitForRequest("**/api/chat/transcribe");
    await listen(page).click();
    await first;
    await page.getByRole("button", { name: "Hearing you, stop voice activity detection" }).click();
    await expect(page.getByText("Writing it down")).toBeVisible();
    await expect.poll(() => openTracks(page)).toBe(0);
    held.resolve();
    await expect(field(page)).toHaveValue("One. Two.");
    await expect(page.getByText("Writing it down")).toHaveCount(0);
  });

  test("words that take too long can be given up", async ({ page }) => {
    await fakeMicrophone(page);
    await page.route("**/api/chat/transcribe", () => {});
    await page.goto(NODE_CHAT);
    await talk(page).click();
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Stop recording" }).click();
    await page.getByRole("group", { name: "Voice recording" }).getByRole("button", { name: "Cancel" }).click();
    await talk(page).click();
    await expect(page.getByRole("button", { name: "Stop recording" })).toBeVisible();
  });

  test("another click while the browser asks for the microphone takes the start back", async ({ page }) => {
    await fakeMicrophone(page);
    await noteTracks(page);
    await holdMicrophone(page);
    await page.goto(NODE_CHAT);
    await talk(page).click();
    await page.getByRole("button", { name: "Cancel voice input" }).click();
    await expect(page.getByRole("group", { name: "Starting" })).toHaveCount(0);
    // The one after that waits for the answer to the first question, and then records.
    await talk(page).click();
    await expect(page.getByRole("group", { name: "Starting" })).toBeVisible();
    await page.evaluate(() => (window as unknown as { allowMicrophone: () => void }).allowMicrophone());
    await expect(page.getByRole("button", { name: "Stop recording" })).toBeVisible();
    expect(await openTracks(page)).toBe(1);
  });

  test("a start that takes long can be taken back", async ({ page }) => {
    await fakeMicrophone(page);
    await noteTracks(page);
    const held = Promise.withResolvers<void>();
    await page.route("**/api/ai/settings", async (route) => {
      await held.promise;
      await route.continue();
    });
    await page.goto(NODE_CHAT);
    await listen(page).click();
    await expect(page.getByRole("group", { name: "Starting" })).toBeVisible();
    await listen(page).click();
    await expect(page.getByRole("group", { name: "Starting" })).toHaveCount(0);
    const answered = page.waitForResponse("**/api/ai/settings");
    held.resolve();
    await answered;
    await page.waitForTimeout(500);
    expect(await openTracks(page)).toBe(0);
  });

  test.describe("with the speech of the browser", () => {
    test.beforeEach(async ({ page }) => {
      await fakeSpeech(page);
      await page.addInitScript(() => localStorage.setItem("kaiba:chat:speech", "browser"));
    });

    test("a sentence ends where it began", async ({ page }) => {
      await page.goto(NODE_CHAT);
      await listen(page).click();
      await expect.poll(() => speechStarts(page)).toBe(1);
      await understand(page, "please rebase", false);
      await go(page, OTHER_CHAT);
      await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Add a transactional note store");
      await expect(listening(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue("");
      await go(page, NODE_CHAT);
      await expect(field(page)).toHaveValue("please rebase");
    });

    test("ends with a message when it fails, but not when it is quiet", async ({ page }) => {
      await page.goto(NODE_CHAT);
      await listen(page).click();
      await speech(page, "onerror", { error: "no-speech" });
      // It listens again by itself.
      await expect.poll(() => speechStarts(page)).toBe(2);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(listening(page)).toBeVisible();

      await speech(page, "onerror", { error: "network" });
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(listening(page)).toHaveCount(0);
    });

    test("push-to-talk writes every sentence once", async ({ page }) => {
      await page.goto(NODE_CHAT);
      await talk(page).click();
      await expect.poll(() => speechStarts(page)).toBe(1);
      await understand(page, "please rebase", true);
      await understand(page, "then run", false, ["please rebase"]);
      await understand(page, "then run the tests", true, ["please rebase"]);
      await expect(field(page)).toHaveValue("please rebase then run the tests");
      await page.getByRole("button", { name: "Stop recording" }).click();
      await expect(talk(page)).toBeVisible();
      await expect(field(page)).toHaveValue("please rebase then run the tests");
    });

  });
});

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("the assistant", () => {
  test("a sentence never moves into another conversation", async ({ page }) => {
    await allowSpeech(page);
    const assistant = page.getByRole("textbox", { name: "Message", exact: true });
    await page.goto("/chat");
    await expect(assistant).toBeEnabled();
    await assistant.fill("the first chat");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText('You said "the first chat"')).toBeVisible();
    await listen(page).click();
    await expect.poll(() => speechStarts(page)).toBe(1);
    await understand(page, "for the first chat", true);
    await page.getByRole("button", { name: /^(Start a new|New) chat$/ }).click();
    await expect(listening(page)).toHaveCount(0);
    await expect(assistant).toHaveValue("for the first chat");
    await page.waitForTimeout(1_500);
    await expect(page.getByText("You said")).toHaveCount(0);
  });
});

test.describe("a microphone that does not work", () => {
  for (const [name, text] of [
    ["NotAllowedError", "The microphone is blocked."],
    ["NotFoundError", "There is no microphone."],
  ] as const) {
    test(`says so: ${name}`, async ({ page }) => {
      await brokenMicrophone(page, name);
      await page.goto(NODE_CHAT);
      for (const button of [talk(page), listen(page)]) {
        await button.click();
        await expect(page.getByRole("alert").filter({ hasText: text })).toBeVisible();
        await expect(button).toBeVisible();
        await page.getByRole("button", { name: "Dismiss" }).click();
      }
      await expect(page.getByRole("alert").filter({ hasText: text })).toHaveCount(0);
    });
  }
});

test.describe("without a provider", () => {
  test.use({ allowedProblems: [/net::ERR_FAILED/] });
  test.beforeEach(async ({ page }) => {
    await fakeMicrophone(page);
    await withoutProvider(page);
  });

  test("Kaiba asks before it loads a model, and nothing leaves before that", async ({ page }, testInfo) => {
    const foreign: string[] = [];
    await page.route(/huggingface\.co|hf\.co/, (route) => {
      foreign.push(route.request().url());
      return route.abort();
    });
    await page.goto(NODE_CHAT);
    await talk(page).click();
    await expect(setup(page)).toBeVisible();
    const load = setup(page).getByRole("button", { name: /^Download \d+ MB$/ });
    await expect(load).toBeVisible();
    await shot(page, testInfo, "voice-setup");
    expect(foreign).toEqual([]);
    await load.click();
    await expect(setup(page).getByRole("alert")).toContainText("huggingface.co does not answer.");
    expect(foreign.length).toBeGreaterThan(0);
    await expect(load).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(setup(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("");
  });

  test("after the download, what was wanted goes on, and Kaiba gets no sound", async ({ page }) => {
    // The build for the tests has words instead of a model, so its files can be anything.
    await page.route(/huggingface\.co/, (route) =>
      route.fulfill({ body: "model", headers: { "access-control-allow-origin": "*" } }),
    );
    let sounds = 0;
    await page.route("**/api/chat/transcribe", (route) => {
      sounds++;
      return route.abort();
    });
    await page.goto(NODE_CHAT);
    for (const isReload of [false, true]) {
      if (isReload) await page.reload();
      await talk(page).click();
      // The model stays, so there is no second question.
      if (!isReload) await setup(page).getByRole("button", { name: /^Download/ }).click();
      await expect(page.getByRole("group", { name: "Voice recording" })).toBeVisible();
      await expect(setup(page)).toHaveCount(0);
      await page.waitForTimeout(500);
      await page.getByRole("button", { name: "Stop recording" }).click();
      await expect(field(page)).toHaveValue("Words of this device");
    }
    expect(sounds).toBe(0);
  });
});
