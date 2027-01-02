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
    ["![a](javascript:alert(1)//a.png)", "Image: a"],
    ["![](data:image/png;base64,AAAA)", "Image"],
    ["![a](https://x.test/a)\r\ntext", "[Image: a](https://x.test/a)\ntext"],
    ["![a](/repo/a.pdf)", "a: `/repo/a.pdf`"],
    ["![](/repo/a.pdf)", "`/repo/a.pdf`"],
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
    // The address of another site is a link like every other, and no image.
    expect(text(`[Attached image "a" is saved at: https://x.test/a.png]`)).toBe(
      `[Attached image "a" is saved at: [https://x.test/a.png](https://x.test/a.png)]`,
    );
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

describe("links to files", () => {
  test.each([
    ["[server.ts](/repo/server.ts:12)", "server.ts: `/repo/server.ts:12`"],
    ["[`server.ts`](/repo/server.ts:12)", "`server.ts`: `/repo/server.ts:12`"],
    ["See [**the** app](src/app.ts#L3-L9).", "See **the** app: `src/app.ts#L3-L9`."],
    ["[notes](~/notes.md) and [up](../a/b)", "notes: `~/notes.md` and up: `../a/b`"],
    ["[server](server.ts:12:5)", "server: `server.ts:12:5`"],
    ["[a](file:///repo/a.ts)", "a: `/repo/a.ts`"],
    ["[a](</repo/my file.ts>)", "a: `/repo/my file.ts`"],
    ['[a](/repo/a.ts "A title")', "a: `/repo/a.ts`"],
    ["[a](/repo/a(1).ts)", "a: `/repo/a(1).ts`"],
    ["[/repo/a.ts](/repo/a.ts)", "`/repo/a.ts`"],
    ["[`/repo/a.ts`](/repo/a.ts)", "`/repo/a.ts`"],
    ["[](/repo/a.ts)", "`/repo/a.ts`"],
    ["[LICENSE](LICENSE)", "`LICENSE`"],
    ["| [a](/repo/a.ts:1) | b |", "| a: `/repo/a.ts:1` | b |"],
    ["- [a](docs/a.md)\n- [b](docs/b.md)", "- a: `docs/a.md`\n- b: `docs/b.md`"],
    ["[![a](a.png)](/repo/a.ts)", `![a](${at("a.png")}): \`/repo/a.ts\``],
    ["[![a](a.png)](b.html)", `![a](${at("a.png")})`],
    ["[the shot](shots/a.png)", "the shot: `shots/a.png`"],
    ["[notes](docs/My%20notes.md)", "notes: `docs/My notes.md`"],
  ])("show the label and the path: %j", (markdown, expected) => {
    expect(parts(markdown)[0]).toEqual({ kind: "text", text: expected });
  });

  test.each([
    ["[orchestrator](t3-thread://v2/a/b%3Ac)", "orchestrator"],
    ["See [the **file**](vscode://file/repo/a.ts:3), [call](tel:123).", "See the **file**, call."],
    ["[run](javascript:alert(1)) [x](data:text/html,a) [y](file://other/a)", "run x y"],
    ["[Scope](#scope)", "Scope"],
    ['[a](<t3-thread://a> "t")', "a"],
    ["[](t3-thread://v2/a)", "`t3-thread://v2/a`"],
    ["[a [b](t3-thread://c) d](https://x.test)", "[a b d](https://x.test)"],
  ])("another scheme leaves the label: %j", (markdown, expected) => {
    expect(text(markdown)).toBe(expected);
  });

  test.each([
    "[a](https://x.test/a.ts)",
    "[a](http://x.test)",
    "[a](mailto:a@x.test)",
    '[a](https://x.test "A title")',
    "[a](<https://x.test>)",
    "[a](//x.test/a.ts)",
    "handlers[name](event)",
    "items[0](a, b)",
    "arr[i](note: this one)",
    "[a]()",
    "[a] (/repo/a.ts)",
    "`[a](/repo/a.ts)` and `[b](t3-thread://b)`",
    "```md\n[a](/repo/a.ts)\n[b](t3-thread://b)\n```",
    "\\[a](/repo/a.ts)",
  ])("stays as it is: %j", (markdown) => {
    expect(text(markdown)).toBe(markdown);
  });

  test.each([
    "> ```ts\n> handlers[type](event.data) [a](t3-thread://b) [c](/repo/c.ts)\n> ```",
    "> > ~~~\n> > [a](/repo/a.ts)",
    "> text\n> ```\n> [a](a.html) [b](a.mp4)\n> ```",
  ])("code in a quote is not changed: %j", (markdown) => {
    expect(parts(markdown)).toEqual([{ kind: "text", text: markdown }]);
  });

  test("a quote goes on after its code, and an image of another site is none in it", () => {
    expect(text("> ```\n> x\n> ```\n> [a](/repo/a.ts)")).toBe("> ```\n> x\n> ```\n> a: `/repo/a.ts`");
    expect(text("> ```\n> x\n\n[a](/repo/a.ts)")).toBe("> ```\n> x\n\na: `/repo/a.ts`");
    expect(text("> ```\n> ![p](https://x.test/x.png)\n> ```")).toBe("> ```\n> [Image: p](https://x.test/x.png)\n> ```");
    // An image of a video or of a page gets no player there, and stays no image, as in code in a line.
    expect(parts("> ```\n> ![b](a.mp4)\n> ```")).toEqual([{ kind: "text", text: "> ```\n> !\u2060[b](a.mp4)\n> ```" }]);
  });

  test("a label cannot become the start of a code block", () => {
    const evil = "![p](https://x.test/x.png)";
    for (const link of ["(t3-thread://a)", "(/repo/a.ts)", "(a.html)", "(a.mp4)"]) {
      for (const label of ["```", "~~~", "  ```js"]) {
        // With a word behind it, so a video is not alone in its line and has no place of its own.
        const shown = parts(`[${label}]${link} x\n\n\`\`\`\n${evil}\n\`\`\``)[0];
        const lines = shown?.kind === "text" ? shown.text.split("\n") : [];
        // The only fences left are the two around the code.
        // As the kit reads one: backticks with a backtick behind them are none.
        expect(lines.filter((line) => /^\s*(?:`{3,}[^`]*|~{3,}.*)$/.test(line))).toEqual(["```", "```"]);
      }
    }
  });
});

