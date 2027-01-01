/** A composer that can take spoken words. */
export interface VoiceTarget {
  id: string;
  /** Adds the words to the draft. It works also after the composer is gone. */
  write: (words: string) => void;
  /** Sends the words by themselves. Without it, they wait in the draft for the user. */
  send?: (words: string) => void;
  /** Whether `send` works right now. */
  isIdle?: () => boolean;
  /** Shows the draft, for words that could not be sent by themselves. */
  reveal?: () => void;
}

/** Knows every composer of the page, and which one the user wants to speak to. */
export function createVoiceTargets() {
  const targets = new Map<string, VoiceTarget>();
  /** In the order of their use, the latest last. */
  let used: string[] = [];
  return {
    /** Until the returned function is called. */
    add(target: VoiceTarget): () => void {
      targets.set(target.id, target);
      return () => {
        // The same chat may have a new composer by now.
        if (targets.get(target.id) !== target) return;
        targets.delete(target.id);
        used = used.filter((id) => id !== target.id);
      };
    },
    use(id: string): void {
      if (targets.has(id)) used = [...used.filter((each) => each !== id), id];
    },
    get: (id: string): VoiceTarget | undefined => targets.get(id),
    /** The one that was used last, else the first one of the page. */
    current: (): VoiceTarget | undefined =>
      targets.get(used.at(-1) ?? "") ?? targets.values().next().value,
  };
}
