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

/** Stands before each tag that the rewriter has read. */
const MARK = "\uE000";
const START = /(\uE000)?<(?=[a-z])/gi;
/** With so many, half of them opened and half closed without a start, one pass takes a quarter of a second. */
const MAX_TAGS = 30_000;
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
  let text = html.replaceAll(MARK, "");
  for (let pass = 0; pass < MAX_PASSES && hasFewTags(text); pass += 1) {
    const next = removeOnce(text);
    if (next === text) return withoutUnread(text);
    text = next;
  }
  return text.replaceAll("<", "&lt;");
}

const hasFewTags = (html: string): boolean => html.split("<").length <= MAX_TAGS;

/**
 * The rewriter knows no tree of the elements, so it can take for a text what a browser takes for a tag, as in
 * `<template><col><style></template><link ...>`. This leaves no start of a tag but those that it has read. Both
 * read the same from there to the end of the tag, so a browser cannot find another element, or another address.
 */
function withoutUnread(html: string): string {
  let style = "";
  return new HTMLRewriter()
    .on("*", { element: (element) => void element.before(MARK, { html: true }) })
    .on("style", {
      // It comes in pieces. CSS has an escape of its own, and a picture in it can be an SVG.
      text(piece) {
        style += piece.text;
        if (!piece.lastInTextNode) return void piece.remove();
        piece.replace(style.replace(/<(?=[a-z])/gi, "\\3c "), { html: true });
        style = "";
      },
    })
    .transform(html)
    .replace(START, (_, mark: string | undefined) => (mark ? "<" : "&lt;"))
    .replaceAll(MARK, "");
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
    if (!hasFewTags(text)) return null;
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
