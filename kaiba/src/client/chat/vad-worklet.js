// Runs in the audio thread and hands every block of the microphone to the page. It is a file of its own,
// because the CSP of Kaiba allows no script from a "blob:" or "data:" address.
class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel?.length > 0) this.port.postMessage(new Float32Array(channel));
    return true;
  }
}
registerProcessor("kaiba-capture", CaptureProcessor);
