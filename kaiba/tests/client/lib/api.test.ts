import { expect, test } from "bun:test";
import { ApiError, createApi } from "../../../src/client/lib/api.ts";

function stub(respond: (url: string) => Response) {
  const urls: string[] = [];
  const api = createApi((input) => {
    urls.push(String(input));
    return Promise.resolve(respond(String(input)));
  });
  return { api, urls };
}

test("requests the paths of the contract", async () => {
  const { api, urls } = stub(() => Response.json({ epics: [] }));
  await api.epics();
  await api.epic("example-app-42");
  await api.summary("example-app-42");
  await api.world();
  expect(urls).toEqual([
    "/api/epics",
    "/api/epics/example-app-42",
    "/api/epics/example-app-42/summary",
    "/api/world",
  ]);
  expect(api.assetUrl("example-app-42", "chart.png")).toBe(
    "/api/epics/example-app-42/assets/chart.png",
  );
});

test("allEvents follows the pages and stops at the last one", async () => {
  const { api, urls } = stub((url) => {
    const after = Number(new URL(url, "http://kaiba.test").searchParams.get("after"));
    const events = [after + 1, after + 2].filter((seq) => seq <= 5).map((seq) => ({ seq }));
    return Response.json({ events, last_seq: 5, has_more: after + 2 < 5 });
  });
  const events = await api.allEvents("example-app-42");
  expect(events.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5]);
  expect(urls).toHaveLength(3);
});

test("allEvents does not loop when a page is empty", async () => {
  const { api, urls } = stub(() => Response.json({ events: [], last_seq: 5, has_more: true }));
  expect(await api.allEvents("example-app-42", 5)).toEqual([]);
  expect(urls).toEqual(["/api/epics/example-app-42/events?after=5&limit=1000"]);
});

test("an error carries the status and the message of the server", async () => {
  const { api } = stub(() => Response.json({ error: "No such epic" }, { status: 404 }));
  const error = await api.epic("x").catch((reason) => reason);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 404, message: "No such epic" });
});

test("an error without a JSON body still has a message", async () => {
  const { api } = stub(() => new Response("<h1>Bad gateway</h1>", { status: 502 }));
  expect(await api.world().catch((reason) => reason)).toMatchObject({
    status: 502,
    message: "Kaiba answered with status 502",
  });
});
