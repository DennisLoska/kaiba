import type { FileUrl } from "./files.ts";

/** What a message consists of. `Markdown` of the kit renders the texts. */
export type Part =
  | { kind: "text"; text: string }
  /** `isComplete` is false while the agent still writes it. */
  | { kind: "html"; code: string; isComplete: boolean }
  /** An HTML file that the text links to. */
  | { kind: "file"; path: string; url: string };

// The fence rule of the kit's Markdown, copied exactly. With another one, a line could count as code
// here and still be rendered as an image there.
const FENCE = /^\s*(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const ATTACHMENT = /(?<=^|\n)\[Attached image "([^\n]*)" is saved at: ([^\n]+)\](?=\n|$)/y;
/** Stands for the "!" of an image that the kit may show, until all others are gone. */
const OWN = "\uE000";
/** A word joiner. It cannot be seen, and parts the two characters that begin an image. */
const JOINER = "\u2060";

/**
 * Splits a message into text and HTML, and decides about every image. One that names a local file gets the
 * address of `urlOf`. Every other one becomes a link, because its address comes from a model and could carry
 * data to another site. The CSP blocks that as well, but would leave a broken picture.
 */
export function richParts(markdown: string, urlOf: FileUrl, isMissing: (url: string) => boolean = () => false): Part[] {
  const parts: Part[] = [];
  const files = new Map<string, Part>();
  /** Finished lines of the text, and the latest ones, which are no code. */
  let done: string[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length > 0) done.push(rewrite(lines.join("\n")));
    lines = [];
  };
  const endText = () => {
    flush();
    const text = done.join("\n");
    if (text.trim() !== "") parts.push({ kind: "text", text });
    done = [];
  };
  const rewrite = (text: string) =>
    rewriteLinks(text, urlOf, isMissing, (path) => {
      files.set(path, { kind: "file", path, url: urlOf(path) });
    });

  const all = markdown.replaceAll(OWN, "").replace(/\r\n?/g, "\n").split("\n");
  for (let at = 0; at < all.length; at += 1) {
    const line = all[at] ?? "";
    const fence = FENCE.exec(line);
    const marker = fence?.[1] ?? fence?.[3];
    if (marker === undefined) {
      lines.push(line);
      continue;
    }
    const start = at + 1;
    for (at = start; at < all.length && !closes(all[at] ?? "", marker); ) at += 1;
    const language = (fence?.[2] ?? fence?.[4] ?? "").trim().split(/\s+/)[0]?.toLowerCase();
    if (language === "html" || language === "htm") {
      endText();
      parts.push({ kind: "html", code: all.slice(start, at).join("\n"), isComplete: at < all.length });
    } else {
      flush();
      done.push(...all.slice(start - 1, at + 1));
    }
  }
  endText();
  return [...parts, ...files.values()];
}

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker.charAt(0).repeat(trimmed.length);
}

/** Text without fenced code. */
function rewriteLinks(
  text: string,
  urlOf: FileUrl,
  isMissing: (url: string) => boolean,
  onHtmlFile: (path: string) => void,
): string {
  const brackets = pairs(text, "[", "]");
  const parens = pairs(text, "(", ")");
  const image = (path: string, alt: string): string => {
    const url = urlOf(path);
    return isMissing(url) ? `*Image not available:* ${code(path)}` : `${OWN}[${alt}](${url})`;
  };
  let out = "";
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "\\") {
      out += text.slice(at, at + 2);
      at += 2;
      continue;
    }
    if (char === "`") {
      // The kit also knows code over several lines. Here that is text, in which an image is safe, too.
      const end = text.indexOf("`", at + 1);
      const isCode = end > at + 1 && !text.slice(at, end).includes("\n");
      out += text.slice(at, isCode ? end + 1 : at + 1);
      at = isCode ? end + 1 : at + 1;
      continue;
    }
    const isImage = char === "!" && text.charAt(at + 1) === "[";
    const open = isImage ? at + 1 : at;
    if (text.charAt(open) !== "[") {
      out += char;
      at += 1;
      continue;
    }
    ATTACHMENT.lastIndex = at;
    const attachment = ATTACHMENT.exec(text);
    const attached = attachment && localFile(attachment[2] ?? "");
    if (attachment && attached?.type === "image") {
      out += image(attached.path, (attachment[1] ?? "").replace(/[[\]\\]/g, ""));
      at += attachment[0].length;
      continue;
    }
    const close = brackets.get(open);
    const end = close !== undefined && text.charAt(close + 1) === "(" ? parens.get(close + 1) : undefined;
    const address = close !== undefined && end !== undefined ? text.slice(close + 2, end) : undefined;
    const file = address === undefined ? null : localFile(address);
    if (address === undefined || end === undefined || (!isImage && file?.type !== "html")) {
      // What is between the brackets of a link can have an image.
      out += text.slice(at, open + 1);
      at = open + 1;
      continue;
    }
    const label = text.slice(open + 1, close);
    if (file?.type === "html") {
      onHtmlFile(file.path);
      out += label.trim() ? rewriteLinks(label, urlOf, isMissing, onHtmlFile) : code(file.path);
    } else if (file?.type === "image") out += image(file.path, label);
    else if (file) out += `${label.trim() ? `${label}: ` : ""}${code(file.path)}`;
    else out += `[Image${label.trim() ? `: ${label}` : ""}](${address})`;
    at = end + 1;
  }
  // After the links, because `!![a](b)` has just become a new image.
  const last = out.lastIndexOf("](");
  return out.replace(/!\[/g, (found, index: number) => (index < last ? `!${JOINER}[` : found)).replaceAll(OWN, "!");
}

const code = (path: string): string => `\`${path.replaceAll("`", "'")}\``;

/** Where each open bracket ends. The kit pairs them in the same way. */
function pairs(text: string, open: string, close: string): Map<number, number> {
  const found = new Map<number, number>();
  const stack: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (char === "\\") at += 1;
    else if (char === open) stack.push(at);
    else if (char === close) {
      const start = stack.pop();
      if (start !== undefined) found.set(start, at);
    }
  }
  return found;
}

/** The path that the address of a link names, or null for an address of another site. */
function localFile(address: string): { path: string; type: "image" | "html" | "other" } | null {
  let path = address.trim().replace(/\s+(?:"[^"]*"|'[^']*')$/, "");
  if (path.startsWith("<") && path.endsWith(">")) path = path.slice(1, -1);
  path = path.replace(/^file:\/\/(?:localhost)?(?=\/)/i, "");
  if (path === "" || /^(?:[a-z][a-z0-9+.-]*:|\/\/|[#?\\])/i.test(path)) return null;
  path = decoded(path.replace(/\\([\\`*_[\]()#>+.!~|-])/g, "$1"));
  // Only now, as these can be encoded: a new line would begin a text of its own, in which an image could be.
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(path) || path.includes(OWN)) return null;
  if (/\.(?:png|jpe?g|gif|webp|svg)$/i.test(path)) return { path, type: "image" };
  return { path, type: /\.html?$/i.test(path) ? "html" : "other" };
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
