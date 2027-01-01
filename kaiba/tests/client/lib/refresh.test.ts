import { describe, expect, test } from "bun:test";
import { refreshAll, updatedAgo, watchReturn } from "../../../src/client/lib/refresh.ts";

describe("coming back to the page", () => {
  function setup() {
    const window = new EventTarget();
    const document = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const clock = { now: 1_000_000 };
    let calls = 0;
    const stop = watchReturn(
      window as unknown as Window,
      document as unknown as Document,
      () => calls++,
      () => clock.now,
    );
    return { window, document, clock, stop, calls: () => calls };
  }

  test("loads once for the focus and the sight of the page, and again later", () => {
    const { window, document, clock, calls } = setup();
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    expect(calls()).toBe(1);
    clock.now += 5_000;
    window.dispatchEvent(new Event("focus"));
    expect(calls()).toBe(2);
  });

  test("does nothing when the page gets hidden", () => {
    const { document, calls } = setup();
    document.visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(calls()).toBe(0);
  });

  test("loads at once when the network is back", () => {
    const { window, calls } = setup();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    expect(calls()).toBe(2);
  });

  test("ends", () => {
    const { window, document, stop, calls } = setup();
    stop();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(calls()).toBe(0);
  });
});

describe("a refresh", () => {
  test("loads the page only after the server has read everything again", async () => {
    const steps: string[] = [];
    await refreshAll(
      async () => void steps.push("refetch"),
      async (url, init) => {
        steps.push(`${init.method} ${url}`);
        await Bun.sleep(1);
        steps.push("answer");
        return Response.json({ ok: true, refreshed_at: "2027-01-01T10:00:00Z" });
      },
    );
    expect(steps).toEqual(["POST /api/refresh", "answer", "refetch"]);
  });

  test("loads the page also when the server cannot refresh or does not answer", async () => {
    let loads = 0;
    const load = async () => void loads++;
    await refreshAll(load, async () => new Response(null, { status: 404 }));
    await refreshAll(load, () => Promise.reject(new TypeError("no network")));
    expect(loads).toBe(2);
  });
});

test.each([
  [-2_000, "just now"],
  [4_999, "just now"],
  [12_300, "12 s ago"],
  [60_000, "1 min ago"],
  [3_599_000, "59 min ago"],
  [7_300_000, "2 h ago"],
])("updatedAgo(%p)", (age, text) => {
  expect(updatedAgo(1_000_000_000, 1_000_000_000 + age)).toBe(text);
});
