import { issueNumber } from "../../src/client/lib/nodes.ts";
import type { EpicNode, EpicState } from "../../src/shared/contracts.ts";

export interface FoundNode {
  readonly state: EpicState;
  readonly nodeId: string;
  readonly node: EpicNode;
}

/** "12", "#12", "node 12" and "PR #12", with the words before the number. */
const NUMBER = /^((?:(?:the|node|issue|ticket|task|agent|number|no|nr|pr|pull request)\b[\s.:#-]*)*)#?\s*(\d{1,9})$/i;
/** Words that people say around the name of a node. */
const FILLER = new Set(["the", "a", "of", "in", "on", "for", "with", "node", "issue", "ticket", "task", "agent", "epic", "pr"]);

/**
 * The nodes that somebody can mean with a few words. Only the best way to match counts: the whole ID, then the
 * number, the name of the node, and the epic around it. A number is that of an issue or a pull request, unless
 * they say which. Another repo can have the same one for the other kind, and then only the user knows.
 */
export function findNodes(epics: readonly EpicState[], query: string): FoundNode[] {
  const all = epics.flatMap((state) =>
    Object.entries(state.nodes).map(([nodeId, node]): FoundNode => ({ state, nodeId, node })),
  );
  const asked = query.trim().toLowerCase();
  const [, kind = "", digits] = NUMBER.exec(asked) ?? [];
  const number = digits?.replace(/^0+(?=\d)/, "");
  const mayBeIssue = !/\b(?:pr|pull request)\b/.test(kind);
  const mayBePr = !/\b(?:issue|ticket)\b/.test(kind);
  const words = wordsOf(asked).filter((word) => !FILLER.has(word));
  const isIssue = ({ nodeId, node }: FoundNode, wanted: string) => issueNumber(nodeId, node) === `#${wanted}`;
  const isPr = ({ node }: FoundNode, wanted: string) => `${node.pr?.number}` === wanted;
  const hasWords = (found: FoundNode, text: string) => {
    const known = wordsOf(text);
    const fits = (word: string) =>
      // "12" is no part of "120".
      /^\d+$/.test(word)
        ? known.includes(word) || isIssue(found, word) || isPr(found, word)
        : known.some((each) => each.includes(word));
    return words.length > 0 && words.every(fits);
  };
  const ways: ((found: FoundNode) => boolean)[] = [
    ({ nodeId }) => nodeId === asked,
    ...(number === undefined
      ? [
          (found: FoundNode) => hasWords(found, nameOf(found)),
          (found: FoundNode) => hasWords(found, `${nameOf(found)} ${epicOf(found)}`),
        ]
      : [(found: FoundNode) => (mayBeIssue && isIssue(found, number)) || (mayBePr && isPr(found, number))]),
  ];
  for (const way of ways) {
    const found = all.filter(way);
    if (found.length > 0) return found;
  }
  return [];
}

/**
 * The one that the user means: the only one, or the only one that their page shows. Null when they have to
 * say it.
 */
export function theOne(
  found: readonly FoundNode[],
  shown: { readonly epicId: string; readonly nodeId: string | null } | null,
): FoundNode | null {
  const ofEpic = found.filter(({ state }) => state.epic_id === shown?.epicId);
  const ofNode = ofEpic.filter(({ nodeId }) => nodeId === shown?.nodeId);
  for (const some of [found, ofNode, ofEpic]) if (some.length === 1) return some[0] ?? null;
  return null;
}

const nameOf = ({ nodeId, node }: FoundNode): string => `${node.label} ${nodeId}`;
const epicOf = ({ state: { epic_id, epic } }: FoundNode): string => `${epic.title} ${epic_id} ${epic.repo}`;
const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
