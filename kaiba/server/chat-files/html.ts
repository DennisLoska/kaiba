import { randomBytes } from "node:crypto";
import { redactSecrets } from "../sessions/redact.ts";

/** The search for secrets holds up the server, for about half a second in a text of a megabyte. */
const MAX_TEXT_CHARS = 256 * 1024;
const PICTURE = /\bdata:(?:image|font)\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g;
const PLACE = /\uE000(\d+)\uE000/g;

/** The source of an HTML file for the page, as `toEntry` is for the text of a session. Null if it is too long. */
export function readableHtml(source: string): string | null {
  // Most of a large file is its pictures, and they say nothing.
  const pictures: string[] = [];
  const text = source.replaceAll("\uE000", "").replace(PICTURE, (picture) => `\uE000${pictures.push(picture) - 1}\uE000`);
  if (text.length > MAX_TEXT_CHARS) return null;
  return redactSecrets(text).replace(PLACE, (_, index: string) => pictures[Number(index)] ?? "");
}

/**
 * The HTML without what runs, loads or leads away. `PREVIEW_CSP` and the sandbox of the frame are what keeps
 * it from sending anything. But a browser can open a connection before it asks the policy, for a
 * `preconnect`, a frame or a click on a link, and no policy covers `dns-prefetch`. A `noscript` goes as a whole,
 * because this reads its content as text, while a browser without scripts reads it as elements.
 */
export function stillHtml(html: string): string {
  const rewriter = new HTMLRewriter();
  for (const selector of ["script", "noscript", "link", "base", "meta[http-equiv]", "iframe", "frame", "object", "embed"]) {
    rewriter.on(selector, { element: (element) => void element.remove() });
  }
  rewriter.on("a, area", {
    element(link) {
      link.removeAttribute("ping");
      for (const name of ["href", "xlink:href"]) {
        // It still looks like a link, and a place in the page is no other address.
        if (link.hasAttribute(name) && !link.getAttribute(name)?.startsWith("#")) link.setAttribute(name, "#");
      }
    },
  });
  return rewriter.transform(html);
}

/** The same for a file. Secrets are searched without the scripts, as a hidden value can take the end of one with it. */
export function previewOfFile(source: string): string | null {
  const html = readableHtml(stillHtml(source));
  // Again, because that could also have been the start of a comment around something else.
  return html === null ? null : stillHtml(html);
}

export const MAX_PREVIEWS = 32;
export const PREVIEW_MS = 10 * 60_000;
export const PREVIEW_ID = /^[0-9a-f]{32}$/;

export interface Previews {
  /** The ID of the page. */
  add(html: string): string;
  get(id: string): string | null;
}

/**
 * HTML from a message, for the moment in which somebody looks at it. It needs an address of its own: a frame
 * without one has the policy of the page around it, and that allows no styles.
 */
export function createPreviews(now: () => number = Date.now): Previews {
  const pages = new Map<string, { readonly html: string; readonly at: number }>();
  return {
    add(html) {
      const id = randomBytes(16).toString("hex");
      pages.set(id, { html: stillHtml(html), at: now() });
      for (const old of [...pages.keys()].slice(0, -MAX_PREVIEWS)) pages.delete(old);
      return id;
    },
    get(id) {
      const page = pages.get(id);
      return page && now() - page.at <= PREVIEW_MS ? page.html : null;
    },
  };
}
