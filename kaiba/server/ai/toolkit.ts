import { randomUUID } from "node:crypto";
import type { JsonSchema } from "@pelen/kit/ai";
import { type ChatTool, toolCustomResult } from "@pelen/kit/chat/server";
import { OPEN_PART, type OpenPart } from "../../src/shared/ai.ts";
import { EPIC_ID_PATTERN, NODE_ID_PATTERN } from "../../src/shared/contracts.ts";
import type { Project } from "../../src/shared/projects.ts";
import type { KaibaDb } from "../db.ts";
import { asRecord } from "../sessions/adapter.ts";
import { redactSecrets } from "../sessions/redact.ts";
import { untrusted } from "./untrusted.ts";

const MAX_LABEL_CHARS = 120;
const AFTER_READING = "The assistant has read what agents wrote in this chat.";
/** A picture can ask for something in its pixels. */
const AFTER_SEEING = "The assistant has seen an image in this chat.";

export type Args = Readonly<Record<string, unknown>>;
export type StoredEpic = NonNullable<ReturnType<KaibaDb["getEpicDetail"]>>;

/** What the tools know about the message of the user that they work for. */
export interface ToolTurn {
  /** From `validatePage`. */
  readonly page: string | null;
  /** The project of the epic that the user drafts in this chat. */
  readonly draft?: Project | null;
  /** Set when a message of this conversation had an image. */
  hasImages?: boolean;
  /** Of the conversation. The chat sets it before the first tool runs. */
  sessionId?: string;
}

/** A wrong argument. The model gets the message, so it never repeats the argument. */
export class ArgumentError extends Error {
  override name = "ArgumentError";
}

export const text = (description: string, extra: JsonSchema = {}) => ({ type: "string", description, ...extra });
export const EPIC_ID = text("The ID of an epic from list_epics or find_node, such as example-app-42");
export const NODE_ID = text("The ID of a node of the epic from find_node or get_epic, such as issue:43");

export function parameters(properties: JsonSchema, required: readonly string[] = Object.keys(properties)): JsonSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

type Run = (args: Args, signal: AbortSignal, turn: ToolTurn) => unknown;
type Definition = [name: string, activity: string, description: string, schema: JsonSchema, run: Run];

export type Toolkit = ReturnType<typeof createToolkit>;

/** What all tools are made of. */
export function createToolkit(options: {
  readonly db: Pick<KaibaDb, "getEpicDetail">;
  /** Gets what a tool did not expect. The model only learns that the tool failed. */
  readonly onError: (error: unknown) => void;
}) {
  const { db, onError } = options;
  /**
   * The conversations in which the model has read data of others. It stays in them for all later messages, so
   * they never leave this list.
   */
  const withData = new Set<string>();

  const tool = (...[name, activity, description, schema, run]: Definition): ChatTool<ToolTurn> => ({
    name,
    description,
    parameters: schema,
    resolveActivityLabel: () => activity,
    summarize: (result) => {
      const error = asRecord(result)?.error;
      return typeof error === "string" ? error : "Done";
    },
    async execute(args, { signal, ctx }) {
      try {
        return await run(asRecord(args) ?? {}, signal, ctx);
      } catch (error) {
        if (error instanceof ArgumentError) return { error: error.message };
        if (!signal.aborted) onError(error);
        return { error: "The tool failed" };
      }
    },
  });

  return {
    tool,
    /** A tool whose result is data of Kaiba, which has texts of agents. After it, every message needs a click. */
    reader: (...[name, activity, description, schema, run]: Definition) =>
      tool(name, activity, description, schema, async (args, signal, turn) => {
        if (turn.sessionId !== undefined) withData.add(turn.sessionId);
        return untrusted(await run(args, signal, turn), { hasLongTexts: name === "read_node_chat" });
      }),

    readEpic(args: Args): StoredEpic {
      const id = args.epic_id;
      const detail = typeof id === "string" && EPIC_ID_PATTERN.test(id) ? db.getEpicDetail(id) : null;
      if (!detail) throw new ArgumentError("There is no epic with this epic_id. list_epics has all of them");
      return detail;
    },
    readNodeId({ state }: StoredEpic, id: unknown): string {
      if (typeof id === "string" && NODE_ID_PATTERN.test(id) && Object.hasOwn(state.nodes, id)) return id;
      throw new ArgumentError("The epic has no node with this ID. find_node finds it by its number or name");
    },

    /**
     * Why a message that the model prepares now must never go out without a click: something that it has read
     * could have asked for it. Only the names that `find_node` gives do not count, as no message could find its
     * node without them.
     */
    whyClick: ({ sessionId, hasImages }: ToolTurn): string | null =>
      sessionId === undefined || withData.has(sessionId) ? AFTER_READING : hasImages ? AFTER_SEEING : null,

    /** Changes the page of the user. */
    open(address: string, label: string) {
      const part: OpenPart = { address, label: redactSecrets(label).slice(0, MAX_LABEL_CHARS) };
      return toolCustomResult(
        { opened: address },
        [{ type: "custom", id: `open-${randomUUID()}`, kind: OPEN_PART, data: { ...part } }],
        `Opened ${part.label}`,
      );
    },
  };
}

/** One of `values`, or null without the argument. */
export function readOption<const T extends string>(args: Args, name: string, values: readonly T[]): T | null {
  const value = args[name];
  if (value === undefined) return null;
  if (values.includes(value as T)) return value as T;
  throw new ArgumentError(`${name} must be one of ${values.join(", ")}`);
}
