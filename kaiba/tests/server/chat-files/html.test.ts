import { expect, test } from "bun:test";
import { createPreviews, MAX_PREVIEWS, PREVIEW_MS, previewOfFile, readableHtml, stillHtml } from "../../../server/chat-files/html.ts";

test.each([
  ["<p>a</p><script>alert(1)</script>", "<p>a</p>"],
  ["<SCRIPT src=//evil.example></SCRIPT>b", "b"],
  ["<svg><script>alert(1)</script><rect/></svg>", "<svg><rect/></svg>"],
  // No policy covers these two: they look up a name or open a connection, and a name can carry data.
  ['<link rel="preconnect" href="https://evil.example">a', "a"],
  ['<link rel="dns-prefetch" href="//a.evil.example">a', "a"],
  ['<noscript><link rel="preconnect" href="https://evil.example"></noscript>a', "a"],
  ['<meta http-equiv="refresh" content="0;url=https://evil.example">a', "a"],
  ['<base href="https://evil.example/">a', "a"],
  ['<iframe srcdoc="<p>x</p>"></iframe>a', "a"],
  ['<object data="a.svg"></object><embed src="a.svg">a', "a"],
  ['<a href="https://evil.example" ping="/x">a</a><a href="#b">b</a>', '<a href="#">a</a><a href="#b">b</a>'],
  ['<svg><a xlink:href=" https://evil.example">a</a></svg>', '<svg><a xlink:href="#">a</a></svg>'],
  ['<svg><a><set attributeName="href" to="https://evil.example"/><animateTransform/>a</a></svg>', "<svg><a>a</a></svg>"],
  ['<math href="https://evil.example"><mi>a</mi></math>', '<math href="#"><mi>a</mi></math>'],
  ['<svg><image href="data:image/png;base64,AA=="/><use href="#a"/></svg>', '<svg><image href="data:image/png;base64,AA=="/><use href="#a"/></svg>'],
  ['<template><link rel="preconnect" href="https://evil.example"></template>', "<template></template>"],
])("stillHtml(%j)", (html, expected) => {
  expect(stillHtml(html)).toBe(expected);
});

test("stillHtml keeps the look of a page", () => {
  const html = `<!doctype html><meta charset="utf-8"><style>p { color: red }</style><p style="margin:0" class=a>A &amp; B</p>`;
  expect(stillHtml(html)).toBe(html);
});

test("readableHtml hides what looks like a secret, and keeps the pictures of the page", () => {
  const key = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");
  const picture = `<img src="data:image/png;base64,${"iVBORw0KGgo".repeat(50_000)}=">`;
  const html = readableHtml(`<p>${key}</p>${picture}<p>after</p>`);
  expect(html).not.toContain(key);
  expect(html).toContain(picture);
  expect(html).toEndWith("<p>after</p>");
});

test("previewOfFile keeps the page after a script with something like a secret, and hides one in its text", () => {
  const key = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");
  const page = `<script>post({metaKey:event.metaKey})</script>\n<style>p { color: red }</style>\n<p>${key}</p>`;
  expect(previewOfFile(page)).toBe("\n<style>p { color: red }</style>\n<p>[redacted]</p>");
});

test("previewOfFile lets nothing out of a comment", () => {
  const html = previewOfFile('<p>PASSWORD=<!-- x\n<link rel="preconnect" href="https://evil.example"> --></p>');
  expect(html).not.toContain("<link");
});

test("a file is not taken apart when it is too long for that, and a long script alone is no reason", () => {
  expect(previewOfFile(`<p>a</p><script>${"x ".repeat(400_000)}</script>`)).toBe("<p>a</p>");
  expect(previewOfFile('<a href="/x">b</a>'.repeat(150_000))).toBeNull();
  expect(previewOfFile("a ".repeat(200_000))).toBeNull();
});

test("readableHtml does not take a text that is too long to search", () => {
  expect(readableHtml("a ".repeat(200_000))).toBeNull();
});

test("a preview is there for a while, and only the latest ones are", () => {
  let now = 1_000;
  const previews = createPreviews(() => now);
  const first = previews.add("<p>1</p><script>x</script>");
  expect(first).toMatch(/^[0-9a-f]{32}$/);
  expect(previews.get(first)).toBe("<p>1</p>");
  expect(previews.get("0".repeat(32))).toBeNull();

  for (let n = 0; n < MAX_PREVIEWS - 1; n += 1) previews.add(`${n}`);
  expect(previews.get(first)).toBe("<p>1</p>");
  const last = previews.add("last");
  expect(previews.get(first)).toBeNull();
  now += PREVIEW_MS;
  expect(previews.get(last)).toBe("last");
  now += 1;
  expect(previews.get(last)).toBeNull();
});
