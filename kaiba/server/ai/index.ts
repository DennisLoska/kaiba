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
import { ACTION_ID_PATTERN, PAGE_HEADER, PROJECT_HEADER } from "../../src/shared/ai.ts";
import type { ErrorResponse, WorldSnapshot } from "../../src/shared/contracts.ts";
import { type Project, PROJECT_ID_PATTERN } from "../../src/shared/projects.ts";
import {
  ASSISTANT_UPLOAD_TYPES,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MESSAGE_BYTES,
  MAX_UPLOADS_PER_MESSAGE,
} from "../../src/shared/uploads.ts";
import type { Autopilot } from "../autopilot/index.ts";
import type { AiConfig, Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import type { Projects } from "../projects/index.ts";
import { MAX_AUDIO_BYTES, MAX_JSON_BYTES, operatorAccess } from "../security.ts";
import { parseRecord } from "../sessions/adapter.ts";
import { redactSecrets } from "../sessions/redact.ts";
import type { SessionService } from "../sessions/service.ts";
import type { KaibaSystemService } from "../system.ts";
import type { Truth } from "../truth/index.ts";
import type { WaitTracker } from "../waits/tracker.ts";
import { type ActionStore, createActionStore } from "./actions.ts";
import { createAttachmentStore } from "./attachments.ts";
import { createMessageStore, type MessageStore } from "./messages.ts";
import { validatePage } from "./page.ts";
import { systemPrompt } from "./prompt.ts";
import type { RunStarter } from "./runs.ts";
import { createSettingsStore } from "./settings-store.ts";
import type { ToolTurn } from "./toolkit.ts";
import { createTools } from "./tools.ts";

/** A turn with several tools takes longer than the 30 seconds of the kit. */
const TURN_TIMEOUT_MS = 180_000;
const MAX_TOOL_STEPS = 12;
/** All operators share the conversations, so one goes on from the computer to the phone. */
const OPERATOR = "operator";

export interface KaibaAiOptions {
  readonly config: Pick<Config, "ai" | "env" | "dbPath" | "operators" | "procDir"> & Partial<Pick<Config, "epicGate">>;
  readonly db: Pick<KaibaDb, "listEpics" | "getEpicMeta" | "getEpicDetail" | "getEpicEvents">;
  readonly sessions: Pick<SessionService, "list" | "tail" | "strongMatches" | "send">;
  readonly waits: Pick<WaitTracker, "counts" | "view">;
  readonly truth: Pick<Truth, "view">;
  readonly autopilot: Pick<Autopilot, "view">;
  readonly getWorld: () => Promise<WorldSnapshot>;
  readonly system: Pick<KaibaSystemService, "sampler">;
  /** The projects of T3 Code, for the chat that drafts an epic. */
  readonly projects?: Pick<Projects, "find">;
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
  readonly messages: MessageStore;
}

/** What the tools and the prompt of a turn know about its request. */
interface Turn extends ToolTurn {
  readonly principal: string;
}

export function createKaibaAi(options: KaibaAiOptions): KaibaAi {
  const { config, db, sessions, starter, principalOf = () => OPERATOR, now, maxRuns } = options;
  const { env, operators, procDir, epicGate } = config;
  const dataDir = config.dbPath === ":memory:" ? null : dirname(config.dbPath);
  const router = options.router ?? createAiRouter(config.ai);
  const settings = createSettingsStore(dataDir && join(dataDir, "ai-settings.json"), router);
  const runsDir = dataDir && join(dataDir, "runs");
  const actions = createActionStore({ db, env, runsDir, procDir, epicGate, starter, now, maxRuns });
  const onError = (error: unknown) => logError("tool", error);
  const messages = createMessageStore({ db, sessions, now });
  const tools = createTools({ ...options, actions, messages, onError });
  /** The conversations that had an image. It stays in them, so they never leave this list. */
  const withImages = new Set<string>();

  /** The project that the page drafts an epic for, by its ID. Only T3 Code says what it is. */
  const draftOf = async (request: Request): Promise<Project | null> => {
    const id = request.headers.get(PROJECT_HEADER);
    if (id === null || !PROJECT_ID_PATTERN.test(id)) return null;
    return (await options.projects?.find(id).catch(() => null)) ?? null;
  };

  const server = createPelenServer<Turn>({
    router,
    health: false,
    async authorize(request) {
      const access = operatorAccess(request.headers, operators);
      if (access === "ok") {
        const page = validatePage(request.headers.get(PAGE_HEADER), db);
        return { principal: principalOf(request), page, draft: await draftOf(request) };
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
      system: ({ page, draft }) => systemPrompt(page, draft),
      tools,
      onTurnStart({ ctx, sessionId, request }) {
        ctx.sessionId = sessionId;
        if (request.message.attachments?.length) withImages.add(sessionId);
        ctx.hasImages = withImages.has(sessionId);
      },
      attachments: {
        principal: ({ principal }) => principal,
        store: createAttachmentStore(),
        limits: {
          maxFileBytes: MAX_UPLOAD_BYTES,
          maxAttachmentsPerMessage: MAX_UPLOADS_PER_MESSAGE,
          maxMessageBytes: MAX_UPLOAD_MESSAGE_BYTES,
          allowedMimeTypes: ASSISTANT_UPLOAD_TYPES,
        },
      },
      maxToolSteps: MAX_TOOL_STEPS,
      maxBodyBytes: MAX_JSON_BYTES,
      voice: { maxBytes: MAX_AUDIO_BYTES },
    }),
    settings: aiSettingsFeature<Turn>({ store: settings }),
    routes: [...cardRoutes("actions", actions), ...cardRoutes("messages", messages)],
  });
  return { fetch: server.fetch, actions, messages };
}

/**
 * Every provider with a key is always there, so the settings can say which one has none. `env` is empty,
 * because the kit would otherwise read the keys that belong to the agents.
 */
export function createAiRouter({ keys, openCodeAuthPath, lmstudioModel }: AiConfig): Router {
  return createRouter({
    env: {},
    timeoutMs: TURN_TIMEOUT_MS,
    // The kit only knows Gemini 2.5 for speech to text, and Google answers that one with 404.
    transcription: { models: [{ provider: "gemini", id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", default: true }] },
    // Each model has its own cooldown, so one that fails does not stop the next step of its provider.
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
    ].map((provider) => ({ ...provider, quotaScope: modelScope })),
  });
}

const modelScope = ({ provider, model }: { provider: string; model: string }) => `${provider}:${model}`;

/** The routes of everything that waits for the user on a card: runs and messages. */
function cardRoutes(name: "actions" | "messages", store: ActionStore | MessageStore): PelenRoute<Turn>[] {
  const write = (verb: "confirm" | "dismiss"): PelenRoute<Turn> => ({
    method: "POST",
    path: `/ai/${name}/:id/${verb}`,
    contentTypes: ["application/json"],
    maxBodyBytes: MAX_JSON_BYTES,
    // The server does what it has stored under the ID. The body only says whether the countdown of a card
    // confirms it, and not a click.
    async handler(request, { params: { id = "" } }) {
      const automatic = verb === "confirm" && parseRecord(await request.text().catch(() => ""))?.automatic === true;
      const answer = verb === "confirm" ? await store.confirm(id, { automatic }) : store.dismiss(id);
      if (answer.status !== 200) return fail(answer.status, answer.error);
      return noStore("action" in answer ? answer.action : answer.message);
    },
  });
  return [
    {
      method: "GET",
      path: `/ai/${name}/:id`,
      handler(_request, { params: { id = "" } }) {
        const card = ACTION_ID_PATTERN.test(id) ? store.get(id) : null;
        return card ? noStore(card) : fail(404, `Kaiba does not know this ${name === "actions" ? "action" : "message"}`);
      },
    },
    write("confirm"),
    write("dismiss"),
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
