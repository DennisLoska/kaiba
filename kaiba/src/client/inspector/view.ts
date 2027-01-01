/** What the panel of a node shows: what is known about it, or the chat with its agent. Never both. */
export type NodeView = "overview" | "chat";

/** The view that an address asks for. */
export const viewIn = (search: string): NodeView =>
  new URLSearchParams(search).get("view") === "chat" ? "chat" : "overview";

/** The query with this node and view. Without a node there is no view, and the overview needs no word. */
export function withNode(search: string, node: string | undefined, view: NodeView = "overview"): string {
  const params = new URLSearchParams(search);
  params.delete("view");
  if (node === undefined) params.delete("node");
  else {
    params.set("node", node);
    if (view === "chat") params.set("view", view);
  }
  // A ":" stays readable, as in "issue:43".
  const query = params.toString().replaceAll("%3A", ":");
  return query && `?${query}`;
}
