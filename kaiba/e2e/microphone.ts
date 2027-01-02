import type { Page } from "@playwright/test";
import { expect } from "./problems.ts";

/** A microphone that is quiet, and hears a sound for one second at each of these seconds. */
export const fakeMicrophone = (page: Page, sounds: readonly number[] = [1]) =>
  page.addInitScript((sounds) => {
    const open = () => {
      const context = new AudioContext();
      const target = context.createMediaStreamDestination();
      const tone = new OscillatorNode(context, { frequency: 220 });
      const volume = new GainNode(context, { gain: 0.001 });
      for (const at of sounds) {
        volume.gain.setValueAtTime(0.5, context.currentTime + at);
        volume.gain.setValueAtTime(0.001, context.currentTime + at + 1);
      }
      tone.connect(volume).connect(target);
      tone.start();
      return Promise.resolve(target.stream);
    };
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: open, configurable: true });
  }, sounds);

/** Speech recognition of a browser that a test drives with `speech`. */
export const fakeSpeech = (page: Page) =>
  page.addInitScript(() => {
    let latest: Record<string, ((event: unknown) => void) | null> = {};
    let starts = 0;
    let last: { isFinal: boolean }[] | undefined;
    class Recognition {
      start() {
        latest = this as unknown as typeof latest;
        last = undefined;
        starts++;
      }
      /** As Chrome does it: what it has understood so far is final then. */
      stop() {
        if (last) latest.onresult?.({ results: last.map((result) => ({ ...result, isFinal: true })) });
        last = undefined;
        latest.onend?.({});
      }
      abort() {}
    }
    Object.assign(window, {
      SpeechRecognition: Recognition,
      webkitSpeechRecognition: Recognition,
      speech(name: string, detail: object) {
        if (name === "onresult") last = (detail as { results: typeof last }).results;
        latest[name]?.(detail);
      },
      speechStarts: () => starts,
    });
  });
/** Sends an event to the latest recognition. */
export const speech = (page: Page, name: string, detail: object) =>
  page.evaluate(([name, detail]) => {
    (window as unknown as { speech: (name: string, detail: object) => void }).speech(name, detail);
  }, [name, detail] as const);
export const speechStarts = (page: Page) =>
  page.evaluate(() => (window as unknown as { speechStarts: () => number }).speechStarts());
/** The browser has understood `words`, for now or for good. It always sends all that it has. */
export const understand = (page: Page, words: string, isFinal: boolean, before: readonly string[] = []) =>
  speech(page, "onresult", {
    results: [...before.map((text) => [text, true] as const), [words, isFinal] as const].map(([transcript, isFinal]) => ({
      isFinal,
      0: { transcript },
      length: 1,
    })),
  });

/** The browser refuses the microphone, or finds none. */
export const brokenMicrophone = (page: Page, name: "NotAllowedError" | "NotFoundError") =>
  page.addInitScript((name) => {
    const open = () => Promise.reject(new DOMException("No", name));
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: open, configurable: true });
  }, name);

/** For `speakToAssistant`: the button that listens on every page, and a browser that understands what a test says. */
export async function allowSpeech(page: Page): Promise<void> {
  await fakeSpeech(page);
  await page.addInitScript(() => {
    localStorage.setItem("kaiba:chat:listen", "on");
    localStorage.setItem("kaiba:chat:speech", "browser");
  });
}
export const listenButton = (page: Page) => page.locator("[data-floating-vad-button]");
/** Says `words` on a page that is no chat. The answer opens next to that page, and the microphone is off again. */
export async function speakToAssistant(page: Page, words: string): Promise<void> {
  await listenButton(page).click();
  await expect(listenButton(page)).toHaveAttribute("aria-pressed", "true");
  await understand(page, words, true);
  await expect(page.getByText(`You said "${words}"`)).toBeVisible({ timeout: 15_000 });
  const assistant = page.locator(".chat-sidebar");
  await assistant.getByRole("button", { name: "Stop voice activity detection" }).click();
  await expect(assistant.getByRole("button", { name: "Start voice activity detection" })).toBeVisible();
  await assistant.getByRole("textbox", { name: "Message", exact: true }).focus();
}
