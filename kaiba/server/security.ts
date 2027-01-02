import { createHash } from "node:crypto";
import { THEME_INLINE_SCRIPT } from "@pelen/kit/themes";
import type { MiddlewareHandler } from "hono";
import type { AccessResponse, ErrorResponse } from "../src/shared/contracts.ts";
import { parseBoundedInt } from "./fs-util.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_NAME_HEADER } from "../src/shared/uploads.ts";

function cspHash(script: string): string {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}

/**
 * Where the speech models for a browser come from, by the two owners of the repos and not for all of
 * Hugging Face. It redirects to a host of `hf.co`, for which a browser ignores the path.
 */
const MODEL_SOURCES = [
  "https://huggingface.co/istupakov/",
  "https://huggingface.co/onnx-community/",
  "https://*.hf.co",
].join(" ");

export const PAGE_CSP = [
  "default-src 'none'",
  `script-src 'self' ${cspHash(THEME_INLINE_SCRIPT)}`,
  "worker-src 'self'",
  "style-src 'self'",
  // Solid and Kobalte position elements with inline style attributes.
  "style-src-attr 'unsafe-inline'",
  "img-src 'self'",
  // The videos of a chat.
  "media-src 'self'",
  `connect-src 'self' ${MODEL_SOURCES}`,
  "font-src 'self'",
  // The preview of HTML from a chat, which comes with `PREVIEW_CSP`.
  "frame-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * For the one worker that runs the speech models. They are WebAssembly, which the page itself must not
 * run. This allows no "eval" of JavaScript, and the worker gets its models from the page.
 */
export const SPEECH_WORKER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";

/** A worker has the policy of its own file, and not that of the page. */
export const cspOf = (path: string): string =>
  /^\/assets\/ort\.worker-[\w-]+\.js$/.test(path) ? SPEECH_WORKER_CSP : PAGE_CSP;

/** Sandboxed CSP for summary assets so SVGs cannot execute scripts or access the origin. */
export const ASSET_CSP = "default-src 'none'; img-src 'self'; sandbox";

/**
 * For HTML that an agent wrote, in a frame of Kaiba. It can have styles and the pictures that are in it. It
 * runs nothing, loads nothing, sends nothing and has an origin of its own, also when somebody opens it alone.
 */
export const PREVIEW_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  "sandbox",
].join("; ");

const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
};

/**
 * Outermost middleware: guarantees every response (including 4xx/5xx rejections) carries security
 * headers, while preserving stricter route-level CSP (such as ASSET_CSP). Only a page with PREVIEW_CSP can be
 * in a frame, and only in one of Kaiba.
 */
export function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const isPreview = c.res.headers.get("Content-Security-Policy") === PREVIEW_CSP;
    for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
      c.res.headers.set(name, value);
    }
    if (isPreview) c.res.headers.set("X-Frame-Options", "SAMEORIGIN");
    if (!c.res.headers.has("Content-Security-Policy")) {
      c.res.headers.set("Content-Security-Policy", cspOf(c.req.path));
    }
  };
}

interface HostPort {
  readonly hostname: string;
  readonly port: number | null;
}

/**
 * Splits a Host header into a lowercase hostname (IPv6 kept bracketed) and its port.
 * Returns null if missing, malformed, or carrying an out-of-range port.
 * Never reads X-Forwarded-Host.
 */
