import { describe, expect, test } from "bun:test";
import { fileUrls } from "../../../src/client/chat/files.ts";
import { type Part, richParts } from "../../../src/client/chat/rich-text.ts";

const urlOf = fileUrls.session("s");
const at = (path: string) => `/api/sessions/s/file?path=${path}`;
const parts = (markdown: string, isMissing?: (url: string) => boolean): Part[] => richParts(markdown, urlOf, isMissing);
/** The Markdown of a message that is nothing but text. */
const text = (markdown: string): string => {
  const [only, ...more] = parts(markdown);
  expect(more).toEqual([]);
  return only?.kind === "text" ? only.text : "";
};

test("an address has nothing that Markdown could read as a mark", () => {
  expect(urlOf("/a b/(1)*_~'!é.png")).toBe(at("/a%20b/%281%29%2A_%7E%27%21%C3%A9.png"));
  expect(fileUrls.assistant("/a.png")).toBe("/api/chat/file?path=/a.png");
});

describe("images", () => {
  test.each([
    ["![A shot](/repo/a.png)", `![A shot](${at("/repo/a.png")})`],
    ["![](docs/a.PNG)", `![](${at("docs/a.PNG")})`],
    ["![a](./a.jpeg) and ![b](~/b.webp)", `![a](${at("./a.jpeg")}) and ![b](${at("%7E/b.webp")})`],
    ["![a](file:///repo/a.gif)", `![a](${at("/repo/a.gif")})`],
    ["![a](</repo/my shot.png>)", `![a](${at("/repo/my%20shot.png")})`],
    ["![a](/repo/my shot (1).png)", `![a](${at("/repo/my%20shot%20%281%29.png")})`],
    ["![a](/repo/my%20shot.png)", `![a](${at("/repo/my%20shot.png")})`],
    ["![a](/repo/100%.png)", `![a](${at("/repo/100%25.png")})`],
    ['![a](a.svg "A title")', `![a](${at("a.svg")})`],
    ["| ![a](a.png) | b |", `| ![a](${at("a.png")}) | b |`],
    ["[![a](a.png)](https://x.test)", `[![a](${at("a.png")})](https://x.test)`],
    ["![a [b] c](a.png)", `![a [b] c](${at("a.png")})`],
  ])("of a file: %j", (markdown, expected) => {
    expect(text(markdown)).toBe(expected);
  });

  test.each([
    ["![a](https://x.test/a.png)", "[Image: a](https://x.test/a.png)"],
    ["![](https://x.test/a.png)", "[Image](https://x.test/a.png)"],
    ["![a [b] c](https://x.test/a)", "[Image: a [b] c](https://x.test/a)"],
    ["!![a](https://x.test/a)", "!\u2060[Image: a](https://x.test/a)"],
    ["![a](//x.test/a.png)", "[Image: a](//x.test/a.png)"],
    ["![a](HTTPS://x.test/a.png)", "[Image: a](HTTPS://x.test/a.png)"],
    ["![a](javascript:alert(1)//a.png)", "[Image: a](javascript:alert(1)//a.png)"],
    ["![a](data:image/png;base64,AAAA)", "[Image: a](data:image/png;base64,AAAA)"],
    ["![a](https://x.test/a)\r\ntext", "[Image: a](https://x.test/a)\ntext"],
    ["![a](/repo/a.mp4)", "a: `/repo/a.mp4`"],
    ["![](/repo/a.mp4)", "`/repo/a.mp4`"],
  ])("of another site or type stay text: %j", (markdown, expected) => {
    expect(text(markdown)).toBe(expected);
  });

  test.each([
    "vec![1, 2]",
    "Done! [A link](https://example.com)",
    "```md\n![a](/repo/a.png)\n![b](https://x.test/b.png)\n```",
    "~~~~\n![a](https://x.test/a)\n~~~~",
    "```\n![a](https://x.test/a)",
  ])("nothing changes in %j", (markdown) => {
    expect(text(markdown)).toBe(markdown);
  });

  test("an escaped mark is none", () => {
    expect(text("Wow\\![A link](https://x.test)")).toBe("Wow\\!\u2060[A link](https://x.test)");
  });

  test("code in a line keeps its words, and is no image", () => {
    expect(text("Write `![a](/repo/a.png)` or `x`")).toBe("Write `!\u2060[a](/repo/a.png)` or `x`");
  });

  test("a missing one says so with its path", () => {
    const gone = at("/repo/a.png");
    expect(richParts("See ![a](/repo/a.png) and ![b](b.png)", urlOf, (url) => url === gone)).toEqual([
      { kind: "text", text: `See *Image not available:* \`/repo/a.png\` and ![b](${at("b.png")})` },
    ]);
  });

  test("the attachments of a message, in the words of T3 Code", () => {
    const path = "/home/u/.t3/userdata/attachments/t-1.png";
    expect(text(`Why?\n\n[Attached image "My [1] \\ shot.png" is saved at: ${path}]`)).toBe(`Why?\n\n![My 1  shot.png](${at(path)})`);
    expect(text(`[Attached image "a.png" is saved at: ${path}]`)).toBe(`![a.png](${at(path)})`);
    expect(text(`He said [Attached image "a.png" is saved at: ${path}]`)).toContain("He said [Attached");
    expect(text(`[Attached image "a" is saved at: https://x.test/a.png]`)).toBe(`[Attached image "a" is saved at: https://x.test/a.png]`);
  });

  test.each([
    "![x](/a%0A%0A%EE%80%80[p](https://x.test/x.png)%0A%0A.txt)",
    "![x](/a%EE%80%80[p](https://x.test/x.png).html)",
    "![x](/a%0A~~~%0A.txt)\n\n~~~\n![p](https://x.test/x.png)\n~~~",
    "[x](/a%0D%0A%0D%0A![p](https://x.test/x.png).html)",
  ])("a path with encoded marks is no path: %j", (markdown) => {
    for (const part of parts(markdown)) {
      expect(part.kind).toBe("text");
      const shown = part.kind === "text" ? part.text.replace(/^~~~\n[^]*?\n~~~$/gm, "") : "";
      expect(shown).not.toMatch(/!\[[^\]]*\]\(https/);
      expect(shown).not.toContain("\n~~~\n.txt");
    }
  });

  test("no other one reaches the page, for many mixes of marks", () => {
    const pieces = ["!", "[", "]", "(", ")", "`", "\\", "\n", "https://x.test", "a.png", "%0A", "%EE%80%80"];
    const failures: string[] = [];
    const check = (markdown: string) => {
      for (const part of parts(markdown)) {
        if (part.kind !== "text") continue;
        for (const { index } of part.text.matchAll(/!\[/g)) {
          const rest = part.text.slice(index);
          const isOwn = /^!\[[^]*?\]\(\/api\/sessions\/s\/file\?path=[\w./%-]*\)/.test(rest);
          if (!isOwn && rest.includes("](")) failures.push(markdown);
        }
      }
    };
    const visit = (markdown: string, depth: number): void => {
      check(markdown);
      if (depth > 0) for (const piece of pieces) visit(markdown + piece, depth - 1);
    };
    for (const start of ["", "![", "![a](", "![a](/"]) visit(start, 4);
    for (const a of pieces) for (const b of pieces) check(`![x${a}](https://x.test)${b}![y](a.png)${a}`);
    expect(failures.slice(0, 5)).toEqual([]);
  });
});

describe("HTML", () => {
  test("a block is a part of its own, between the texts around it", () => {
    expect(parts("Before\n\n```html\n<b>\n![a](https://x.test)\n</b>\n```\nAfter ![a](a.png)")).toEqual([
      { kind: "text", text: "Before\n" },
      { kind: "html", code: "<b>\n![a](https://x.test)\n</b>", isComplete: true },
      { kind: "text", text: `After ![a](${at("a.png")})` },
    ]);
    expect(parts("~~~HTM title\n<b>\n~~~")).toEqual([{ kind: "html", code: "<b>", isComplete: true }]);
  });

  test("one that is still being written is not complete", () => {
    expect(parts("```html\n<b>")).toEqual([{ kind: "html", code: "<b>", isComplete: false }]);
  });

  test("other code stays in the text", () => {
    for (const markdown of ["```ts\nconst html = 1;\n```", "```xhtml\n<b/>\n```", "```\n<b>\n```"]) {
      expect(parts(markdown)).toEqual([{ kind: "text", text: markdown }]);
    }
  });

  test("a file that is linked comes below the text, once", () => {
    expect(parts("See [the **report**](/repo/out/report.html) and [it](/repo/out/report.html).\n\nMore")).toEqual([
      { kind: "text", text: "See the **report** and it.\n\nMore" },
      { kind: "file", path: "/repo/out/report.html", url: at("/repo/out/report.html") },
    ]);
    expect(parts("![](a.htm)")).toEqual([
      { kind: "text", text: "`a.htm`" },
      { kind: "file", path: "a.htm", url: at("a.htm") },
    ]);
    expect(parts("[a](https://x.test/a.html)")).toEqual([{ kind: "text", text: "[a](https://x.test/a.html)" }]);
  });

  test("a label before a link makes no image of it", () => {
    expect(parts("[Wow!](a.html)[b](https://x.test)")[0]).toEqual({ kind: "text", text: "Wow!\u2060[b](https://x.test)" });
  });
});

test("an empty message has no part", () => {
  expect(parts("")).toEqual([]);
  expect(parts("\n\n")).toEqual([]);
});
