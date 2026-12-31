import { createHash } from "node:crypto";
import { THEME_INLINE_SCRIPT } from "@pelen/kit/themes";
import type { MiddlewareHandler } from "hono";
import type { ErrorResponse } from "../src/shared/contracts.ts";
import { parseBoundedInt } from "./fs-util.ts";

function cspHash(script: string): string {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}

export const PAGE_CSP = [
  "default-src 'none'",
  `script-src 'self' ${cspHash(THEME_INLINE_SCRIPT)}`,
  "style-src 'self'",
  // Solid and Kobalte position elements with inline style attributes.
  "style-src-attr 'unsafe-inline'",
  "img-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Sandboxed CSP for summary assets so SVGs cannot execute scripts or access the origin. */
export const ASSET_CSP = "default-src 'none'; img-src 'self'; sandbox";

const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/**
 * Outermost middleware: guarantees every response (including 4xx/5xx rejections) carries security
 * headers, while preserving stricter route-level CSP (such as ASSET_CSP).
 */
export function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
      c.res.headers.set(name, value);
    }
    if (!c.res.headers.has("Content-Security-Policy")) {
      c.res.headers.set("Content-Security-Policy", PAGE_CSP);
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

/** Rejects every HTTP method other than GET and HEAD with 405 Method Not Allowed. */
export function readOnlyGuard(): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    c.header("Allow", "GET, HEAD");
    return c.json({ error: "Kaiba is read-only" } satisfies ErrorResponse, 405);
  };
}

function isSameOriginHost(origin: string, hostHeader: string | undefined): boolean {
  const host = parseHostPort(hostHeader);
  if (!host || !/^https?:\/\//i.test(origin) || !URL.canParse(origin)) return false;
  const parsed = new URL(origin);
  const defaultPort = parsed.protocol === "https:" ? 443 : 80;
  const port = host.port === null || host.port === defaultPort ? "" : `:${host.port}`;
  return parsed.host === host.hostname + port;
}
