/**
 * Returns a function that runs `task`, never twice at the same time. Calls during a run cause exactly
 * one more run after it, so the last run always starts after the last call. The promise of a call settles
 * after a run that began after it, and never rejects.
 */
export function oneAtATime(
  task: () => Promise<void>,
  onError: (error: unknown) => void = console.error,
): () => Promise<void> {
  let current: Promise<void> | undefined;
  let next: Promise<void> | undefined;

  const run = async () => {
    try {
      await task();
    } catch (error) {
      onError(error);
    }
  };
  const start = (): Promise<void> => {
    const mine = run().finally(() => {
      if (current === mine) current = undefined;
    });
    current = mine;
    return mine;
  };
  return () => {
    // One that waits comes first: its turn is about to begin when nothing runs any more.
    if (next) return next;
    if (!current) return start();
    next = current.then(() => {
      next = undefined;
      return start();
    });
    return next;
  };
}
