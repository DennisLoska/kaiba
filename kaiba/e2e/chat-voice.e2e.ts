import type { Page } from "@playwright/test";
import { brokenMicrophone, fakeMicrophone } from "./microphone.ts";
import { patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

// Speech in the chats with agents, and the ways without a provider. The assistant has its own in chat.e2e.ts.

const EPIC = "example-app-42";
const NODE_CHAT = `/chat/${EPIC}/issue:43`;
const OTHER_CHAT = `/chat/${EPIC}/issue:44`;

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
  patchJson<object>(page, "/api/ai/settings", (settings) => ({ ...settings, voiceSettings: undefined }));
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
  // The dialog looks for a graphics processor, and Chromium warns where there is none.
  test.use({ allowedProblems: [/No available adapters|net::ERR_FAILED/] });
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
