import { type ChatTransport, sseTransport } from "@pelen/kit/chat";
import { MESSAGE_PART, OPEN_PART, PAGE_HEADER } from "../../shared/ai.ts";
import { knownAddress } from "../lib/route.ts";
import { isRecord } from "../lib/util.ts";
import { noteArrival, parseMessage } from "./actions.ts";

const LOST_CHAT = "Kaiba was restarted and no longer has this conversation. Start a new chat.";

/**
 * The connection of the chat. It also opens what a tool wants to show. That happens here and in no card,
 * because only live events pass here: an old conversation that is loaded must not move the page.
 */
export function createKaibaTransport(options: {
  /** The address of the page with its query, so the model knows what "this node" is. */
  page: () => string;
  open: (address: string) => void;
  fetch?: typeof fetch;
  source?: ChatTransport;
}): ChatTransport {
  const { page, open, fetch: send = (...args: Parameters<typeof fetch>) => fetch(...args) } = options;
  /** The requests whose conversation the server does not have. */
  const lost = new WeakSet<AbortSignal>();
  const source =
    options.source ??
    sseTransport({
      url: "/api/chat",
      headers: () => ({ [PAGE_HEADER]: page() }),
      fetch: (async (url, init) => {
        const response = await send(url, init);
        if (response.status === 404 && init?.signal) lost.add(init.signal);
        return response;
      }) as typeof fetch,
    });
  const opened = new Set<string>();
  const arrived = new Set<string>();
  return async function* (request, signal) {
    for await (const event of source(request, signal)) {
      // Before its card appears. The same message again is no new one.
      if (event.type === "custom" && event.part.kind === MESSAGE_PART && !signal.aborted) {
        const id = parseMessage(event.part.data)?.id;
        if (id !== undefined && !arrived.has(id)) {
          arrived.add(id);
          noteArrival(id);
        }
      }
      // The message of the kit does not say what to do.
      if (event.type === "error" && lost.has(signal)) yield { ...event, message: LOST_CHAT };
      else yield event;
      if (event.type === "custom" && event.part.kind === OPEN_PART && !signal.aborted) {
        const { id, data } = event.part;
        const address = isRecord(data) ? knownAddress(data.address) : undefined;
        if (address !== undefined && !opened.has(id)) {
          opened.add(id);
          open(address);
        }
      }
    }
  };
}
