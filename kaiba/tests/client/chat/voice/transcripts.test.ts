import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createTranscriptQueue } from "../../../../src/client/chat/voice/transcripts.ts";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

function setup() {
  const sent: string[] = [];
  const drafted: string[] = [];
  const chat = { idle: true };
  const queue = createTranscriptQueue({
    isIdle: () => chat.idle,
    send: (text) => sent.push(text),
    toComposer: (text) => drafted.push(text),
  });
  return { sent, drafted, chat, queue };
}

test("speech is sent after 1.2 seconds without more of it", () => {
  const { sent, queue } = setup();
  queue.add("Show me");
  jest.advanceTimersByTime(1_000);
  queue.add("the canvas");
  jest.advanceTimersByTime(1_199);
  expect(sent).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(sent).toEqual(["Show me the canvas"]);
  jest.advanceTimersByTime(10_000);
  expect(sent).toHaveLength(1);
});

test("nothing is sent while somebody still speaks", () => {
  const { sent, queue } = setup();
  queue.add("Show me");
  queue.hold();
  jest.advanceTimersByTime(10_000);
  queue.add("the canvas");
  jest.advanceTimersByTime(10_000);
  expect(sent).toEqual([]);
  queue.resume();
  jest.advanceTimersByTime(1_200);
  expect(sent).toEqual(["Show me the canvas"]);
});

test("while the chat answers, the text goes to the composer", () => {
  const { sent, drafted, chat, queue } = setup();
  queue.add("And the world");
  chat.idle = false;
  jest.advanceTimersByTime(1_200);
  expect({ sent, drafted }).toEqual({ sent: [], drafted: ["And the world"] });
});

test("the end of listening sends nothing and loses nothing", () => {
  const { sent, drafted, queue } = setup();
  queue.stop();
  queue.add("Wait");
  queue.stop();
  jest.advanceTimersByTime(10_000);
  expect({ sent, drafted }).toEqual({ sent: [], drafted: ["Wait"] });
});
