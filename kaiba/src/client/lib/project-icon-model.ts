/** What a project is called in one or two letters: the first of each of the first two words of its name. */
export function projectInitials(repo: string): string {
  const name = repo.split("/").filter(Boolean).at(-1) ?? "";
  const words = name
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  const initials = words.slice(0, 2).map((word) => [...word][0]!.toUpperCase());
  return initials.join("") || "?";
}

/** Where the logo of an epic is. Null is known to have none, undefined asks the icon route. */
export const projectIconUrl = (epicId: string, url?: string | null): string | null =>
  url === undefined ? `/api/epics/${encodeURIComponent(epicId)}/icon` : url;
