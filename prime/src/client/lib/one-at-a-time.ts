/**
 * Returns a function that runs `task`, never twice at the same time. Calls during a run cause exactly
 * one more run after it, so the last run always starts after the last call. `task` must not reject.
 */
export function oneAtATime(task: () => Promise<void>): () => void {
  let running = false;
  let again = false;

  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    do {
      again = false;
      await task();
    } while (again);
    running = false;
  };
  return () => void run();
}
