import { PROVIDER_LABELS } from "../inspector/session-model.ts";
import type { SessionProvider } from "../../shared/sessions.ts";
import { projectInitials } from "./project-icon-model.ts";

export type ProviderLogo = "antigravity" | "claude" | "codex" | "cursor" | "gemini" | "openai" | "opencode" | "t3code";

export interface ProviderInfo {
  /** Null for a provider without a logo, which has initials instead. */
  readonly logo: ProviderLogo | null;
  readonly name: string;
  readonly initials: string | null;
}

/** A new provider of a session does not type check without a logo. */
const SESSION_LOGOS: Record<SessionProvider, ProviderLogo> = {
  antigravity: "antigravity",
  claudeAgent: "claude",
  codex: "codex",
  opencode: "opencode",
  t3code: "t3code",
};

const OTHERS: Readonly<Record<string, string>> = { cursor: "Cursor", gemini: "Gemini", openai: "OpenAI" };

/** The ways a hand written ledger or a CLI name one, in lower case. */
const ALIASES: Readonly<Record<string, string>> = {
  agy: "antigravity",
  anthropic: "claude",
  claude: "claude",
  "claude-code": "claudeAgent",
  claudeagent: "claudeAgent",
  "opencode-go": "opencode",
  t3: "t3code",
  "t3 code": "t3code",
  "t3-code": "t3code",
};

/** What to show for a provider ID. */
export function providerInfo(provider: string): ProviderInfo {
  const given = provider.trim();
  const lower = given.toLowerCase();
  const id = Object.hasOwn(ALIASES, lower) ? ALIASES[lower]! : lower;
  if (Object.hasOwn(SESSION_LOGOS, id)) {
    const known = id as SessionProvider;
    return { logo: SESSION_LOGOS[known], name: PROVIDER_LABELS[known], initials: null };
  }
  if (id === "claude") return { logo: "claude", name: "Claude", initials: null };
  if (Object.hasOwn(OTHERS, id)) return { logo: id as ProviderLogo, name: OTHERS[id]!, initials: null };
  // The initials of the whole ID, as there is no owner in it.
  return { logo: null, name: given || "Unknown provider", initials: projectInitials(given.replaceAll("/", " ")) };
}
