import { createSignal } from "solid-js";
import { browserStore } from "../canvas/storage.ts";

/** What turns speech into text: a provider through Kaiba, or the browser with the service of its vendor. */
export type SpeechMode = "provider" | "browser";

const MODE_KEY = "kaiba:chat:speech";
const LISTEN_KEY = "kaiba:chat:listen";
const store = browserStore();

const read = (key: string) => {
  try {
    return store?.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
};
const write = (key: string, value: string) => {
  try {
    store?.setItem(key, value);
  } catch {
    // A full storage only costs the memory of this setting.
  }
};

// One of each for the whole page, because the chat and the settings show the same ones.
// The browser can send speech to its vendor, so that is only ever a choice of the user.
const [speechMode, setMode] = createSignal<SpeechMode>(read(MODE_KEY) === "browser" ? "browser" : "provider");
const [canListen, setListen] = createSignal(read(LISTEN_KEY) === "on");

export { canListen, speechMode };

export function setSpeechMode(mode: SpeechMode): void {
  setMode(mode);
  write(MODE_KEY, mode);
}

/** Whether the chat offers to listen all the time. It still waits for a click before it does. */
export function setCanListen(on: boolean): void {
  setListen(on);
  write(LISTEN_KEY, on ? "on" : "off");
}