/** The link that a bare address becomes, when nothing in it has to be escaped. */
const link = (url: string) => `[${url}](${url})`;
const A = "https://x.test/a";

describe("bare addresses", () => {
  test.each([
    [A, link(A)],
    [`See ${A} and HTTP://X.test.`, `See ${link(A)} and ${link("HTTP://X.test")}.`],
    [`<${A}>`, link(A)],
    ["Write <mailto:a@x.test>!", "Write [mailto:a@x.test](mailto:a@x.test)!"],
    [`${A}?b=1&c=d#e`, link(`${A}?b=1&c=d#e`)],
    [`${A}., ${A}: ${A}; ${A}! ${A}?`, `${link(A)}., ${link(A)}: ${link(A)}; ${link(A)}! ${link(A)}?`],
    [`'${A}' "${A}" ${A}…`, `'${link(A)}' "${link(A)}" ${link(A)}…`],
    [`(see ${A})`, `(see ${link(A)})`],
    [`${A})).`, `${link(A)})).`],
    [`**${A}** _${A}_ ~~${A}~~`, `**${link(A)}** _${link(A)}_ ~~${link(A)}~~`],
    [`- ${A}\n# ${A}\n> ${A}`, `- ${link(A)}\n# ${link(A)}\n> ${link(A)}`],
    [`| ${A} | b |\n| --- | --- |\n|${A}|c|`, `| ${link(A)} | b |\n| --- | --- |\n|${link(A)}|c|`],
    [`[${A}]`, `[${link(A)}]`],
    [`${A}] and ${A}[b](https://y.test)`, `${link(A)}] and ${link(A)}[b](https://y.test)`],
    [`${A} <b>`, `${link(A)} <b>`],
    [`<${A} b>`, `<${link(A)} b>`],
    ['<a href="https://x.test/a">', `<a href="${link(A)}">`],
    [`\` ${A}`, `\` ${link(A)}`],
    [`\`code\` ${A} \`more\``, `\`code\` ${link(A)} \`more\``],
    [`\`a\n\n${A}\n\n\``, `\`a\n\n${link(A)}\n\n\``],
    [`- \`a\n- ${A}\n- \``, `- \`a\n- ${link(A)}\n- \``],
    [`> \`\`\`\n> x\n> \`\`\`\n${A}`, `> \`\`\`\n> x\n> \`\`\`\n${link(A)}`],
    [`**Note**: run \`a\`, see ${A} and \`b\``, `**Note**: run \`a\`, see ${link(A)} and \`b\``],
    [`*.ts files: ${A} and \`b\``, `*.ts files: ${link(A)} and \`b\``],
    // The italics end at a "*" of an address, which therefore stays as it is.
    [`Run *.ts on <https://a.test/*>, then \`a*\`, see ${A} or \`b\`.`, `Run *.ts on <https://a.test/*>, then \`a*\`, see ${link(A)} or \`b\`.`],
    [
      `Block *.ads.test but allow https://a.test/*/x, not \`https://b.test/*/y\`, see ${A} or \`z\`.`,
      `Block *.ads.test but allow https://a.test/*/x, not \`https://b.test/*/y\`, see ${link(A)} or \`z\`.`,
    ],
    [`${A}\u001b[0m`, `${link(A)}\u001b[0m`],
  ])("become links: %j", (markdown, expected) => {
    expect(text(markdown)).toBe(expected);
  });

  test.each([
    ["https://x.test/A_(b)", "[https://x.test/A_(b)](https://x.test/A_(b))"],
    ["https://x.test/a\\_b", "[https://x.test/a_b](https://x.test/a_b)"],
    ["https://x.test/a[1]", "[https://x.test/a\\[1\\]](https://x.test/a%5B1%5D)"],
    ["https://app.test/#/inbox(popup:compose)", "[https://app.test/#/inbox(popup:compose)](https://app.test/#/inbox(popup:compose))"],
    ["http://localhost:8080/#!/login", "[http://localhost:8080/#\\!/login](http://localhost:8080/#!/login)"],
    ["https://x.test/~u#:~:text=a", "[https://x.test/\\~u#:\\~:text=a](https://x.test/~u#:~:text=a)"],
    // A browser reads the "\" as "/", and the link has to lead where the address does.
    ["https://good.test\\@evil.test/", "[https://good.test\\\\@evil.test/](https://good.test/@evil.test/)"],
    ["https://x.test/a_\\(b\\)", "[https://x.test/a_\\(b\\)](https://x.test/a_%28b%29)"],
    ["http://[::1]:3030/a?b[]=1", "[http://\\[::1\\]:3030/a?b\\[\\]=1](http://[::1]:3030/a?b%5B%5D=1)"],
  ])("keep their own marks: %j", (markdown, expected) => {
    expect(text(markdown)).toBe(expected);
  });

  test.each([
    `\`${A}\` and \`<${A}>\``,
    `\`\`${A}\`\``,
    `\`a\n${A}\nb\``,
    `> \`a\n> ${A}\``,
    `\`\`\`\n${A}\n\`\`\``,
    `> \`\`\`\n> <${A}>\n> \`\`\``,
    `[a](${A})`,
    `[${A}](https://y.test)`,
    `[see ${A} <${A}>](https://y.test)`,
    `[a](${A} "${A}")`,
    `[a](<${A}>)`,
    `[a](see ${A})`,
    "xhttps://x.test 1http://x.test",
    "https:// and https://. and <https://>",
    "\\https://x.test",
    // The kit ends the italics, or the struck text, inside the code, and pairs the backticks anew.
    `Run *.ts through \`a*\`, see ${A}, or \`b\`.`,
    `~~old \`a~~\`, see ${A}, or \`b\`.`,
    // A link of a part would change how the kit pairs what is around it.
    "https://x.test/a(b and https://x.test/a)b",
    "mailto:a@x.test www.x.test ftp://x.test <ftp://x.test> <javascript:alert(1)> <t3-thread://a>",
    "Files *.ts: https://a.test/*/x and [docs](https://b.test/*/y)",
    // A link would have to keep a "*" or "~~" out of the kit's reading, and that changes what is around it.
    "https://x.test/*a*~~b~~!c and <https://x.test/*> and https://x.test/a~~b",
    // No link of a part of an address in angle brackets.
    "<https://h.test/[>",
  ])("stay as they are: %j", (markdown) => {
    expect(text(markdown)).toBe(markdown);
  });

  test.each([
    "!https://x.test/a.png",
    "!<https://x.test/a.png>",
    "https://x.test/![p](https://x.test/p.png)",
    "\\https://x.test/![p](https://x.test/p.png)",
    "![p]https://x.test/p.png",
  ])("never make an image: %j", (markdown) => {
    expect(text(markdown)).not.toContain("![");
  });

  // A "\" right before a new link would take the "[" of it, and its "](" could then end an "![" further up.
  test.each([
    "![p https://?a\\<https://x.test/p.png>",
    "![p \\<https://x.test/p.png>",
    "![p https://\\<https://x.test/p.png>",
    "![p \\https://x.test/p.png",
  ])("are no address of an image: %j", (markdown) => {
    // Every link that is added keeps its "[".
    expect(text(markdown)).not.toMatch(/(?<!\\)(?:\\\\)*\\\[https/);
  });

  // The kit cuts a text into blocks and cells. The "[" of an image that may be shown has to keep its "]",
  // so that in no part of the text it can end at another one.
  test.each([
    "![p <https://h.test/[> `q](https://evil.test/p.png?`https://k.test/b\\)c\n\nr](a.png)",
    "![p <https://h.test/[> `q](/any/path?`https://k.test/b\\)c\n\nr](a.png)",
    "| ![p <https://h.test/[> `q](https://evil.test/p.png?`https://k.test/b\\)c | r](a.png) |\n|---|---|",
  ])("keep an image that may be shown on its own address: %j", (markdown) => {
    const shown = text(markdown);
    const open: number[] = [];
    let end = -1;
    for (let i = shown.indexOf("![") + 1; i < shown.length && end === -1; i += 1) {
      if (shown[i] === "\\") i += 1;
      else if (shown[i] === "[") open.push(i);
      else if (shown[i] === "]" && open.pop() !== undefined && open.length === 0) end = i;
    }
    expect(shown.slice(end)).toStartWith(`](${at("a.png")})`);
  });

  test("stop before an image that may be shown", () => {
    expect(text(`${A}![p](a.png) <${A}![p](a.png)>`)).toBe(`${link(A)}![p](${at("a.png")}) <${link(A)}![p](${at("a.png")})>`);
  });

  test("the label of a removed link can be an address", () => {
    expect(text(`[${A}](t3-thread://b)`)).toBe(link(A));
  });

  test("a long text is read once", () => {
    for (const piece of ["https://", "<https://", "a)", "https://x.test/[", "`", "> ", "*a ", "~~a ", "**`a", "http://x.test/*"]) {
      const started = performance.now();
      parts(piece.repeat(20_000));
      expect(performance.now() - started).toBeLessThan(2_000);
    }
    expect(parts(`${A}${")".repeat(100_000)}`)).toHaveLength(1);
  });
});

describe("videos", () => {
  const video = (path: string, label: string) => ({ kind: "video" as const, path, url: at(path), label });

  test.each(["mp4", "m4v", "webm", "mov", "ogv", "MP4"])("a link and an image of a %s file play", (type) => {
    const path = `/repo/a.${type}`;
    expect(parts(`[Demo](${path})`)).toEqual([video(path, "Demo")]);
    expect(parts(`![Demo](${path})`)).toEqual([video(path, "Demo")]);
  });

  test("one alone in its paragraph plays at its place", () => {
    expect(parts("Before\n\n![A demo](/repo/a.mp4)\n\nAfter")).toEqual([
      { kind: "text", text: "Before\n" },
      video("/repo/a.mp4", "A demo"),
      { kind: "text", text: "\nAfter" },
    ]);
  });

  test("one within a text plays below it, once", () => {
    expect(parts("See [the run](/repo/a.mp4) and ![](/repo/a.mp4).\n\n- [x](b.webm)\nmore")).toEqual([
      { kind: "text", text: "See the run and `/repo/a.mp4`.\n\n- x\nmore" },
      video("/repo/a.mp4", "the run"),
      video("b.webm", "x"),
    ]);
    expect(parts("[a](a.mp4)\n\nand [again](a.mp4)")).toEqual([video("a.mp4", "a"), { kind: "text", text: "\nand again" }]);
  });

  test("one named in a text and then alone plays at its place, once", () => {
    expect(parts("See [the run](/repo/a.mp4).\n\n![The run](/repo/a.mp4)")).toEqual([
      { kind: "text", text: "See the run.\n" },
      video("/repo/a.mp4", "The run"),
    ]);
  });

  test.each([
    "[![Demo](shots/a.png)](shots/demo.mp4)",
    "[**[Demo](https://x.test)**](shots/demo.mp4)",
    "[![Demo](shots/a (1).png)](shots/demo.mp4)",
  ])("the caption is words: %j", (markdown) => {
    expect(parts(markdown).at(-1)).toEqual(video("shots/demo.mp4", "Demo"));
  });

  test("an attachment of T3 Code plays", () => {
    const path = "/home/u/.t3/userdata/attachments/t-1-mp4.mp4";
    expect(parts(`Look\n\n[Attached file "My [1] clip.mp4" is saved at: ${path}]`)).toEqual([
      { kind: "text", text: "Look\n\n" },
      video(path, "My 1 clip.mp4"),
    ]);
    const other = '[Attached file "a.apk" is saved at: /home/u/a.apk]';
    expect(text(other)).toBe(other);
  });

  test("one of another site stays a link", () => {
    for (const markdown of ["[Demo](https://x.test/a.mp4)", "`[a](a.mp4)`"]) {
      expect(parts(markdown)).toEqual([{ kind: "text", text: markdown }]);
    }
    expect(text("![Demo](https://x.test/a.mp4)")).toBe("[Image: Demo](https://x.test/a.mp4)");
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
