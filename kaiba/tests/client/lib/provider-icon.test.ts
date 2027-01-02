import { describe, expect, test } from "bun:test";
import { PROVIDER_LABELS } from "../../../src/client/inspector/session-model.ts";
import { providerInfo } from "../../../src/client/lib/provider-icon-model.ts";

describe("providerInfo", () => {
  test("every provider that Kaiba names has a logo and the same name", () => {
    for (const [id, name] of Object.entries(PROVIDER_LABELS)) {
      expect(providerInfo(id)).toMatchObject({ name, initials: null });
      expect(providerInfo(id).logo).not.toBeNull();
    }
  });

  test("maps the further providers to their own logo", () => {
    expect(providerInfo("claudeAgent").logo).toBe("claude");
    expect(providerInfo("cursor")).toEqual({ logo: "cursor", name: "Cursor", initials: null });
    expect(providerInfo("gemini")).toEqual({ logo: "gemini", name: "Gemini", initials: null });
    expect(providerInfo("openai")).toEqual({ logo: "openai", name: "OpenAI", initials: null });
  });

  test("knows the other ways a ledger writes a provider", () => {
    expect(providerInfo("claude").logo).toBe("claude");
    expect(providerInfo("claude-code").logo).toBe("claude");
    expect(providerInfo("Anthropic").logo).toBe("claude");
    expect(providerInfo("agy").logo).toBe("antigravity");
    expect(providerInfo("opencode-go").logo).toBe("opencode");
    expect(providerInfo("T3 Code").logo).toBe("t3code");
  });

  test("an unknown provider gets initials and keeps its name", () => {
    expect(providerInfo("open-router")).toEqual({ logo: null, name: "open-router", initials: "OR" });
    expect(providerInfo("lmstudio")).toEqual({ logo: null, name: "lmstudio", initials: "L" });
    expect(providerInfo("  ")).toEqual({ logo: null, name: "Unknown provider", initials: "?" });
  });

  test("a name of an object is an unknown provider", () => {
    expect(providerInfo("constructor").logo).toBeNull();
    expect(providerInfo("__proto__").logo).toBeNull();
  });
});
