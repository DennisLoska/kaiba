import { expect, test } from "bun:test";
import { createSoundGate } from "../../../../src/client/chat/voice/gate.ts";

const sound = (value: number, length = 2) => new Float32Array(length).fill(value);

test("sound for the next composer waits, and then arrives in order", () => {
  let isHeld = false;
  const heard: number[] = [];
  const gate = createSoundGate(() => isHeld);
  gate.open((samples) => heard.push(samples[0] ?? 0));
  gate.push(sound(1));
  isHeld = true;
  gate.push(sound(2));
  gate.push(sound(3));
  expect(heard).toEqual([1]);
  isHeld = false;
  gate.push(sound(4));
  expect(heard).toEqual([1, 2, 3, 4]);
});

test("a microphone that opens again gets nothing of the one before", () => {
  let isHeld = true;
  const heard: number[] = [];
  const gate = createSoundGate(() => isHeld);
  gate.open(() => heard.push(-1));
  gate.push(sound(1));
  gate.open((samples) => heard.push(samples[0] ?? 0));
  isHeld = false;
  gate.push(sound(2));
  expect(heard).toEqual([2]);
});

test("it keeps the latest sound and not more than it may", () => {
  let isHeld = true;
  const heard: number[] = [];
  const gate = createSoundGate(() => isHeld, 4);
  gate.open((samples) => heard.push(samples[0] ?? 0));
  for (const value of [1, 2, 3]) gate.push(sound(value));
  isHeld = false;
  gate.push(sound(4));
  expect(heard).toEqual([2, 3, 4]);
});
