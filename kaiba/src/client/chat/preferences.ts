import { createChatSettings } from "@pelen/kit/ui";
import { createRoot, createSignal } from "solid-js";
import { browserStore } from "../canvas/storage.ts";
import { SPEECH_CHOICES, type SpeechChoice } from "./voice/plan.ts";

const CHOICE_KEY = "kaiba:chat:speech";
const CONSENT_KEY = "kaiba:chat:browser-speech";
/** Where Kaiba kept the button for listening before kit 0.16.0. */
const LISTEN_KEY = "kaiba:chat:listen";
const SETTINGS_KEY = "kaiba:chat:settings";
const ON_DEVICE_KEY = "kaiba:chat:speech-on-device";
const MODEL_KEY = "kaiba:chat:speech-model";
const LANGUAGE_KEY = "kaiba:chat:speech-language";
const AUTO_SEND_KEY = "kaiba:chat:auto-send";
const SENSITIVITY_KEY = "kaiba:chat:sensitivity";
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

// One of each for the whole page, because the chats and the settings show the same ones.
const [speechChoice, setChoice] = createSignal<SpeechChoice>(
  SPEECH_CHOICES.find((choice) => choice === read(CHOICE_KEY)) ?? "auto",
);
// Who chose the browser in the settings has read there what it does with their words.
const [hasConsent, setConsent] = createSignal(read(CONSENT_KEY) === "yes" || speechChoice() === "browser");
const [sendsByItself, setAutoSend] = createSignal(read(AUTO_SEND_KEY) === "on");
const [speechModel, setModel] = createSignal(read(MODEL_KEY));
const [speechLanguage, setLanguage] = createSignal(read(LANGUAGE_KEY) ?? navigator.language);
const [isSpeechOnDevice, setOnDevice] = createSignal(read(ON_DEVICE_KEY) === "on");
const savedSensitivity = Number(read(SENSITIVITY_KEY) ?? Number.NaN);
const [sensitivity, setLevel] = createSignal(savedSensitivity >= 0 && savedSensitivity <= 1 ? savedSensitivity : 0.5);

/**
 * Speech to text, and listening with its button and shortcut. Every composer can listen unless somebody
 * turns it off. The button on the other pages is there only for who wants it.
 */
export const chatSettings = createRoot(() => {
  const isNew = read(SETTINGS_KEY) === undefined;
  const settings = createChatSettings({
    storageKey: SETTINGS_KEY,
    defaults: { vadEnabled: true, showFloatingVadButton: false },
  });
  if (isNew && read(LISTEN_KEY) === "on") settings.setShowFloatingVadButton(true);
  return settings;
});

export const canDictate = (): boolean => chatSettings.sttEnabled();
export const canHandsFree = (): boolean => canDictate() && chatSettings.vadEnabled();
/** Whether every page has a button for listening. It still waits for a click before it does. */
export const canListen = (): boolean => canHandsFree() && chatSettings.showFloatingVadButton();

export { hasConsent, isSpeechOnDevice, sendsByItself, sensitivity, speechChoice, speechLanguage, speechModel };

export function setSpeechChoice(choice: SpeechChoice): void {
  if (choice === "browser") allowBrowserSpeech();
  setChoice(choice);
  write(CHOICE_KEY, choice);
}

/** The browser can send what somebody says to its vendor, so that takes a click that says so. */
export function allowBrowserSpeech(): void {
  setConsent(true);
  write(CONSENT_KEY, "yes");
}

/** Whether a message that the assistant has prepared goes to its agent after a few seconds without a click. */
export function setSendsByItself(on: boolean): void {
  setAutoSend(on);
  write(AUTO_SEND_KEY, on ? "on" : "off");
}

export function setSpeechModel(id: string): void {
  setModel(id);
  write(MODEL_KEY, id);
}

/** The model on this device and the browser have to know it. A provider finds out by itself. */
export function setSpeechLanguage(tag: string): void {
  setLanguage(tag);
  write(LANGUAGE_KEY, tag);
}

/** From 0, which hears only loud speech, to 1, which also hears whispers. */
export function setSensitivity(value: number): void {
  setLevel(value);
  write(SENSITIVITY_KEY, String(value));
}

/** Whether the speech recognition of the browser must stay on this device. */
export function setSpeechOnDevice(on: boolean): void {
  setOnDevice(on);
  write(ON_DEVICE_KEY, on ? "on" : "off");
}
