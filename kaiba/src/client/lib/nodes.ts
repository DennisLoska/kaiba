import type { EpicNode } from "../../shared/contracts.ts";

/** The number of an issue as on GitHub. Nothing else has one. */
export const issueNumber = (id: string, node: EpicNode): string | undefined =>
  node.type === "issue"
    ? `#${id.slice(id.indexOf(":") + 1).replace(/^.*-(?=\d+$)/, "")}`
    : undefined;

/** For a sentence: the number of an issue, or else the label. `undefined` for an unknown node. */
export function shortName(
  nodes: Readonly<Record<string, EpicNode>>,
  id: string,
): string | undefined {
  const node = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
  return node && (issueNumber(id, node) ?? node.label);
}
