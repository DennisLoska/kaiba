import type { SummaryShowcase } from "../../shared/contracts.ts";
import { safeHref } from "../lib/links.ts";

export interface TextPart {
  text: string;
  href?: string;
}

/** Splits a plain sentence at the addresses in it that may become a link. */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(/\bhttps:\/\/[^\s<>"`]+/gi)) {
    const url = withoutPunctuation(match[0]);
    if (!safeHref(url)) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push({ text: url, href: url });
    end = match.index + url.length;
  }
  if (end < text.length || parts.length === 0) parts.push({ text: text.slice(end) });
  return parts;
}

/** The dot at the end of a sentence, or a mark around the address, is not part of it. */
function withoutPunctuation(url: string): string {
  const count = (mark: string) => url.split(mark).length;
  // An address may have brackets of its own, like `/Foo_(bar)`.
  const isExtra = url.endsWith(")") ? count(")") > count("(") : /[.,;:!?\]}'*_]$/.test(url);
  return isExtra ? withoutPunctuation(url.slice(0, -1)) : url;
}

export type ShowcaseFilter = "all" | "light" | "dark";

/** An image for any theme belongs to both. */
export const inTheme = (item: SummaryShowcase, filter: ShowcaseFilter) =>
  filter === "all" || item.theme === "any" || item.theme === filter;

/** The theme of the page, unless the showcase has no image that was made for it. */
export function defaultFilter(
  showcase: readonly SummaryShowcase[],
  scheme: "light" | "dark",
): ShowcaseFilter {
  return showcase.some(({ theme }) => theme === scheme) ? scheme : "all";
}