function parseHostPort(header: string | undefined): HostPort | null {
  const match = /^([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i.exec(header?.trim() ?? "");
  if (!match?.[1]) return null;
  const hostname = match[1].toLowerCase();
  if (match[2] === undefined) return { hostname, port: null };
  const port = parseBoundedInt(match[2], 1, 65535);
  return port === null ? null : { hostname, port };
}

/** Stops DNS rebinding: unknown or missing Host headers receive 421 Misdirected Request. */
export function hostGuard(allowed: ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    const host = parseHostPort(c.req.header("host"));
    if (!host || !allowed.has(host.hostname)) {
      return c.json({ error: "Misdirected request" } satisfies ErrorResponse, 421);
    }
    return next();
  };
}

/**
 * Rejects any request carrying a mismatched Origin header with 403 Forbidden.
 * Compares Origin host against Host header ignoring scheme because TLS terminates at Tailscale Serve.
 */
export function originGuard(): MiddlewareHandler {
  return async (c, next) => {
    const origin = c.req.header("origin");
    if (origin !== undefined && !isSameOriginHost(origin, c.req.header("host"))) {
      return c.json({ error: "Cross-origin request forbidden" } satisfies ErrorResponse, 403);
    }
    return next();
  };
}

interface AllowedWrite {
  readonly method: string;
  /** Has to match the whole path. */
  readonly path: RegExp;
  /** `file` is the bytes of one file, with its type and its name in a header. */
  readonly body: "json" | "audio" | "file" | "none";
  readonly maxBytes: number;
  /** For everybody who can read, as it changes nothing. */
  readonly isForViewers?: boolean;
}

/** A message of MAX_MESSAGE_CHARS characters can need six bytes for each of them in JSON. */
export const MAX_JSON_BYTES = 64 * 1024;
/** The largest body that Kaiba takes: about ten minutes of speech. */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

const json = (method: string, path: RegExp): AllowedWrite => ({
  method,
  path,
  body: "json",
  maxBytes: MAX_JSON_BYTES,
});
const file = (path: RegExp): AllowedWrite => ({ method: "POST", path, body: "file", maxBytes: MAX_UPLOAD_BYTES });
const remove = (path: RegExp): AllowedWrite => ({ method: "DELETE", path, body: "none", maxBytes: 0 });

/** Every write that Kaiba accepts. Anything else is answered with 405. */
export const ALLOWED_WRITES: readonly AllowedWrite[] = [
  json("POST", /^\/api\/sessions\/[0-9a-f]{32}\/(?:messages|interrupt)$/),
  json(
    "POST",
    /^\/api\/epics\/[a-z0-9][a-z0-9._-]{0,63}\/nodes\/[a-z]+(?::|%3[aA])[a-z0-9][a-z0-9._-]{0,63}\/nudge$/,
  ),
  json("POST", /^\/api\/chat$/),
  { method: "POST", path: /^\/api\/chat\/transcribe$/, body: "audio", maxBytes: MAX_AUDIO_BYTES },
  json("PUT", /^\/api\/ai\/settings\/(?:ladders|models)$/),
  // Only loads the list of a provider again.
  json("POST", /^\/api\/ai\/settings\/models$/),
  json("POST", /^\/api\/ai\/(?:actions|messages)\/[0-9a-f]{32}\/(?:confirm|dismiss)$/),
  json("PUT", /^\/api\/autopilot\/settings$/),
  json("POST", /^\/api\/epic-launches$/),
  remove(/^\/api\/epic-launches\/[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/),
  // Files for the agent of a session, and for Kaiba's own chat.
  file(/^\/api\/sessions\/[0-9a-f]{32}\/attachments$/),
  remove(/^\/api\/sessions\/[0-9a-f]{32}\/attachments\/att_[0-9a-f]{32}$/),
  file(/^\/api\/chat\/attachments$/),
  remove(/^\/api\/chat\/attachments\/att_[0-9a-f]{32}$/),
  // The chat removes a conversation that never started, which its attachments can cause.
  remove(/^\/api\/chat\/sessions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  // Keeps the HTML of a message for a few minutes, for the one who looks at it.
  { ...json("POST", /^\/api\/previews$/), isForViewers: true },
  // Its body means nothing, so it can have any.
  { method: "POST", path: /^\/api\/refresh$/, body: "none", maxBytes: 1024, isForViewers: true },
];

const EXPECTED_BODY = {
  json: "application/json",
  audio: "audio",
  file: `a file, with its type and its name in ${UPLOAD_NAME_HEADER}`,
} as const;

/** Whether the type of a body is the expected one. No form of another site can send one of these. */
function hasBodyType(expected: keyof typeof EXPECTED_BODY, header: (name: string) => string | undefined): boolean {
  const mediaType = (header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (expected === "json") return mediaType === "application/json";
  if (expected === "audio") return /^audio\/[a-z0-9.+-]+$/.test(mediaType);
  // Any type of file can be a form's, so the header of Kaiba is what forces the preflight.
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mediaType) && header(UPLOAD_NAME_HEADER) !== undefined;
}

/**
 * Rejects every method other than GET and HEAD with 405, except for `ALLOWED_WRITES`. Those need:
 *
 * - an `Origin`, which `originGuard` has compared with the host by then. A browser sends it with every
 *   POST, so a request without one is no page of Kaiba.
 * - over Tailscale, a user that is in `operators`, except with `isForViewers`.
 * - the right type of body, which another site cannot send without a preflight.
 * - a declared length within the limit. Without `Transfer-Encoding`, a request without a length has no
 *   body, so nothing gets around the limit.
 */
export function writeGuard(operators: readonly string[]): MiddlewareHandler {
  return async (c, next) => {
    const { method } = c.req;
    if (method === "GET" || method === "HEAD") return next();
    const { pathname } = new URL(c.req.url);
    const write = ALLOWED_WRITES.find((one) => one.method === method && one.path.test(pathname));
    if (!write) {
      c.header("Allow", "GET, HEAD");
      return c.json({ error: "Kaiba is read-only" } satisfies ErrorResponse, 405);
    }
    const reject = (status: 403 | 411 | 413 | 415, error: string) =>
      c.json({ error } satisfies ErrorResponse, status);
    if (!isSameOriginHost(c.req.header("origin") ?? "", c.req.header("host"))) {
      return reject(403, "This request needs the Origin of Kaiba");
    }
    if (!write.isForViewers && operatorAccess(c.req.raw.headers, operators) !== "ok") {
      return reject(403, "Only a user in KAIBA_OPERATORS can send from another device");
    }
    if (write.body !== "none" && !hasBodyType(write.body, (name) => c.req.header(name))) {
      return reject(415, `The body must be ${EXPECTED_BODY[write.body]}`);
    }
    if (c.req.header("transfer-encoding") !== undefined) {
      return reject(411, "The body needs a Content-Length");
    }
    const length = c.req.header("content-length");
    if (length !== undefined && parseBoundedInt(length, 0, write.maxBytes) === null) {
      return reject(413, `The body can have at most ${write.maxBytes} bytes`);
    }
    return next();
  };
}

/**
 * Whether a request is from an operator: a direct one from this machine, or one over Tailscale whose
 * login is in `operators`. 401 is for a request without a login.
 */
export function operatorAccess(headers: Headers, operators: readonly string[]): "ok" | 401 | 403 {
  if (!isProxied(headers)) return "ok";
  const user = headers.get("tailscale-user-login")?.trim().toLowerCase();
  if (!user) return 401;
  return operators.some((operator) => operator.toLowerCase() === user) ? "ok" : 403;
}

const NO_WRITE = {
  401: "This request has no Tailscale login",
  403: "This Tailscale login is not in KAIBA_OPERATORS",
} as const;

/** What `GET /api/access` says. It is for everybody, so it never names a login. */
export function describeAccess(headers: Headers, operators: readonly string[]): AccessResponse {
  const access = operatorAccess(headers, operators);
  return {
    can_write: access === "ok",
    via: isProxied(headers) ? "tailnet" : "local",
    reason: access === "ok" ? null : NO_WRITE[access],
  };
}

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Whether the request came through Tailscale Serve or another proxy. Kaiba only listens on loopback, so
 * a direct request is from this machine. Serve sets the forwarding headers itself and removes the
 * identity headers of the client, so one header is enough and its value does not matter.
 */
function isProxied(headers: Headers): boolean {
  const host = parseHostPort(headers.get("host") ?? undefined);
  if (!host || !LOOPBACK_HOSTNAMES.has(host.hostname)) return true;
  return [...headers.keys()].some(
    (name) => name === "forwarded" || name.startsWith("x-forwarded-") || name.startsWith("tailscale-"),
  );
}

function isSameOriginHost(origin: string, hostHeader: string | undefined): boolean {
  const host = parseHostPort(hostHeader);
  if (!host || !/^https?:\/\//i.test(origin) || !URL.canParse(origin)) return false;
  const parsed = new URL(origin);
  const defaultPort = parsed.protocol === "https:" ? 443 : 80;
  const port = host.port === null || host.port === defaultPort ? "" : `:${host.port}`;
  return parsed.host === host.hostname + port;
}
