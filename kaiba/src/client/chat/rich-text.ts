import type { FileUrl } from "./files.ts";

/** What a message consists of. `Markdown` of the kit renders the texts. */
export type Part =
  | { kind: "text"; text: string }
  /** `isComplete` is false while the agent still writes it. */
  | { kind: "html"; code: string; isComplete: boolean }
  /** An HTML file that the text links to. */
  | { kind: "file"; path: string; url: string }
  /** A video file that the text links to. `label` is what the link says, and can be empty. */
  | { kind: "video"; path: string; url: string; label: string };

/** A part of its own for a file that a link or an image names. */
type Linked = Extract<Part, { kind: "file" | "video" }>;

// The fence rule of the kit's Markdown, copied exactly. With another one, a line could count as code
// here and still be rendered as an image there.
const FENCE = /^\s*(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const ATTACHMENT = /(?<=^|\n)\[Attached image "([^\n]*)" is saved at: ([^\n]+)\](?=\n|$)/y;
/** Stands for the "!" of an image that the kit may show, until all others are gone. */
const OWN = "\uE000";
/** A word joiner. It cannot be seen, and parts the two characters that begin an image. */
const JOINER = "\u2060";
/** A link or an image with nothing else in its line. */
const ALONE = /^!?\[([^[\]]*)\]\(((?:[^()]|\([^()]*\))+)\)\s*$/;
/** An address that the kit does not link to, and that is no path: another scheme, or a place in a page. */
const OTHER_ADDRESS = /^(?:#\S*|(?!(?:https?|mailto):)[a-z][a-z0-9+.-]*:(?:\/\/.*|\S*))$/i;
/** A file name with a line, as in `server.ts:12`, which is no scheme. */
const NAME_AND_LINE = /^[^\s/:]*\.[^\s/.:]+(?::\d+)+$/;
/** As deep as the kit reads links in links. */
const MAX_DEPTH = 8;

/**
 * Splits a message into text, HTML and videos, and decides about every image and about every link that the
 * kit cannot show. An image that names a local file gets the address of `urlOf`. Every other one becomes a
 * link, because its address comes from a model and could carry data to another site. The CSP blocks that as
 * well, but would leave a broken picture. A link to a local file is its label and its path, one with another
 * scheme is its label.
 */
export function richParts(markdown: string, urlOf: FileUrl, isMissing: (url: string) => boolean = () => false): Part[] {
  const parts: Part[] = [];
  /** What comes below the text, by path. */
  const files = new Map<string, Linked>();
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
  const isShown = (path: string) => files.has(path) || parts.some((part) => "path" in part && part.path === path);
  const rewrite = (text: string) =>
    rewriteLinks(text, urlOf, isMissing, (part) => {
      if (!isShown(part.path)) files.set(part.path, part);
    })
      // A label can be left at the start of a line, and must not open a block of code there. The lines below
      // would be code for the kit, and the end of the next block would not be one for it.
      .split("\n")
      .map((line) => (FENCE.test(line) ? JOINER + line : line))
      .join("\n");

  const all = markdown.replaceAll(OWN, "").replace(/\r\n?/g, "\n").split("\n");
  for (let at = 0; at < all.length; at += 1) {
    const line = all[at] ?? "";
    const fence = FENCE.exec(line);
    const marker = fence?.[1] ?? fence?.[3];
    if (marker === undefined) {
      const video = isBlank(all[at - 1]) && isBlank(all[at + 1]) ? videoOf(line, urlOf) : null;
      if (video && !isShown(video.path)) {
        endText();
        parts.push(video);
      } else lines.push(line);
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

const isBlank = (line: string | undefined): boolean => (line ?? "").trim() === "";

/** The video of a line that is nothing but a link to it. It plays where the line is. */
function videoOf(line: string, urlOf: FileUrl): Linked | null {
  const [, label = "", address] = ALONE.exec(line) ?? [];
  const file = address === undefined ? null : localFile(address);
  return file?.type === "video" ? { kind: "video", path: file.path, url: urlOf(file.path), label: plain(label) } : null;
}

const plain = (label: string): string => label.replace(/[*`\\]|~~/g, "").trim();

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker.charAt(0).repeat(trimmed.length);
}

/** Text without fenced code. */
function rewriteLinks(text: string, urlOf: FileUrl, isMissing: (url: string) => boolean, onFile: (part: Linked) => void): string {
  const image = (path: string, alt: string): string => {
    const url = urlOf(path);
    return isMissing(url) ? `*Image not available:* ${code(path)}` : `${OWN}[${alt}](${url})`;
  };

  /** Without the "!" of the images that may be shown, which `OWN` still stands for. */
  const walk = (text: string, depth: number): string => {
    const brackets = pairs(text, "[", "]");
    const parens = pairs(text, "(", ")");
    const inner = (label: string) => (depth < MAX_DEPTH ? walk(label, depth + 1) : label);

    /** An HTML file or a video has a part of its own, and leaves its label in the text. */
    const linked = (file: LocalFile, label: string): string => {
      const { path } = file;
      const url = urlOf(path);
      onFile(file.type === "video" ? { kind: "video", path, url, label: plain(label) } : { kind: "file", path, url });
      return label.trim() ? inner(label) : code(path);
    };
    const ofImage = (label: string, address: string): string => {
      const file = localFile(address);
      if (file?.type === "html" || file?.type === "video") return linked(file, label);
      if (file?.type === "image") return image(file.path, label);
      if (file) return `${label.trim() ? `${label}: ` : ""}${code(file.path)}`;
      const name = `Image${label.trim() ? `: ${label}` : ""}`;
      return OTHER_ADDRESS.test(targetOf(address)) ? name : `[${name}](${address})`;
    };
    /** Null for a link that stays as it is. */
    const ofLink = (label: string, address: string): string | null => {
      const file = localFile(address);
      if (file?.type === "html" || file?.type === "video") return linked(file, label);
      const target = targetOf(address);
      const name = label.replaceAll("`", "").trim();
      if (file) {
        if (name !== file.path && !isPathLike(address, file.path)) return null;
        return name === "" || name === file.path || name === target ? code(file.path) : `${inner(label)}: ${code(file.path)}`;
      }
      if (!OTHER_ADDRESS.test(target)) return null;
      return name === "" ? code(target) : inner(label);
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
      let shown: string | null = null;
      if (close !== undefined && end !== undefined) {
        const label = text.slice(open + 1, close);
        const address = text.slice(close + 2, end);
        shown = isImage ? ofImage(label, address) : ofLink(label, address);
      }
      if (shown === null || end === undefined) {
        // What is between the brackets of a link can have an image.
        out += text.slice(at, open + 1);
        at = open + 1;
        continue;
      }
      out += shown;
      at = end + 1;
    }
    return out;
  };

  const out = walk(text, 0);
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

interface LocalFile {
  readonly path: string;
  readonly type: "image" | "video" | "html" | "other";
}

/** The address of a link, without its title and its angle brackets. */
function targetOf(address: string): string {
  const target = address.trim().replace(/\s+(?:"[^"]*"|'[^']*')$/, "");
  return target.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target;
}

/** Whether a link to a local file is meant as one. `handlers[name](event)` is none. */
function isPathLike(address: string, path: string): boolean {
  if (/^(?:<|file:)/i.test(address.trim()) || /^(?:~?|\.\.?)\//.test(path)) return true;
  return !/\s/.test(path) && /\/|\.[a-z0-9]{1,10}(?:[:#].*)?$/i.test(path);
}

/** The path that the address of a link names, or null for an address of another site. */
function localFile(address: string): LocalFile | null {
  let path = targetOf(address).replace(/^file:\/\/(?:localhost)?(?=\/)/i, "");
  if (path === "" || (/^(?:[a-z][a-z0-9+.-]*:|\/\/|[#?\\])/i.test(path) && !NAME_AND_LINE.test(path))) return null;
  path = decoded(path.replace(/\\([\\`*_[\]()#>+.!~|-])/g, "$1"));
  // Only now, as these can be encoded: a new line would begin a text of its own, in which an image could be.
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(path) || path.includes(OWN)) return null;
  if (/\.(?:png|jpe?g|gif|webp|svg)$/i.test(path)) return { path, type: "image" };
  if (/\.(?:mp4|m4v|webm|mov|ogv)$/i.test(path)) return { path, type: "video" };
  return { path, type: /\.html?$/i.test(path) ? "html" : "other" };
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
