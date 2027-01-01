import { dirname, join } from "node:path";
import {
  anthropic,
  createRouter,
  gemini,
  lmstudio,
  openai,
  opencodeGo,
  PelenError,
  type Router,
} from "@pelen/kit/ai";
import { openCodeAuthFile } from "@pelen/kit/ai/fs";
import { memorySessionStore } from "@pelen/kit/chat/server";
import { aiSettingsFeature, chatFeature, createPelenServer, type PelenRoute } from "@pelen/kit/server";
import { ACTION_ID_PATTERN, PAGE_HEADER } from "../../src/shared/ai.ts";
import type { ErrorResponse, WorldSnapshot } from "../../src/shared/contracts.ts";
import type { AiConfig, Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import { MAX_AUDIO_BYTES, MAX_JSON_BYTES, operatorAccess } from "../security.ts";
import { redactSecrets } from "../sessions/redact.ts";
import type { SessionService } from "../sessions/service.ts";
import type { KaibaSystemService } from "../system.ts";
import type { Truth } from "../truth/index.ts";
import type { WaitTracker } from "../waits/tracker.ts";
import { type ActionStore, createActionStore } from "./actions.ts";
import { validatePage } from "./page.ts";
import { systemPrompt } from "./prompt.ts";
import type { RunStarter } from "./runs.ts";
import { createSettingsStore } from "./settings-store.ts";
import { createTools } from "./tools.ts";

/** A turn with several tools takes longer than the 30 seconds of the kit. */
const TURN_TIMEOUT_MS = 180_000;
const MAX_TOOL_STEPS = 8;
/** All operators share the conversations, so one goes on from the computer to the phone. */
const OPERATOR = "operator";

export interface KaibaAiOptions {
  readonly config: Pick<Config, "ai" | "env" | "dbPath" | "operators" | "procDir">;
  readonly db: Pick<KaibaDb, "listEpics" | "getEpicMeta" | "getEpicDetail" | "getEpicEvents">;
  readonly sessions: Pick<SessionService, "list" | "tail">;
  readonly waits: Pick<WaitTracker, "counts" | "view">;
  readonly truth: Pick<Truth, "view">;
  readonly getWorld: () => Promise<WorldSnapshot>;
  readonly system: Pick<KaibaSystemService, "sampler">;
  /** Tests and the fixture server replace these, so they use no key and start no agent. */
  readonly router?: Router;
  readonly starter?: RunStarter;
  /** Whose conversations a request sees. It decides nothing about access. */
  readonly principalOf?: (request: Request) => string;
  readonly now?: () => number;
  /** How many runs can be active at once. */
  readonly maxRuns?: number;
}

export interface KaibaAi {
  /** Answers everything below `/api/chat` and `/api/ai`. It needs the request itself, not a copy. */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly actions: ActionStore;
}

/** What the tools and the prompt of a turn know about its request. */
interface Turn {
  readonly principal: string;
  readonly page: string | null;
}

export function createKaibaAi(options: KaibaAiOptions): KaibaAi {
  const { config, db, sessions, waits, truth, getWorld, system, starter, principalOf = () => OPERATOR, now, maxRuns } = options;
  const { env, operators, procDir } = config;
  const dataDir = config.dbPath === ":memory:" ? null : dirname(config.dbPath);
  const router = options.router ?? createAiRouter(config.ai);
  const settings = createSettingsStore(dataDir && join(dataDir, "ai-settings.json"));
  const runsDir = dataDir && join(dataDir, "runs");
  const actions = createActionStore({ db, env, runsDir, procDir, starter, now, maxRuns });
  const onError = (error: unknown) => logError("tool", error);
  const tools = createTools({ db, sessions, waits, truth, getWorld, system, actions, onError });

  const server = createPelenServer<Turn>({
    router,
    health: false,
    authorize(request) {
      const access = operatorAccess(request.headers, operators);
      if (access === "ok") {
        return { principal: principalOf(request), page: validatePage(request.headers.get(PAGE_HEADER), db) };
      }
      return fail(
        access,
        access === 401
          ? "The chat needs a direct request or a Tailscale login"
          : "The chat is only for a user in KAIBA_OPERATORS",
      );
    },
    onError: (error, { feature }) => logError(feature, error),
    chat: chatFeature<Turn>({
      store: memorySessionStore<Turn>({ principal: ({ principal }) => principal, now }),
      system: ({ page }) => systemPrompt(page),
      tools,
      maxToolSteps: MAX_TOOL_STEPS,
      maxBodyBytes: MAX_JSON_BYTES,
      voice: { maxBytes: MAX_AUDIO_BYTES },
    }),
    settings: aiSettingsFeature<Turn>({
      getOverride: settings.getOverride,
      setOverride: (_turn, route) => settings.setOverride(route),
      voice: { getOverride: settings.getVoice, setOverride: (_turn, route) => settings.setVoice(route) },
      ladder: { store: settings.ladder },
      models: { store: settings.models },
    }),
    routes: actionRoutes(actions),
  });
  return { fetch: server.fetch, actions };
}

/**
 * Every provider with a key is always there, so the settings can say which one has none. `env` is empty,
 * because the kit would otherwise read the keys that belong to the agents.
 */
export function createAiRouter({ keys, openCodeAuthPath, lmstudioModel }: AiConfig): Router {
  return createRouter({
    env: {},
    timeoutMs: TURN_TIMEOUT_MS,
    providers: [
      anthropic({ defaultModel: "claude-sonnet-5-6", apiKey: keys.anthropic }),
      openai({ defaultModel: "gpt-6.2-sol", apiKey: keys.openai }),
      gemini({ defaultModel: "gemini-4-hydrogen", apiKey: keys.gemini }),
      opencodeGo({
        defaultModel: "glm-5.4",
        apiKey: keys["opencode-go"],
        ...(openCodeAuthPath ? { credentialSource: openCodeAuthFile({ path: openCodeAuthPath }) } : {}),
      }),
      // It always counts as set up, so it is only there on request.
      ...(lmstudioModel ? [lmstudio({ defaultModel: lmstudioModel })] : []),
    ],
  });
}

function actionRoutes(actions: ActionStore): PelenRoute<Turn>[] {
  const write = (path: string, run: ActionStore["confirm"] | ActionStore["dismiss"]): PelenRoute<Turn> => ({
    method: "POST",
    path,
    contentTypes: ["application/json"],
    maxBodyBytes: MAX_JSON_BYTES,
    // The body is not read: the server runs what it has stored under the ID.
    async handler(_request, { params: { id = "" } }) {
      const answer = await run(id);
      return answer.status === 200 ? noStore(answer.action) : fail(answer.status, answer.error);
    },
  });
  return [
    {
      method: "GET",
      path: "/ai/actions/:id",
      handler(_request, { params: { id = "" } }) {
        const action = ACTION_ID_PATTERN.test(id) ? actions.get(id) : null;
        return action ? noStore(action) : fail(404, "Kaiba does not know this action");
      },
    },
    write("/ai/actions/:id/confirm", (id) => actions.confirm(id)),
    write("/ai/actions/:id/dismiss", (id) => actions.dismiss(id)),
  ];
}

const noStore = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const fail = (status: 401 | 403 | 404 | 409 | 429, error: string): Response =>
  noStore({ error } satisfies ErrorResponse, status);

/** Only the code and the message: an error can hold the request with its headers. */
function logError(feature: string, error: unknown): void {
  const code = error instanceof PelenError ? error.code : error instanceof Error ? error.name : "unknown";
  const message = error instanceof Error ? redactSecrets(error.message).slice(0, 300) : "";
  console.error(`kaiba: the ${feature} of the chat failed: ${code}: ${message}`);
}
