import { LEASE_CLASSES, type LeaseClass, NODE_ID_PATTERN } from "../../src/shared/contracts.ts";
import { WAIT_KINDS, type WaitKind } from "../../src/shared/waits.ts";
import { asRecord } from "../sessions/adapter.ts";

/** What an agent says that it waits for. Only checked values get in here. */
export interface Statement {
  readonly kind: WaitKind;
  /** Other nodes of the epic, in the order in which they are named. */
  readonly targets: readonly string[];
  /** Whether it names something beside them that is no node of the epic. */
  readonly hasOthers: boolean;
  readonly leaseClass: LeaseClass | null;
}

/** The nodes of an epic that a text or a field can name. */
export interface KnownNodes {
  has(id: string): boolean;
  /** The node of the issue or the pull request with this number or key, or null. */
  named(key: string): string | null;
}

/**
 * `data.waits_on` of an event of the node `own`, or null without a valid kind. `node` can also be a list,
 * and `nodes` means the same.
 */
export function statementInData(value: unknown, own: string, nodes: KnownNodes): Statement | null {
  const named = asRecord(value);
  const kind = WAIT_KINDS.find((known) => known === named?.kind);
  if (!named || !kind) return null;
  const all = [named.node, named.nodes].flat().filter((node) => node !== undefined && node !== null && node !== own);
  const isKnown = (node: unknown): node is string =>
    typeof node === "string" && NODE_ID_PATTERN.test(node) && nodes.has(node);
  const targets = all.filter(isKnown);
  const leaseClass = LEASE_CLASSES.find((known) => known === named.class) ?? null;
  return { kind, targets: [...new Set(targets)], hasOthers: targets.length < all.length, leaseClass };
}

const SAYS_WAIT =
  /(?<!\b(?:not|no longer|stopped|done|finished|without|instead of)\s)\b(?:wait(?:s|ing)?|blocked)\s+(?:for|on|by|until)\b/gi;
const CLAUSE_END = /[.;!?](?:\s|$)|\n/;
const THINGS: readonly [WaitKind, RegExp][] = [
  ["ci", /\b(?:ci|checks|pipeline)\b/i],
  ["lease", /\b(?:leases?|emulators?)\b/i],
  ["gpu", /\b(?:gpus?|vram)\b/i],
  ["cpu", /\bcpu (?:queue|threads?)\b/i],
];
const LEASE_WORDS: readonly [LeaseClass, RegExp][] = [
  ["emulators", /\bemulators?\b/i],
  ["heavy-tmp-db", /\b(?:database|temp db|tmp db)\b/i],
  ["repo-release", /\brelease lease\b/i],
  ["repo-migration", /\bmigration lease\b/i],
];

/**
 * What a text such as `Round 1 fixed, waiting for CI` names first after the word for waiting. When that is
 * a node, it is for all nodes that are named there.
 */
export function statementInText(text: string, own: string, nodes: KnownNodes): Statement | null {
  for (const verb of text.matchAll(SAYS_WAIT)) {
    const rest = text.slice(verb.index + verb[0].length);
    const end = rest.search(CLAUSE_END);
    const clause = end === -1 ? rest : rest.slice(0, end);
    const found: { at: number; kind: WaitKind }[] = [];
    for (const [kind, pattern] of THINGS) {
      const at = clause.search(pattern);
      if (at !== -1) found.push({ at, kind });
    }
    const targets = new Set<string>();
    let hasOthers = false;
    for (const { index, 1: key = "" } of clause.matchAll(/#([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)/gi)) {
      const target = nodes.named(key.toLowerCase());
      hasOthers ||= target === null;
      if (target === null || target === own) continue;
      targets.add(target);
      found.push({ at: index, kind: "child" });
    }
    const [first] = found.sort((a, b) => a.at - b.at);
    if (first) {
      const { kind } = first;
      return {
        kind,
        targets: kind === "child" ? [...targets] : [],
        hasOthers: kind === "child" && hasOthers,
        leaseClass: kind === "lease" ? leaseClassIn(clause) : null,
      };
    }
  }
  return null;
}

function leaseClassIn(clause: string): LeaseClass | null {
  const named = LEASE_CLASSES.find((leaseClass) => clause.toLowerCase().includes(leaseClass));
  return named ?? LEASE_WORDS.find(([, pattern]) => pattern.test(clause))?.[0] ?? null;
}
