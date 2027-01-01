// Runs in the audio thread and hands the sound of the microphone to the page. It is a file of its own,
// because the CSP of Kaiba allows no script from a "blob:" or "data:" address.

/** About 21 ms at 48 kHz: soon enough to show, and far fewer messages than one for every 128 samples. */
const CHUNK = 1_024;

class CaptureProcessor extends AudioWorkletProcessor {
  chunk = new Float32Array(CHUNK);
  filled = 0;
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let offset = 0; offset < channel.length; ) {
      const part = channel.subarray(offset, offset + CHUNK - this.filled);
      this.chunk.set(part, this.filled);
      this.filled += part.length;
      offset += part.length;
      if (this.filled < CHUNK) break;
      this.port.postMessage(this.chunk, [this.chunk.buffer]);
      this.chunk = new Float32Array(CHUNK);
      this.filled = 0;
    }
    return true;
  }
}
registerProcessor("kaiba-capture", CaptureProcessor);
