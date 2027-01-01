import { LEASE_CLASSES, type LeaseClass, NODE_ID_PATTERN } from "../../src/shared/contracts.ts";
import { WAIT_KINDS, type WaitKind } from "../../src/shared/waits.ts";
import { asRecord } from "../sessions/adapter.ts";

/** What an agent says that it waits for. Only checked values get in here. */
export interface Statement {
  readonly kind: WaitKind;
  /** Another node of the epic. */
  readonly target: string | null;
  readonly leaseClass: LeaseClass | null;
}

export const isSameStatement = (a: Statement, b: Statement): boolean =>
  a.kind === b.kind && a.target === b.target && a.leaseClass === b.leaseClass;

/** `data.waits_on` of an event of the node `own`, or null without a valid kind. */
export function statementInData(
  value: unknown,
  own: string,
  isNode: (id: string) => boolean,
): Statement | null {
  const named = asRecord(value);
  const kind = WAIT_KINDS.find((known) => known === named?.kind);
  if (!named || !kind) return null;
  const { node } = named;
  const isTarget = typeof node === "string" && NODE_ID_PATTERN.test(node) && node !== own && isNode(node);
  const leaseClass = LEASE_CLASSES.find((known) => known === named.class) ?? null;
  return { kind, target: isTarget ? node : null, leaseClass };
}

const SAYS_WAIT =
  /(?<!\b(?:not|no longer|stopped|done|finished|without|instead of)\s)\b(?:wait(?:s|ing)?|blocked)\s+(?:for|on|by|until)\b/gi;
const CLAUSE_END = /[.;!?](?:\s|$)|\n/;
const THINGS: readonly [WaitKind, RegExp][] = [
  ["ci", /\b(?:ci|checks|pipeline)\b/i],
  ["lease", /\b(?:leases?|emulators?)\b/i],
  ["gpu", /\b(?:gpus?|vram)\b/i],
];
const LEASE_WORDS: readonly [LeaseClass, RegExp][] = [
  ["emulators", /\bemulators?\b/i],
  ["heavy-tmp-db", /\b(?:database|temp db|tmp db)\b/i],
  ["repo-release", /\brelease lease\b/i],
  ["repo-migration", /\bmigration lease\b/i],
];

/** What a text such as `Round 1 fixed, waiting for CI` names first after the word for waiting. */
export function statementInText(
  text: string,
  own: string,
  isNode: (id: string) => boolean,
): Statement | null {
  for (const verb of text.matchAll(SAYS_WAIT)) {
    const rest = text.slice(verb.index + verb[0].length);
    const end = rest.search(CLAUSE_END);
    const clause = end === -1 ? rest : rest.slice(0, end);
    const found: { at: number; kind: WaitKind; target: string | null }[] = [];
    for (const [kind, pattern] of THINGS) {
      const at = clause.search(pattern);
      if (at !== -1) found.push({ at, kind, target: null });
    }
    for (const { index, 1: key = "" } of clause.matchAll(/#([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)/gi)) {
      const target = `issue:${key.toLowerCase()}`;
      if (target !== own && isNode(target)) found.push({ at: index, kind: "child", target });
    }
    const [first] = found.sort((a, b) => a.at - b.at);
    if (first) {
      const { kind, target } = first;
      return { kind, target, leaseClass: kind === "lease" ? leaseClassIn(clause) : null };
    }
  }
  return null;
}

function leaseClassIn(clause: string): LeaseClass | null {
  const named = LEASE_CLASSES.find((leaseClass) => clause.toLowerCase().includes(leaseClass));
  return named ?? LEASE_WORDS.find(([, pattern]) => pattern.test(clause))?.[0] ?? null;
}
