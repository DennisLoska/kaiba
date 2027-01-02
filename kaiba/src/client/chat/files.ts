import type { PreviewRequest, PreviewResponse } from "../../shared/chat-files.ts";
import { ApiError } from "../lib/api.ts";
import { isRecord } from "../lib/util.ts";

/** The address of a file that a chat names. */
export type FileUrl = (path: string) => string;

/** Without the characters that `encodeURIComponent` leaves and that mean something in Markdown. */
const encode = (path: string): string =>
  encodeURIComponent(path)
    .replaceAll("%2F", "/")
    .replace(/[!'()*~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export const fileUrls = {
  session:
    (id: string): FileUrl =>
    (path) =>
      `/api/sessions/${encodeURIComponent(id)}/file?path=${encode(path)}`,
  assistant: ((path) => `/api/chat/file?path=${encode(path)}`) satisfies FileUrl,
};

/** The text of an HTML file. Rejects when Kaiba cannot show it. */
export async function readSource(url: string): Promise<string> {
  return (await request(`${url}&view=source`)).text();
}

/** Rejects when an HTML file has no preview. */
export async function checkPreview(url: string): Promise<void> {
  await request(url, { method: "HEAD" });
}

/** The address of a page with this HTML, for a frame. */
export async function createPreview(html: string): Promise<string> {
  const response = await request("/api/previews", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ html } satisfies PreviewRequest),
  });
  return ((await response.json()) as PreviewResponse).url;
}

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (response.ok) return response;
  const body: unknown = await response.json().catch(() => null);
  throw new ApiError(response.status, isRecord(body) && typeof body.error === "string" ? body.error : "Kaiba gave no answer");
}
