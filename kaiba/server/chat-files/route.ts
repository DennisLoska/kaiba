import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { MAX_PREVIEW_CHARS, type PreviewResponse } from "../../src/shared/chat-files.ts";
import type { ErrorResponse } from "../../src/shared/contracts.ts";
import { ASSET_CSP, operatorAccess, PREVIEW_CSP } from "../security.ts";
import { parseRecord } from "../sessions/adapter.ts";
import type { SessionService } from "../sessions/service.ts";
import { type ChatFile, type FindFile, HTML_TYPE, isAbsolutePath } from "./find.ts";
import { createPreviews, type Previews, previewOfFile, readableHtml } from "./html.ts";

export interface ChatFileOptions {
  readonly find: FindFile;
  readonly sessions: Pick<SessionService, "places" | "allPlaces">;
  /** As for the chat with the assistant, whose files are those of every session. */
  readonly operators: readonly string[];
  readonly previews?: Previews;
}

/** The images and HTML of the chats, see `src/shared/chat-files.ts`. */
export function chatFileRoutes({ find, sessions, operators, previews = createPreviews() }: ChatFileOptions): Hono {
  const app = new Hono();
  const fail = (c: Context, status: 400 | 401 | 403 | 404 | 413, error: string) =>
    c.json({ error } satisfies ErrorResponse, status);
  const noFile = (c: Context) => fail(c, 404, "Kaiba cannot show this file");

  /** One answer for a missing and a refused file, so nobody learns what exists. */
  const send = (c: Context, file: ChatFile | null) => {
    if (!file) return noFile(c);
    if (file.type !== HTML_TYPE) return sendImage(c, file);
    const source = new TextDecoder().decode(file.bytes);
    const isSource = c.req.query("view") === "source";
    const html = isSource ? readableHtml(source) : previewOfFile(source);
    if (html === null) return fail(c, 413, "This file is too long to show");
    return isSource ? sendSource(c, html) : sendPreview(c, html);
  };

  app.get("/api/sessions/:id/file", async (c) => {
    const places = sessions.places(c.req.param("id"));
    return send(c, places && (await find(c.req.query("path") ?? "", [places])));
  });

  app.get("/api/chat/file", async (c) => {
    const access = operatorAccess(c.req.raw.headers, operators);
    if (access !== "ok") return fail(c, access, "Only a user in KAIBA_OPERATORS can use the chat");
    const path = c.req.query("path") ?? "";
    // The assistant has no folder of its own, and any of these sessions could have a file by that name.
    return send(c, isAbsolutePath(path) ? await find(path, sessions.allPlaces()) : null);
  });

  app.post("/api/previews", async (c) => {
    const html = parseRecord(await c.req.text())?.html;
    if (typeof html !== "string" || html.length > MAX_PREVIEW_CHARS) {
      return fail(c, 400, `The body must be {"html": string} with at most ${MAX_PREVIEW_CHARS} characters`);
    }
    return c.json({ url: `/api/previews/${previews.add(html)}` } satisfies PreviewResponse, 201);
  });

  app.get("/api/previews/:id", (c) => {
    const html = previews.get(c.req.param("id"));
    return html === null ? fail(c, 404, "This preview is no longer there") : sendPreview(c, html);
  });

  return app;
}

/** No other site can show one of these, or find out whether there is one. */
const OWN_PAGE = { "Cross-Origin-Resource-Policy": "same-origin" };

function sendImage(c: Context, { bytes, type }: ChatFile) {
  const etag = `"${createHash("sha256").update(bytes).digest("hex")}"`;
  const headers = { ...OWN_PAGE, "Content-Security-Policy": ASSET_CSP, "Cache-Control": "private, no-cache", ETag: etag };
  if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
  return c.body(bytes, 200, { ...headers, "Content-Type": type });
}

const sendSource = (c: Context, html: string) =>
  c.body(html, 200, { ...OWN_PAGE, "Content-Security-Policy": ASSET_CSP, "Content-Type": "text/plain; charset=utf-8" });

const sendPreview = (c: Context, html: string) =>
  c.body(html, 200, {
    ...OWN_PAGE,
    "Content-Security-Policy": PREVIEW_CSP,
    "Content-Type": HTML_TYPE,
    "X-DNS-Prefetch-Control": "off",
  });
