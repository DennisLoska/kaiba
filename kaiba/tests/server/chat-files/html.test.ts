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

const LINK = "link rel=preconnect href=https://evil.example>";

test("stillHtml puts no new element together from what is around one that it removes", () => {
  expect(stillHtml(`a<<script></script>${LINK}`)).toBe("a");
  expect(stillHtml(`a<<<script></script>script></script>${LINK}`)).toBe("a");
  // Nobody writes this by accident, so it may look like its source.
  const deep = stillHtml(`${"<".repeat(40)}script></script>${"script></script>".repeat(38)}${LINK}`);
  expect(deep).not.toContain("<");
  expect(deep).toEndWith(`&lt;/script>${LINK}`);
});

/** In each, a browser sees the link, while a reader without a tree of the elements takes it for a text. */
const HIDDEN = [
  `<template><col><style></template><${LINK}`,
  `<div><svg></div><style><!--</style><${LINK}-->`,
  `<svg></p><style><a title="</style><${LINK}">`,
  `<select><textarea></select><${LINK}</textarea>`,
  `<xmp><${LINK}</xmp><!-- <${LINK} --><svg><![CDATA[<${LINK}]]></svg>`,
];

test.each(HIDDEN)("stillHtml leaves no tag that it did not read: %s", (html) => {
  for (const page of [html, html.replace("<link", "<IFRAME"), html.replace("<link", "<a")]) {
    for (const still of [stillHtml(page), previewOfFile(page)]) expect(still).not.toMatch(/<(?:link|iframe)\b|<a [^>]*evil/i);
  }
});

test("stillHtml keeps pictures and comments inside styles, and what attributes say", () => {
  const html = `<style><!-- p { color: red } @media (1px < width) { a::after { content: "</b" } } --></style>`;
  expect(stillHtml(html)).toBe(html);
  expect(stillHtml(`<style>p { background: url("data:image/svg+xml,<svg xmlns='x'><g/></svg>") }</style>`)).toBe(
    `<style>p { background: url("data:image/svg+xml,\\3c svg xmlns='x'>\\3c g/></svg>") }</style>`,
  );
  expect(stillHtml('<p title="a <b> c">x</p>')).toBe('<p title="a &lt;b> c">x</p>');
});

test("a page with a great many tags is not taken apart", () => {
  const html = "<b>".repeat(100_000) + "</i>".repeat(100_000);
  const start = performance.now();
  expect(previewOfFile(html)).toBeNull();
  expect(stillHtml(html)).not.toContain("<");
  expect(performance.now() - start).toBeLessThan(1_000);
});

test("previewOfFile reads the page with its pictures as a browser does", () => {
  const picture = "data:image/png;base64,AA=";
  expect(previewOfFile(`<p>a</p><img src="${picture}">`)).toBe(`<p>a</p><img src="${picture}">`);
  for (const element of [`<${LINK}`, "<iframe src=//evil.example></iframe>", "<script src=//evil.example></script>"]) {
    expect(previewOfFile(`<p ${picture}"> <b title=">${element}">`)).toBe(`<p ${picture}"> &lt;b title=">">`);
  }
});

test("previewOfFile is quick with large pictures", () => {
  const page = `<img src="data:image/png;base64,${"A".repeat(15 * 1024 * 1024)}">`;
  const start = performance.now();
  expect(previewOfFile(page) === page).toBe(true);
  expect(performance.now() - start).toBeLessThan(2_000);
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
