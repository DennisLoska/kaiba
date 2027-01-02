import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFileFinder } from "../../../server/chat-files/find.ts";
import { chatFileRoutes } from "../../../server/chat-files/route.ts";
import { ASSET_CSP, hostGuard, originGuard, PAGE_CSP, PREVIEW_CSP, securityHeaders, writeGuard } from "../../../server/security.ts";
import { Hono } from "hono";
import { makeTempDir, uuid } from "../sessions/helpers.ts";

const SESSION = "a".repeat(32);
const HOST = "flux.example.ts.net";
const OPERATOR = "alice@example.com";
const KEY = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");

async function setup() {
  const home = await makeTempDir();
  const repo = join(home, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  await writeFile(join(repo, "a.svg"), `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>`);
  await writeFile(join(repo, "a.mp4"), "0123456789");
  await writeFile(join(repo, "long.html"), "a ".repeat(200_000));
  await writeFile(join(repo, "a.html"), `<p>${KEY}</p><script>alert(1)</script>`);
  const places = { sessions: [{ provider: "claudeAgent" as const, nativeId: uuid(1), cwd: repo }], nodes: [] };
  const app = new Hono();
  app.use(securityHeaders(), hostGuard(new Set(["127.0.0.1", HOST])), originGuard(), writeGuard([OPERATOR]));
  app.route(
    "/",
    chatFileRoutes({
      find: createFileFinder({ homeDir: home, agentWorldDir: join(home, "world"), sessionRoots: { t3code: null }, env: {} }),
      sessions: { places: (id) => (id === SESSION ? places : null), allPlaces: () => [places] },
      operators: [OPERATOR],
    }),
  );
  const request = (path: string, { headers, ...init }: RequestInit & { headers?: Record<string, string> } = {}) =>
    app.request(`http://127.0.0.1:3030${path}`, { ...init, headers: { Host: "127.0.0.1:3030", ...headers } });
  const preview = (body: string, headers: Record<string, string> = {}) =>
    request("/api/previews", {
      method: "POST",
      headers: { Origin: "http://127.0.0.1:3030", "Content-Type": "application/json", ...headers },
      body,
    });
  return { repo, request, preview };
}

test("an image comes with its type and a policy under which no SVG can run as a page", async () => {
  const { request } = await setup();
  const response = await request(`/api/sessions/${SESSION}/file?path=a.svg`);
  expect(response.status).toBe(200);
  const { headers } = response;
  expect(headers.get("Content-Type")).toBe("image/svg+xml");
  expect(headers.get("Content-Security-Policy")).toBe(ASSET_CSP);
  expect(headers.get("Content-Security-Policy")).toContain("sandbox");
  expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(headers.get("X-Frame-Options")).toBe("DENY");
  expect(headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  const again = await request(`/api/sessions/${SESSION}/file?path=a.svg`, { headers: { "If-None-Match": headers.get("ETag") ?? "" } });
  expect(again.status).toBe(304);
});

test("a video can be asked for in parts, as a player does", async () => {
  const { request } = await setup();
  const ask = async (headers: Record<string, string> = {}) => {
    const response = await request(`/api/sessions/${SESSION}/file?path=a.mp4`, { headers });
    return [response.status, await response.text(), response.headers.get("Content-Range")];
  };
  const whole = await request(`/api/sessions/${SESSION}/file?path=a.mp4`);
  expect(whole.headers.get("Content-Type")).toBe("video/mp4");
  expect(whole.headers.get("Accept-Ranges")).toBe("bytes");
  expect(whole.headers.get("Content-Security-Policy")).toBe(ASSET_CSP);
  expect(whole.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  expect(await ask()).toEqual([200, "0123456789", null]);
  expect(await ask({ Range: "bytes=0-1" })).toEqual([206, "01", "bytes 0-1/10"]);
  expect(await ask({ Range: "bytes=7-" })).toEqual([206, "789", "bytes 7-9/10"]);
  expect(await ask({ Range: "bytes=8-99" })).toEqual([206, "89", "bytes 8-9/10"]);
  expect(await ask({ Range: "bytes=-3" })).toEqual([206, "789", "bytes 7-9/10"]);
  expect(await ask({ Range: "bytes=-99" })).toEqual([206, "0123456789", "bytes 0-9/10"]);
  expect(await ask({ Range: "bytes=10-" })).toEqual([416, "", "bytes */10"]);
  expect(await ask({ Range: "bytes=-0" })).toEqual([416, "", "bytes */10"]);
  // Anything else is not for this server to understand, and gets all of it.
  for (const Range of ["bytes=3-1", "bytes=0-1,3-4", "bytes=-", "items=0-1", "bytes=a-b"]) {
    expect(await ask({ Range })).toEqual([200, "0123456789", null]);
  }
  // A part of another state of the file would not fit to what the player has.
  expect(await ask({ Range: "bytes=0-1", "If-Range": '"old"' })).toEqual([200, "0123456789", null]);
  const etag = whole.headers.get("ETag") ?? "";
  expect(await ask({ Range: "bytes=0-1", "If-Range": etag })).toEqual([206, "01", "bytes 0-1/10"]);
});

test("a missing file, a refused one and an unknown session get the same answer", async () => {
  const { request } = await setup();
  const answers = await Promise.all(
    [
      `/api/sessions/${SESSION}/file?path=missing.png`,
      `/api/sessions/${SESSION}/file?path=${encodeURIComponent("../../../../etc/passwd")}`,
      `/api/sessions/${SESSION}/file?path=/etc/hostname`,
      `/api/sessions/${SESSION}/file`,
      `/api/sessions/${"b".repeat(32)}/file?path=a.svg`,
      "/api/chat/file?path=missing.png",
    ].map(async (path) => {
      const response = await request(path);
      return [response.status, await response.text(), response.headers.get("Content-Security-Policy")];
    }),
  );
  for (const answer of answers) expect(answer).toEqual([404, '{"error":"Kaiba cannot show this file"}', PAGE_CSP]);
});

test("an HTML file is a still preview in a sandbox, and its source is text", async () => {
  const { request } = await setup();
  const page = await request(`/api/sessions/${SESSION}/file?path=a.html`);
  expect(await page.text()).toBe("<p>[redacted]</p>");
  expect(page.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  expect(page.headers.get("Content-Security-Policy")).toBe(PREVIEW_CSP);
  expect(page.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
  expect(page.headers.get("X-DNS-Prefetch-Control")).toBe("off");

  const source = await request(`/api/sessions/${SESSION}/file?path=a.html&view=source`);
  expect(source.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(source.headers.get("X-Frame-Options")).toBe("DENY");
  expect(await source.text()).toStartWith("<p>[redacted]");

  // The page asks like this whether there is a preview.
  const statusOf = async (path: string) => (await request(`/api/sessions/${SESSION}/file?path=${path}`, { method: "HEAD" })).status;
  expect([await statusOf("a.html"), await statusOf("long.html"), await statusOf("gone.html")]).toEqual([200, 413, 404]);
});

test("the policy of a preview has no source but what is in the page", () => {
  const sources = PREVIEW_CSP.split("; ").filter((rule) => !rule.startsWith("frame-ancestors"));
  expect(sources).toEqual([
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "base-uri 'none'",
    "form-action 'none'",
    "sandbox",
  ]);
  // The page itself still shows no image and no frame of another site.
  expect(PAGE_CSP).toContain("img-src 'self';");
  expect(PAGE_CSP).toContain("frame-src 'self';");
  expect(PAGE_CSP).toContain("media-src 'self';");
  expect(PAGE_CSP).toContain("style-src 'self';");
});

test("the files of the assistant need an operator, those of a session do not", async () => {
  const { repo, request } = await setup();
  const path = `/api/chat/file?path=${encodeURIComponent(join(repo, "a.svg"))}`;
  const over = (login?: string) => ({ headers: { Host: HOST, ...(login && { "Tailscale-User-Login": login }) } });
  expect((await request(path)).status).toBe(200);
  // Without a folder, it could be that of any session.
  expect((await request("/api/chat/file?path=a.svg")).status).toBe(404);
  const statusOf = async (path: string, login?: string) => (await request(path, over(login))).status;
  expect(await statusOf(path, OPERATOR)).toBe(200);
  expect(await statusOf(path, "bob@example.com")).toBe(403);
  expect(await statusOf(path)).toBe(401);
  expect(await statusOf(`/api/sessions/${SESSION}/file?path=a.svg`, "bob@example.com")).toBe(200);
});

test("the HTML of a message gets a page for a while", async () => {
  const { request, preview } = await setup();
  const made = await preview(JSON.stringify({ html: "<b>Hi</b><script>alert(1)</script>" }));
  expect(made.status).toBe(201);
  const { url } = (await made.json()) as { url: string };
  const page = await request(url);
  expect(await page.text()).toBe("<b>Hi</b>");
  expect(page.headers.get("Content-Security-Policy")).toBe(PREVIEW_CSP);
  expect((await request(`/api/previews/${"0".repeat(32)}`)).status).toBe(404);
});

test("only a page of Kaiba can make one", async () => {
  const { preview } = await setup();
  const body = JSON.stringify({ html: "a" });
  expect((await preview(body, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await preview(body, { "Content-Type": "text/plain" })).status).toBe(415);
  for (const wrong of ["{", "{}", '{"html":1}', JSON.stringify({ html: "a".repeat(60_001) })]) {
    expect((await preview(wrong)).status).toBe(400);
  }
  // Everybody who can read a session can look at its HTML.
  const viewer = { Host: HOST, Origin: `https://${HOST}`, "Tailscale-User-Login": "bob@example.com" };
  expect((await preview(body, viewer)).status).toBe(201);
});
