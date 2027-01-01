const wanted = new Map<string, string>();
const keyOf = (epicId: string, nodeId: string) => `${epicId}/${nodeId}`;

/** The next chat of the node starts with this session, such as the one that a draft is for. */
export const wantSession = (epicId: string, nodeId: string, sessionId: string): void =>
  void wanted.set(keyOf(epicId, nodeId), sessionId);

/** Once, as a later visit is for the agent that is in use by then. */
export function takeWantedSession(epicId: string, nodeId: string): string | undefined {
  const key = keyOf(epicId, nodeId);
  const sessionId = wanted.get(key);
  wanted.delete(key);
  return sessionId;
}
