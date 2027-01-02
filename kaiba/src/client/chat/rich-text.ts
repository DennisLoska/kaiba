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
const ATTACHMENT = /(?<=^|\n)\[Attached (?:image|file) "([^\n]*)" is saved at: ([^\n]+)\](?=\n|$)/y;
/** The quote rule of the kit's Markdown. */
const QUOTE = /^\s{0,3}>\s?(.*)$/;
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
/** What ends an address: spaces, what can stand around it, and characters that cannot be seen. */
const URL_END = /[\s<>"`|\u200b-\u200f\u202a-\u202e\u2060-\u2069\ue000\ufeff]/;
const ADDRESS = /https?:\/\//iy;
const ANGLED = new RegExp(`<((?:https?://|mailto:)(?:(?!${URL_END.source}).)+)>`, "iy");
/** Brackets in an address, as in `?a[]=1` or around an IPv6 host, which are no link. */
const URL_BRACKETS = /\[[^\s[\]<>"`|()]*\](?!\()/y;
/** What belongs to the sentence or to Markdown, when an address ends with it. */
const TRAILING = /[.,:;!?'*_~…。，、；：！？）】」』”’»]/;
/** The marks that a backslash takes the meaning of, for the kit. */
const ESCAPABLE = "\\`*_[]()#>-+.!~|";
// The other rules by which the kit cuts a text into blocks, as it has them.
const HEADING = /^(\s{0,3}#{1,6}\s+)(.*?)(?:\s+#+)?\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d{1,9}[.)]\s+(.*)$/;
const DIVIDER = /^:?-+:?$/;

/**
 * Splits a message into text, HTML and videos, and decides about every image and about every link that the
 * kit cannot show. An image that names a local file gets the address of `urlOf`. Every other one becomes a
 * link, because its address comes from a model and could carry data to another site. The CSP blocks that as
 * well, but would leave a broken picture. A link to a local file is its label and its path, one with another
 * scheme is its label. A bare address becomes a link.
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
  const rewrite = (text: string) => {
    const shown = rewriteLinks(text, urlOf, isMissing, (part) => {
      if (!isShown(part.path)) files.set(part.path, part);
    })
      // A label can be left at the start of a line, and must not open a block of code there. The lines below
      // would be code for the kit, and the end of the next block would not be one for it.
      .split("\n")
      .map((line) => (FENCE.test(line) ? JOINER + line : line))
      .join("\n");
    return onlyOwnImages(autolinked(shown));
  };

  const all = markdown.replaceAll(OWN, "").replace(/\r\n?/g, "\n").split("\n");
  for (let at = 0; at < all.length; at += 1) {
    const line = all[at] ?? "";
    const fence = FENCE.exec(line);
    const marker = fence?.[1] ?? fence?.[3];
    if (marker === undefined) {
      const video = isBlank(all[at - 1]) && isBlank(all[at + 1]) ? videoOf(line, urlOf) : null;
      if (video && !isShown(video.path)) {
        endText();
        // The text before can name it, and it plays here.
        files.delete(video.path);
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

/** The label of a video as words, for its caption. A thumbnail or a link in it says what its own label says. */
const plain = (label: string): string =>
  label
    .replace(/!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/[*`\\]|~~/g, "")
    .trim();

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker.charAt(0).repeat(trimmed.length);
}

/**
 * Which of these lines the kit shows as code. Text has no fence of its own here, but the kit also reads one
 * inside a quote, where a ">" is before it.
 */
function codeLines(lines: readonly string[], depth = 0): boolean[] {
  const isCode = lines.map(() => false);
  for (let at = 0; at < lines.length; at += 1) {
    const fence = FENCE.exec(lines[at] ?? "");
    const marker = fence?.[1] ?? fence?.[3];
    if (marker !== undefined) {
      do {
        isCode[at] = true;
        at += 1;
      } while (at < lines.length && !closes(lines[at] ?? "", marker));
      if (at < lines.length) isCode[at] = true;
      continue;
    }
    const quoted: string[] = [];
    for (let next = at, quote: RegExpExecArray | null; depth < MAX_DEPTH && (quote = QUOTE.exec(lines[next] ?? "")); next += 1) {
      quoted.push(quote[1] ?? "");
    }
    if (quoted.length === 0) continue;
    codeLines(quoted, depth + 1).forEach((code, index) => {
      isCode[at + index] = code;
    });
    at += quoted.length - 1;
  }
  return isCode;
}

/** The same for each character of a text. */
function codeChars(text: string): Uint8Array {
  const isCode = new Uint8Array(text.length);
  const lines = text.split("\n");
  let at = 0;
  codeLines(lines).forEach((code, index) => {
    const end = at + (lines[index] ?? "").length;
    if (code) isCode.fill(1, at, end);
    at = end + 1;
  });
  return isCode;
}

/** Text without fenced code. */
function rewriteLinks(text: string, urlOf: FileUrl, isMissing: (url: string) => boolean, onFile: (part: Linked) => void): string {
  const image = (path: string, alt: string): string => {
    const url = urlOf(path);
    return isMissing(url) ? `*Image not available:* ${code(path)}` : `${OWN}[${alt}](${url})`;
  };

  const isQuotedCode = codeChars(text);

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
    /** Null for one that stays as it is. Code keeps its links, but no image of another site. */
    const ofImage = (label: string, address: string, isCode: boolean): string | null => {
      const file = localFile(address);
      if (file?.type === "html" || file?.type === "video") return isCode ? null : linked(file, label);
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
      if (attachment && (attached?.type === "image" || attached?.type === "video")) {
        const name = (attachment[1] ?? "").replace(/[[\]\\]/g, "");
        if (attached.type === "image") out += image(attached.path, name);
        else onFile({ kind: "video", path: attached.path, url: urlOf(attached.path), label: name });
        at += attachment[0].length;
        continue;
      }
      const close = brackets.get(open);
      const end = close !== undefined && text.charAt(close + 1) === "(" ? parens.get(close + 1) : undefined;
      let shown: string | null = null;
      if (close !== undefined && end !== undefined) {
        const label = text.slice(open + 1, close);
        const address = text.slice(close + 2, end);
        // Only the text itself has the places of `isQuotedCode`, and no label of a link in code is walked.
        const isCode = depth === 0 && isQuotedCode[at] === 1;
        if (isImage) shown = ofImage(label, address, isCode);
        else if (!isCode) shown = ofLink(label, address);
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

  return walk(text, 0);
}

/**
 * Without the "!" of every image but the ones that may be shown, which `OWN` still stands for. It runs when
 * all links are made, because `!![a](b)` becomes a new image, and so does a "!" before an address.
 */
function onlyOwnImages(text: string): string {
  const last = text.lastIndexOf("](");
  return text.replace(/!\[/g, (found, index: number) => (index < last ? `!${JOINER}[` : found)).replaceAll(OWN, "!");
}

const code = (path: string): string => `\`${path.replaceAll("`", "'")}\``;

/**
 * Makes links of the bare addresses, and of those in angle brackets, which the kit shows as they are. Code
 * and what is a link already stay.
 */
function autolinked(text: string): string {
  const lines = text.split("\n");
  const whole = lines.map((line, index): Stretch => ({ line: index, from: 0, to: line.length }));
  /** For each line, what replaces which of its stretches, from left to right. */
  const changes = lines.map((): (Stretch & { shown: string })[] => []);
  for (const block of inlineTexts(whole, lines)) {
    // A link has no end of a line, so the lines of the block stay as many.
    const shown = linkAddresses(block.map(({ line, from, to }) => (lines[line] ?? "").slice(from, to)).join("\n")).split("\n");
    block.forEach((stretch, index) => void changes[stretch.line]?.push({ ...stretch, shown: shown[index] ?? "" }));
  }
  return lines
    .map((line, index) => {
      let out = "";
      let at = 0;
      for (const { from, to, shown } of changes[index] ?? []) {
        out += line.slice(at, from) + shown;
        at = to;
      }
      return out + line.slice(at);
    })
    .join("\n");
}

/** A part of one line. */
interface Stretch {
  readonly line: number;
  readonly from: number;
  readonly to: number;
}

/**
 * The texts in which the kit reads code and links, cut as the kit cuts them: each is a paragraph, an item of
 * a list, a heading or a cell of a table, as the stretches of the lines that it is made of.
 */
function inlineTexts(lines: readonly Stretch[], source: readonly string[], depth = 0): Stretch[][] {
  const found: Stretch[][] = [];
  const read = (at: number): string => {
    const stretch = lines[at];
    return stretch ? (source[stretch.line] ?? "").slice(stretch.from, stretch.to) : "";
  };
  /** The stretch of a line, or a part of it. */
  const part = (at: number, from = 0, to = read(at).length): Stretch => {
    const stretch = lines[at] as Stretch;
    return { line: stretch.line, from: stretch.from + from, to: stretch.from + to };
  };
  const tail = (at: number, words = ""): Stretch => part(at, read(at).length - words.length);
  const isTable = (at: number) => at + 1 < lines.length && startsTable(read(at), read(at + 1));
  const startsBlock = (line: string) => [FENCE, HEADING, RULE, QUOTE, BULLET, NUMBERED].some((rule) => rule.test(line));
  const addCells = (at: number) => {
    for (const [from, to] of cells(read(at))) found.push([part(at, from, to)]);
  };

  let at = 0;
  while (at < lines.length) {
    const line = read(at);
    const fence = FENCE.exec(line);
    const marker = fence?.[1] ?? fence?.[3];
    const heading = HEADING.exec(line);
    if (isBlank(line)) at += 1;
    else if (marker !== undefined) {
      for (at += 1; at < lines.length && !closes(read(at), marker); ) at += 1;
      at += 1;
    } else if (heading) {
      const [, marks = "", words = ""] = heading;
      found.push([part(at, marks.length, marks.length + words.length)]);
      at += 1;
    } else if (RULE.test(line)) at += 1;
    else if (QUOTE.test(line)) {
      const quoted: Stretch[] = [];
      for (let quote: RegExpExecArray | null; at < lines.length && (quote = QUOTE.exec(read(at))); at += 1) {
        quoted.push(tail(at, quote[1]));
      }
      if (depth < MAX_DEPTH) found.push(...inlineTexts(quoted, source, depth + 1));
      else found.push(quoted);
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const rule = NUMBERED.test(line) ? NUMBERED : BULLET;
      let item: Stretch[] = [];
      for (; at < lines.length; at += 1) {
        const current = read(at);
        const next = rule.exec(current);
        if (next) {
          item = [tail(at, next[1])];
          found.push(item);
        } else if (isBlank(current)) {
          let after = at;
          while (after < lines.length && isBlank(read(after))) after += 1;
          if (!rule.test(read(after))) break;
          at = after - 1;
        } else if (/^\s+\S/.test(current) && !startsBlock(current)) item.push(part(at));
        else break;
      }
    } else if (isTable(at)) {
      addCells(at);
      for (at += 2; at < lines.length && !isBlank(read(at)) && !startsBlock(read(at)) && read(at).includes("|"); at += 1) {
        addCells(at);
      }
    } else {
      const paragraph = [part(at)];
      for (at += 1; at < lines.length && !isBlank(read(at)) && !startsBlock(read(at)) && !isTable(at); at += 1) {
        paragraph.push(part(at));
      }
      found.push(paragraph);
    }
  }
  return found;
}

/** Where the cells of a table row are in it, with what is empty before and after the outer marks. */
function cells(row: string): [number, number][] {
  const found: [number, number][] = [];
  let from = 0;
  for (let at = 0; at < row.length; at += 1) {
    if (row[at] === "\\" && (row[at + 1] === "\\" || row[at + 1] === "|")) at += 1;
    else if (row[at] === "|") {
      found.push([from, at]);
      from = at + 1;
    }
  }
  found.push([from, row.length]);
  return found;
}

/** Whether these are the head of a table and the line below it. */
function startsTable(head: string, below: string): boolean {
  if (!head.includes("|") || !below.includes("|")) return false;
  /** Without the empty ones outside of the outer marks. */
  const inner = (row: string): string[] => {
    const text = row.trim();
    const all = cells(text).map(([from, to]) => text.slice(from, to).trim());
    if (text.startsWith("|")) all.shift();
    if (text.length > 1 && text.endsWith("|") && all.at(-1) === "") all.pop();
    return all;
  };
  const dividers = inner(below);
  return inner(head).length === dividers.length && dividers.every((cell) => DIVIDER.test(cell));
}

/** The same for the text of one block. */
function linkAddresses(text: string): string {
  const taken = takenPlaces(text);
  let out = "";
  let at = 0;
  const keep = (end: number) => {
    out += text.slice(at, end);
    at = end;
  };
  const add = (link: string, end: number) => {
    let slashes = 0;
    while (text[at - 1 - slashes] === "\\") slashes += 1;
    // A "\" before it would take the "[" its meaning.
    out += slashes % 2 === 1 ? JOINER + link : link;
    at = end;
  };
  /** A link for what ends here, unless it runs into code or a link, or would cut a pair. */
  const linkUpTo = (url: string, end: number) => {
    const source = text.slice(at, end);
    return taken.subarray(at, end).includes(1) || !isWhole(source) ? null : linkTo(url, /\\[()]/.test(source));
  };
  while (at < text.length) {
    const char = text.charAt(at);
    ADDRESS.lastIndex = at;
    if (char === "\\") keep(at + 2);
    else if (taken[at] === 1) keep(at + 1);
    else if (char === "<") {
      ANGLED.lastIndex = at;
      const url = ANGLED.exec(text)?.[1];
      const end = ANGLED.lastIndex;
      const link = url === undefined ? null : linkUpTo(url, end);
      if (link === null) keep(at + 1);
      else add(link, end);
    } else if (ADDRESS.test(text) && !/[a-z0-9]/i.test(text.charAt(at - 1))) {
      const { url, end, next } = readAddress(text, at);
      const link = linkUpTo(url, end);
      if (link === null) keep(next);
      else add(link, end);
    } else keep(at + 1);
  }
  return out;
}

/**
 * The places of a text where an address stays as it is: in a link, and in code. Rather no link than one in code
 * or in another link.
 */
function takenPlaces(text: string): Uint8Array {
  const taken = new Uint8Array(text.length);
  const brackets = pairs(text, "[", "]");
  const parens = pairs(text, "(", ")");
  const links = [...brackets].flatMap(([open, close]) => {
    const end = text.charAt(close + 1) === "(" ? parens.get(close + 1) : undefined;
    return end === undefined ? [] : [{ open, end: end + 1 }];
  });
  // From left to right, so that links in links are filled once.
  let filled = 0;
  for (const { open, end } of links.sort((one, other) => one.open - other.open)) {
    if (end > filled) taken.fill(1, Math.max(open, filled), end);
    filled = Math.max(filled, end);
  }
  markKitPlaces(taken, text);
  // In a link the "*" and "~" of its address are no marks anymore, so the text can read differently then.
  const unmarked = /[*~]/.test(text) ? withoutAddressMarks(text) : text;
  if (unmarked !== text) markKitPlaces(taken, unmarked);
  return taken;
}

/**
 * Marks what the kit shows as code, and what is a link or an image to it. Its italics and struck text can end at
 * a mark in code, and then it pairs the backticks anew, so this reads a text in the way of its parser.
 */
function markKitPlaces(taken: Uint8Array, text: string, offset = 0, depth = 0): void {
  const brackets = pairs(text, "[", "]");
  const parens = pairs(text, "(", ")");
  const starCloser = starCloserFinder(text);
  const strikeCloser = strikeCloserFinder(text);
  /** Whether italics or struck text can begin here. */
  const opens = (from: number) => depth < MAX_DEPTH && !isSpace(text.charAt(from));
  const inner = (from: number, to: number) => markKitPlaces(taken, text.slice(from, to), offset + from, depth + 1);
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    const next = text.charAt(at + 1);
    if (char === "\\" && next !== "" && ESCAPABLE.includes(next)) {
      at += 2;
      continue;
    }
    if (char === "`") {
      const end = text.indexOf("`", at + 1);
      if (end > at + 1) {
        taken.fill(1, offset + at, offset + end + 1);
        at = end + 1;
        continue;
      }
    }
    if (char === "~" && next === "~") {
      const from = at + 2;
      const closer = opens(from) ? strikeCloser(from) : -1;
      at = from;
      if (closer > from) {
        inner(from, closer);
        at = closer + 2;
      }
      continue;
    }
    if (char === "*") {
      const run = Math.max(1, starRun(text, at));
      const from = at + run;
      at = from;
      for (let need = opens(from) ? Math.min(run, 3) : 0; need > 0; need -= 1) {
        const closer = starCloser(from, need);
        if (closer === -1) continue;
        inner(from, closer);
        at = closer + need;
        break;
      }
      continue;
    }
    const open = char === "!" && next === "[" ? at + 1 : at;
    const close = text.charAt(open) === "[" ? brackets.get(open) : undefined;
    const end = close !== undefined && text.charAt(close + 1) === "(" ? parens.get(close + 1) : undefined;
    if (end === undefined) {
      at += 1;
      continue;
    }
    taken.fill(1, offset + at, offset + end + 1);
    at = end + 1;
  }
}

const isSpace = (char: string): boolean => char === "" || /\s/.test(char);

/** How many "*" begin here. */
function starRun(text: string, start: number): number {
  let slashes = 0;
  while (text[start - 1 - slashes] === "\\") slashes += 1;
  if (slashes % 2 === 1) return 0;
  let end = start;
  while (text[end] === "*") end += 1;
  return end - start;
}

/** Where italics or bold that begin at `from` end, as the kit finds it. */
function starCloserFinder(text: string): (from: number, need: number) => number {
  /** From where there is none, so that a text with many "*" is not read again and again. */
  const none = [Infinity, Infinity, Infinity, Infinity];
  return (from, need) => {
    if (from >= (none[need] ?? 0)) return -1;
    let at = from;
    while (at < text.length) {
      const char = text.charAt(at);
      if (char === "\\") at += ESCAPABLE.includes(text.charAt(at + 1)) ? 2 : 1;
      else if (char !== "*") at += 1;
      else {
        const run = starRun(text, at);
        const fits = need === 1 ? run !== 2 : run >= need;
        if (fits && !isSpace(text.charAt(at - 1))) return at + run - need;
        at += run;
      }
    }
    none[need] = from;
    return -1;
  };
}

/** Where struck text that begins at `from` ends, as the kit finds it. */
function strikeCloserFinder(text: string): (from: number) => number {
  let none = Infinity;
  return (from) => {
    if (from >= none) return -1;
    let at = from;
    while (at < text.length - 1) {
      const char = text.charAt(at);
      if (char === "~" && text[at + 1] === "~" && !isSpace(text.charAt(at - 1))) return at;
      at += char === "\\" && ESCAPABLE.includes(text.charAt(at + 1)) ? 2 : 1;
    }
    none = from;
    return -1;
  };
}

/** The text with another letter for each "*" and "~" of its addresses. */
function withoutAddressMarks(text: string): string {
  const chars = text.split("");
  const starts = /https?:\/\/|mailto:/gi;
  for (let found = starts.exec(text); found; found = starts.exec(text)) {
    const { end, next } = readAddress(text, found.index);
    for (let at = found.index; at < end; at += 1) if (chars[at] === "*" || chars[at] === "~") chars[at] = "x";
    starts.lastIndex = Math.max(next, starts.lastIndex);
  }
  return chars.join("");
}

/**
 * Whether each "[" and "(" of it ends in it, and no other one does. Then a link of it leaves the pairs around it
 * as they are.
 */
function isWhole(source: string): boolean {
  let brackets = 0;
  let parens = 0;
  for (let at = 0; at < source.length && brackets >= 0 && parens >= 0; at += 1) {
    const char = source.charAt(at);
    if (char === "\\") at += 1;
    else if (char === "[") brackets += 1;
    else if (char === "]") brackets -= 1;
    else if (char === "(") parens += 1;
    else if (char === ")") parens -= 1;
  }
  return brackets === 0 && parens === 0;
}

/**
 * The address that starts here, without its escapes. `end` is where it ends in the text, without what only
 * stands behind it, and `next` is where the search for it ended.
 */
function readAddress(text: string, start: number): { url: string; end: number; next: number } {
  const chars: string[] = [];
  /** Where each of them ends in the text. */
  const ends: number[] = [];
  /** How many of the "(" have no ")". */
  let open = 0;
  let at = start;
  while (at < text.length) {
    URL_BRACKETS.lastIndex = at;
    const group = URL_BRACKETS.exec(text)?.[0];
    if (group !== undefined) {
      for (const char of group) {
        chars.push(char);
        at += char.length;
        ends.push(at);
      }
      continue;
    }
    let char = text.charAt(at);
    const marked = text.charAt(at + 1);
    // Before a mark that ends the address, the "\" belongs to that mark.
    if (char === "\\" && URL_END.test(marked)) break;
    const isEscape = char === "\\" && marked !== "" && ESCAPABLE.includes(marked);
    if (isEscape) char = marked;
    else if (char === "[" || char === "]") break;
    if (URL_END.test(char)) break;
    at += isEscape ? 2 : 1;
    chars.push(char);
    ends.push(at);
    if (char === "(") open += 1;
    else if (char === ")") open -= 1;
  }
  let length = chars.length;
  for (; length > 0; length -= 1) {
    const last = chars[length - 1] ?? "";
    if (last === ")" && open < 0) open += 1;
    else if (!TRAILING.test(last)) break;
  }
  return { url: chars.slice(0, length).join(""), end: ends[length - 1] ?? start, next: at };
}

/** A link of the kit to a bare address, or null for one that it would not link to. */
function linkTo(url: string, escapesParens: boolean): string | null {
  if (!URL.canParse(url)) return null;
  // A browser reads a "\" as "/". Encoded, it would be part of a name, which can move the host.
  const target = url.includes("\\") ? new URL(url).href : url;
  // The brackets around an IPv6 host have to stay.
  const [, host = "", rest = target] = /^([a-z]+:\/\/\[[0-9a-f:.]+\])(.*)$/i.exec(target) ?? [];
  // Without what the kit could read as a mark, also from a link or from italics around this one.
  const encoded = (marks: string) => [...marks].map((mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`).join("");
  const href = host + rest.replace(/[\\`*[\]()<>|]|~~/g, encoded);
  if (!URL.canParse(href) || new URL(href).host !== new URL(url).host) return null;
  // The label keeps each "\(" and "\)" an escape, which the kit does not pair.
  return `[${url.replace(escapesParens ? /[\\`*~![\]()]/g : /[\\`*~![\]]/g, "\\$&")}](${href})`;
}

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
  // An encoded space is one of a name, a written one is one between words.
  return !/\s/.test(targetOf(address)) && /\/|\.[a-z0-9]{1,10}(?:[:#].*)?$/i.test(path);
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
