/** How long nobody speaks before the text is sent. */
const PAUSE_MS = 1_200;

/**
 * Collects what somebody says while Kaiba listens. One thought often comes in several pieces, so it is
 * sent only after a pause. The chat drops what it gets while it answers, so that goes to the composer.
 */
export function createTranscriptQueue(options: {
  isIdle: () => boolean;
  send: (text: string) => void;
  toComposer: (text: string) => void;
}) {
  const { isIdle, send, toComposer } = options;
  let pieces: string[] = [];
  let isHeld = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const take = () => {
    const text = pieces.join(" ");
    pieces = [];
    return text;
  };
  const wait = () => {
    clearTimeout(timer);
    if (isHeld || pieces.length === 0) return;
    timer = setTimeout(() => (isIdle() ? send : toComposer)(take()), PAUSE_MS);
  };

  return {
    add(text: string) {
      pieces.push(text);
      wait();
    },
    /** Somebody speaks, or the text of what they said is on its way. */
    hold() {
      isHeld = true;
      clearTimeout(timer);
    },
    resume() {
      isHeld = false;
      wait();
    },
    /** Kaiba no longer listens. Nothing is sent after that. */
    stop() {
      isHeld = false;
      clearTimeout(timer);
      if (pieces.length > 0) toComposer(take());
    },
  };
}
