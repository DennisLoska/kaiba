import { PROVIDER_LABELS } from "../inspector/session-model.ts";
import type { AgentSession, SendSupport } from "../../shared/sessions.ts";

export type NoticeAction = "retry" | "agree" | "show-other";
export interface Notice {
  text: string;
  tone: "info" | "warn";
  action?: { id: NoticeAction; label: string };
}

/** The one line above the log. What keeps the user from sending comes first. */
export function noticeOf(facts: {
  hasFailed: boolean;
  needsConsent: boolean;
  support: SendSupport;
  isReplay: boolean;
  hasLeft: boolean;
  /** Another session of the node that is in use. */
  other: Pick<AgentSession, "provider"> | undefined;
}): Notice | undefined {
  const { support, other } = facts;
  const show = { id: "show-other", label: "Show it" } as const;
  if (facts.hasFailed) {
    return {
      text: "The sessions could not be loaded.",
      tone: "warn",
      action: { id: "retry", label: "Try again" },
    };
  }
  if (facts.needsConsent) {
    return {
      text: "This session only mentions the node.",
      tone: "warn",
      action: { id: "agree", label: "Use this agent" },
    };
  }
  if (support.sendMode === "unsupported") {
    return { text: support.sendReason ?? "This session takes no messages", tone: "warn" };
  }
  if (facts.hasLeft) {
    const text = "This session is no longer listed for this node.";
    return other ? { text: `${text} Another one is in use.`, tone: "info", action: show } : { text, tone: "info" };
  }
  if (other) {
    return {
      text: `Another session of this node is in use: ${PROVIDER_LABELS[other.provider]}.`,
      tone: "info",
      action: show,
    };
  }
  if (facts.isReplay) return { text: "This is live. The canvas shows an earlier moment.", tone: "info" };
  return undefined;
}
