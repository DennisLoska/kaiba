import type { Page } from "@playwright/test";

/** A microphone that is quiet, then hears one sound for a second, and is quiet again. */
export const fakeMicrophone = (page: Page) =>
  page.addInitScript(() => {
    const open = () => {
      const context = new AudioContext();
      const target = context.createMediaStreamDestination();
      const tone = new OscillatorNode(context, { frequency: 220 });
      const volume = new GainNode(context, { gain: 0.001 });
      volume.gain.setValueAtTime(0.5, context.currentTime + 1);
      volume.gain.setValueAtTime(0.001, context.currentTime + 2);
      tone.connect(volume).connect(target);
      tone.start();
      return Promise.resolve(target.stream);
    };
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: open, configurable: true });
  });

/** The browser refuses the microphone, or finds none. */
export const brokenMicrophone = (page: Page, name: "NotAllowedError" | "NotFoundError") =>
  page.addInitScript((name) => {
    const open = () => Promise.reject(new DOMException("No", name));
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: open, configurable: true });
  }, name);
