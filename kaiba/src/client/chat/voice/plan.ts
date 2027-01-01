import type { VoiceMode } from "@pelen/kit/ui";

/** Who turns speech into text. `auto` takes the first one that is there. */
export const SPEECH_CHOICES = ["auto", "provider", "local", "browser"] as const;
export type SpeechChoice = (typeof SPEECH_CHOICES)[number];

/** What is known about the chosen model of this device. */
export type ModelState = "unknown" | "missing" | "installed" | "impossible";

export interface VoiceFacts {
  choice: SpeechChoice;
  /** Without HTTPS, a browser gives a page none. */
  hasMicrophone: boolean;
  /** Whether a provider of the chat can do it. */
  canTranscribe: boolean;
  model: ModelState;
  hasBrowserSpeech: boolean;
  /** The user knows that the browser can send what they say to its vendor. */
  hasConsent: boolean;
}

export type VoicePlan =
  | { kind: "ready"; mode: VoiceMode }
  /** The user has to choose first. Both can be offered. */
  | { kind: "setup"; local: boolean; browser: boolean }
  | { kind: "off"; reason: string };

export const NO_MICROPHONE = "The browser gives a page the microphone only over HTTPS or on localhost.";
const NO_MODEL = "This browser cannot run a speech model. Choose another way in the settings.";
const NOTHING_THERE = "This browser cannot turn speech into text, and no provider of the chat can do it.";

/**
 * How a click on a microphone goes on. The order is: a provider, the model on this device, and the
 * browser. Nothing is downloaded and nothing goes to the vendor of the browser before the user says so.
 */
export function voicePlan(facts: VoiceFacts): VoicePlan {
  if (!facts.hasMicrophone) return { kind: "off", reason: NO_MICROPHONE };
  const canUse: Record<VoiceMode, boolean> = {
    provider: facts.canTranscribe,
    local: facts.model === "installed",
    browser: facts.hasBrowserSpeech && facts.hasConsent,
  };
  if (facts.choice !== "auto" && canUse[facts.choice]) return { kind: "ready", mode: facts.choice };
  const offersModel = facts.model === "missing" || facts.model === "unknown";
  // Who wants it on this device must not send it elsewhere.
  if (facts.choice === "local") {
    return offersModel ? { kind: "setup", local: true, browser: false } : { kind: "off", reason: NO_MODEL };
  }
  // Who wants a provider has not chosen the vendor of the browser, also when they agreed to it before.
  const order = facts.choice === "provider" ? (["local"] as const) : (["provider", "local", "browser"] as const);
  const mode = order.find((each) => canUse[each]);
  if (mode) return { kind: "ready", mode };
  if (!offersModel && !facts.hasBrowserSpeech) return { kind: "off", reason: NOTHING_THERE };
  return { kind: "setup", local: offersModel, browser: facts.hasBrowserSpeech };
}

/** Why no words came, for somebody who can do something about it. */
export function voiceProblem(message: string, cause: unknown): string {
  switch (codeOf(cause)) {
    case "NotAllowedError":
    case "not-allowed":
    case "service-not-allowed":
      return "The microphone is blocked. Allow it for this page in the browser, then try again.";
    case "NotFoundError":
    case "audio-capture":
      return "There is no microphone. Connect one, then try again.";
    case "NotReadableError":
      return "Another program uses the microphone.";
    case "SecurityError":
      return NO_MICROPHONE;
    case "network":
      return "The speech service of the browser does not answer.";
    default:
      return message;
  }
}

/** The name of an error, or the word that the speech recognition of a browser uses. */
function codeOf(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  if ("error" in cause && typeof cause.error === "string") return cause.error;
  return "name" in cause && typeof cause.name === "string" ? cause.name : undefined;
}
