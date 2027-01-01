/** About a minute at 48 kHz. A provider that takes longer than that has most likely failed. */
const MAX_SAMPLES = 48_000 * 60;

/**
 * Sound between the microphone and the detector. What somebody says to the next composer waits in here
 * until the words for the one before have arrived, as the kit does not tell which sound a text is from.
 */
export function createSoundGate(isHeld: () => boolean, maxSamples = MAX_SAMPLES) {
  let emit: (samples: Float32Array) => void = () => {};
  let held: Float32Array[] = [];
  let count = 0;

  const flush = () => {
    const before = held;
    held = [];
    count = 0;
    for (const samples of before) emit(samples);
  };
  return {
    /** For a microphone that has just opened. Sound of the one before is for nobody. */
    open(to: (samples: Float32Array) => void): void {
      held = [];
      count = 0;
      emit = to;
    },
    push(samples: Float32Array): void {
      if (isHeld()) {
        held.push(samples);
        count += samples.length;
        while (count > maxSamples) count -= held.shift()?.length ?? count;
        return;
      }
      if (held.length > 0) flush();
      emit(samples);
    },
  };
}
