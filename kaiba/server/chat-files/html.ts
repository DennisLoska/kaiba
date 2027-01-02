import { randomBytes } from "node:crypto";
import { redactSecrets } from "../sessions/redact.ts";

/** The search for secrets holds up the server, for about half a second in a text of a megabyte. */
const MAX_TEXT_CHARS = 256 * 1024;
/** Without pictures, but with the scripts. To take the page apart holds up the server as well. */
const MAX_PAGE_CHARS = 2 * 1024 * 1024;
const PICTURE = /\bdata:(?:image|font)\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g;
const PLACE = /\uE000(\d+)\uE000/g;

/** The source of an HTML file for the page, as `toEntry` is for the text of a session. Null if it is too long. */
export const readableHtml = (source: string): string | null =>
  withoutPictures(source, (text) => (text.length > MAX_TEXT_CHARS ? null : redactSecrets(text)));

/** Most of a large file is its pictures, and they say nothing. So `change` gets the text without them. */
function withoutPictures(source: string, change: (text: string) => string | null): string | null {
  const pictures: string[] = [];
  const text = source.replaceAll("\uE000", "").replace(PICTURE, (picture) => `\uE000${pictures.push(picture) - 1}\uE000`);
  if (text.length > MAX_PAGE_CHARS) return null;
  return change(text)?.replace(PLACE, (_, index: string) => pictures[Number(index)] ?? "") ?? null;
}

/** A page needs two, and one more for each new element. Only a page made to get around this needs all of them. */
const MAX_PASSES = 6;

/** The animations of an SVG can give a link its address later. */
const REMOVED = [
  ...["script", "noscript", "link", "base", "meta[http-equiv]", "iframe", "frame", "object", "embed"],
  ...["set", "animate", "animatetransform", "animatemotion"],
];

/**
 * The HTML without what runs, loads or leads away. `PREVIEW_CSP` and the sandbox of the frame are what keeps
 * it from sending anything. But a browser can open a connection before it asks the policy, for a
 * `preconnect`, a frame or a click on a link, and no policy covers `dns-prefetch`. A `noscript` goes as a whole,
 * because this reads its content as text, while a browser without scripts reads it as elements.
 *
 * What is around a removed element can be a new one: `<<script></script>link ...>`. So it goes on until there
 * is nothing to remove in the very text that the browser gets.
 */
export function stillHtml(html: string): string {
  let text = html;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const next = removeOnce(text);
    if (next === text) return text;
    text = next;
  }
  return text.replaceAll("<", "&lt;");
}

function removeOnce(html: string): string {
  const rewriter = new HTMLRewriter();
  for (const selector of REMOVED) rewriter.on(selector, { element: (element) => void element.remove() });
  rewriter.on("a, area, [href]", {
    element(link) {
      // The address of a picture, which the policy blocks unless the picture is in the page.
      if (["image", "feimage"].includes(link.tagName.toLowerCase())) return;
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
  const page = withoutPictures(source, (text) => {
    const still = removeOnce(text);
    return still.length > MAX_TEXT_CHARS ? null : redactSecrets(still);
  });
  // Again and at the end, because a hidden value or a picture could also have been the start of something
  // around the rest, such as a comment or an attribute.
  return page === null ? null : stillHtml(page);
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
