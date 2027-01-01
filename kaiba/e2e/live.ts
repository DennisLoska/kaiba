import type { Page } from "@playwright/test";
import type { EpicDetail, EpicEvent, Hazard, WorldSnapshot } from "../src/shared/contracts.ts";
import type { NodeWait, WaitMessage } from "../src/shared/waits.ts";

/** An epic of which the test decides how much has happened, and when the page hears about it. */
export async function serveLive(
  page: Page,
  initial: number,
  change: (event: EpicEvent) => Partial<EpicEvent> = () => ({}),
) {
  const live = { served: initial, asked: [] as number[], detail: {} as Partial<EpicDetail> };
  const all = "http://127.0.0.1";
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const after = Number(new URL(route.request().url(), all).searchParams.get("after"));
    live.asked.push(after);
    const body = await (await route.fetch()).json();
    const events = body.events
      .filter(({ seq }: EpicEvent) => seq <= live.served)
      .map((event: EpicEvent) => ({ ...event, ...change(event) }));
    await route.fulfill({ json: { events, last_seq: live.served, has_more: false } });
  });
  await page.route("**/api/epics/example-app-42", async (route) => {
    const body = await (await route.fetch()).json();
    const state = { ...body.state, seq: live.served };
    await route.fulfill({ json: { ...body, state, ...live.detail } });
  });
  // The page reads the stream with fetch, so a stream that the test can write to replaces it there.
  await page.addInitScript(() => {
    const original = window.fetch;
    const replacement = (input: URL | RequestInfo, init?: RequestInit) => {
      if (input !== "/api/stream") return original(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          Object.assign(window, {
            say: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
          });
        },
      });
      const headers = { "Content-Type": "text/event-stream" };
      return Promise.resolve(new Response(body, { headers }));
    };
    window.fetch = Object.assign(replacement, original);
  });
  const say = (kind: string, data: object) =>
    page.evaluate(
      (text) => (Reflect.get(window, "say") as (text: string) => void)(text),
      `event: ${kind}\ndata: ${JSON.stringify({ epic_id: "example-app-42", ...data })}\n\n`,
    );
  return {
    asked: live.asked,
    /** For the next page load, without a word to this one. */
    reset(to: number) {
      live.served = to;
    },
    /** From the next answer on. */
    setHazards(hazards: Hazard[]) {
      live.detail.hazards = hazards;
    },
    /** From the next answer on. */
    setWaits(waits: NodeWait[], messages: WaitMessage[] = [], ready = true) {
      live.detail.waits_ready = ready;
      live.detail.waits = waits;
      live.detail.wait_messages = messages;
    },
    /** The server says so when only the waits are others. */
    waitsChanged: () => say("waits.changed", {}),
    world: (snapshot: WorldSnapshot) => say("world", snapshot),
    async grow(to: number) {
      live.served = to;
      await say("epic.event", { seq: to });
    },
    async rewrite(to: number) {
      live.served = to;
      await say("epic.changed", { last_seq: to });
    },
  };
}
