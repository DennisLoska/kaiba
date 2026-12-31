const PROTOCOLS = ["https:", "t3-thread:"];

/**
 * `url` when it may become a link, otherwise `undefined`. The URLs of an epic come from files and from
 * GitHub, so every link to one goes through this function.
 */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  return PROTOCOLS.includes(new URL(url).protocol) ? url : undefined;
}
