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
  for (const match of text.matchAll(/\bhttps:\/\/[^\s<>"]+/gi)) {
    // The dot at the end of a sentence, or a closing bracket around it, is not part of the address.
    const url = match[0].replace(/[).,;:!?\]}']+$/, "");
    if (!safeHref(url)) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push({ text: url, href: url });
    end = match.index + url.length;
  }
  if (end < text.length || parts.length === 0) parts.push({ text: text.slice(end) });
  return parts;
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
