import type { CiState, PrState } from "../../src/shared/contracts.ts";

/** A pull request as a source last saw it. */
export interface SeenPr {
  readonly state: PrState;
  readonly checks: CiState;
  readonly mergedAt: string | null;
  readonly syncedAt: string;
}

export interface PrName {
  /** As `owner/repo`, in lower case. */
  readonly repo: string;
  readonly number: number;
}

/** Null for a URL that is not one of a pull request on GitHub. */
export function parsePrUrl(url: string): PrName | null {
  const [, repo, number] = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,9})(?:[/?#].*)?$/.exec(url) ?? [];
  return repo && number ? { repo: repo.toLowerCase(), number: Number(number) } : null;
}

export type IssueName = PrName;

/** The same for the URL of an issue. */
export function parseIssueUrl(url: string): IssueName | null {
  const [, repo, number] = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d{1,9})(?:[/?#].*)?$/.exec(url) ?? [];
  return repo && number ? { repo: repo.toLowerCase(), number: Number(number) } : null;
}

export const prKey = ({ repo, number }: PrName): string => `${repo}#${number}`;

/** The words of T3 Code and of GitHub. */
const PR_WORDS: Readonly<Record<string, PrState>> = { open: "open", merged: "merged", closed: "closed" };
const CHECK_WORDS: Readonly<Record<string, CiState>> = {
  passing: "passed",
  success: "passed",
  failing: "failed",
  failure: "failed",
  error: "failed",
  pending: "pending",
  expected: "pending",
};
const wordOf = <T>(words: Readonly<Record<string, T>>, value: unknown): T | undefined => {
  const word = typeof value === "string" ? value.toLowerCase() : "";
  return Object.hasOwn(words, word) ? words[word] : undefined;
};

export const toPrState = (value: unknown): PrState | null => wordOf(PR_WORDS, value) ?? null;
export const toChecks = (value: unknown): CiState => wordOf(CHECK_WORDS, value) ?? "none";

/** What is true of a pull request that several sources have seen. A merge is never undone. */
export function latestPr(seen: readonly SeenPr[]): SeenPr | null {
  const byTime = [...seen].sort((a, b) => Date.parse(b.syncedAt) - Date.parse(a.syncedAt));
  return byTime.find(({ state }) => state === "merged") ?? byTime[0] ?? null;
}
