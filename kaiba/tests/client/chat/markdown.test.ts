import { expect, test } from "bun:test";
import { withoutImages } from "../../../src/client/chat/markdown.ts";

test.each([
  ["![A cat](https://evil.example/?q=1)", "[A cat](https://evil.example/?q=1)"],
  ["![](https://evil.example/)", "[](https://evil.example/)"],
  ["![a [b] c](https://evil.example/) and ![d](e)", "[a [b] c](https://evil.example/) and [d](e)"],
  ["![a [b [c]] d](https://x/)", "[a [b [c]] d](https://x/)"],
  ["![a \\] b](https://x/)", "[a \\] b](https://x/)"],
  ["![a \\[ b](https://x/)", "[a \\[ b](https://x/)"],
  ["[ and ![d](e) ![f](g)", "[ and [d](e) [f](g)"],
  ["Wow\\![A link](https://example.com)", "Wow\\![A link](https://example.com)"],
  ["Done! [A link](https://example.com)", "Done! [A link](https://example.com)"],
  ["let v = vec![1, 2];", "let v = vec![1, 2];"],
])("withoutImages(%p)", (markdown, text) => {
  expect(withoutImages(markdown)).toBe(text);
});
