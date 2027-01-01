import { Alert, AlertDescription, AlertTitle, Button } from "@pelen/kit/ui";
import KeyRound from "lucide-solid/icons/key-round";
import Lock from "lucide-solid/icons/lock";
import { For, Match, Switch } from "solid-js";
import { LoadAlert } from "../ui.tsx";
import type { Access } from "./access.ts";

const KEYS = [
  ["KAIBA_ANTHROPIC_API_KEY", "Anthropic"],
  ["KAIBA_OPENAI_API_KEY", "OpenAI, also for voice"],
  ["KAIBA_GEMINI_API_KEY", "Google Gemini, also for voice"],
  ["KAIBA_OPENCODE_GO_API_KEY", "OpenCode Go"],
] as const;
const ENV_FILE = "~/.config/kaiba/kaiba.env";

/** What is missing before the chat works, and what to do about it. Nothing while it works. */
export function AccessNotice(props: { access: Access; onRetry: () => void; class?: string }) {
  const failed = () => (props.access.kind === "error" ? props.access : undefined);
  const refused = () => (props.access.kind === "no-access" ? props.access : undefined);
  return (
    <Switch>
      <Match when={props.access.kind === "setup"}>
        <Alert class={props.class}>
          <KeyRound class="size-4" aria-hidden="true" />
          <AlertTitle>The chat needs a key</AlertTitle>
          <AlertDescription class="space-y-3">
            <p>
              Add at least one of these to <Code>{ENV_FILE}</Code> and restart Kaiba:
            </p>
            <ul class="space-y-1.5">
              <For each={KEYS}>
                {([name, provider]) => (
                  <li>
                    <Code>{name}</Code> <span class="text-muted-foreground">{provider}</span>
                  </li>
                )}
              </For>
            </ul>
            <p>
              Or set <Code>KAIBA_OPENCODE_AUTH=1</Code> to use your login of OpenCode, or{" "}
              <Code>KAIBA_LMSTUDIO_MODEL</Code> for a model in LM Studio.
            </p>
            <Retry onRetry={props.onRetry} />
          </AlertDescription>
        </Alert>
      </Match>
      <Match when={refused()}>
        {(access) => (
          <Alert class={props.class}>
            <Lock class="size-4" aria-hidden="true" />
            <AlertTitle>The chat is not open to you</AlertTitle>
            <AlertDescription class="space-y-3">
              <p>
                {access().isAnonymous
                  ? "Kaiba got no Tailscale login with this request. Open it over Tailscale as a user, or on the computer that it runs on."
                  : "Your Tailscale login is not on the list of Kaiba."}
              </p>
              <p>
                The logins that can use it are in <Code>KAIBA_OPERATORS</Code>, separated by commas, in{" "}
                <Code>{ENV_FILE}</Code>. Kaiba reads them when it starts.
              </p>
              <Retry onRetry={props.onRetry} />
            </AlertDescription>
          </Alert>
        )}
      </Match>
      <Match when={failed()}>
        {(access) => (
          <div class={props.class}>
            <LoadAlert title="The chat could not be loaded" error={access().message} onRetry={props.onRetry} />
          </div>
        )}
      </Match>
    </Switch>
  );
}

const Code = (props: { children: string }) => (
  <code class="rounded bg-muted px-1 py-0.5 font-mono text-xs break-all text-foreground">{props.children}</code>
);

const Retry = (props: { onRetry: () => void }) => (
  <Button variant="outline" size="sm" onClick={() => props.onRetry()}>
    Check again
  </Button>
);
