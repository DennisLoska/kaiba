import { type AddressInfo, createServer } from "node:net";
import type { Page } from "@playwright/test";
import type { SessionEntry } from "../src/shared/sessions.ts";
import { expectNoOverflow, hideEpics, isMobile, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "/epics/example-app-42";
const AGENT = `${EPIC}/chat/issue:43`;
const SESSION = "43000000000000000000000000000001";

test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  await hideEpics(page);
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": `${testId}-${repeatEachIndex}-${retry}` });
});

/** Lets the agent of issue 43 say these, before the page opens. */
async function answer(page: Page, ...texts: (string | Pick<SessionEntry, "role" | "text">)[]): Promise<void> {
  const entries = texts.map((one, index): SessionEntry => ({
    id: `${index}`,
    role: "assistant",
    truncated: false,
    ts: "2026-01-05T10:00:00.000Z",
    ...(typeof one === "string" ? { text: one } : one),
  }));
  await page.addInitScript(
    ({ path, frame }) => {
      const original = window.fetch.bind(window);
      window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await original(input, init);
        if (!String(input).endsWith(path)) return response;
        const body = new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode(frame)) });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }, original);
    },
    { path: `/api/sessions/${SESSION}/stream`, frame: `event: session.entries\ndata: ${JSON.stringify({ reset: true, entries })}\n\n` },
  );
}
const log = (page: Page) => page.getByRole("region", { name: "Session log" });
const isLoaded = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;
const frameOf = (page: Page) => page.locator("iframe.html-card-frame");

/** Another site. It knows who connects, and what they ask for. */
async function listen() {
  const connections: string[] = [];
  const server = createServer((socket) => {
    const index = connections.push("nothing") - 1;
    socket.on("error", () => {});
    socket.on("data", (data) => {
      connections[index] = data.toString().split("\r\n")[0] ?? "";
      socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, connections, [Symbol.asyncDispose]: async () => void server.close() };
}

test("an agent shows images of its checkout, and a click enlarges them", async ({ page }, testInfo) => {
  await answer(
    page,
    { role: "user", text: 'Is this right?\n\n[Attached image "Phone.png" is saved at: shots/phone (1).svg]' },
    "The list marks what still waits:\n\n![The list of notes](shots/list.svg)\n\nAnd on a phone: ![A phone](<shots/phone (1).svg>)\n\n| Before | After |\n| --- | --- |\n| ![Before](shots/pixel.png) | none |",
  );
  await page.goto(AGENT);
  const images = log(page).getByRole("img");
  await expect(images).toHaveCount(4);
  for (const image of await images.all()) await expect.poll(() => image.evaluate(isLoaded)).toBe(true);
  await expect(log(page).getByText("is saved at")).toHaveCount(0);
  expect(await page.evaluate(() => "hacked" in window)).toBe(false);
  await expectNoOverflow(page);
  await shot(page, testInfo, "rich-text-images");

  const button = log(page).getByRole("button", { name: "View The list of notes" });
  await button.click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("heading", { name: "The list of notes" })).toBeVisible();
  await expect(viewer.getByText("1 / 3")).toBeVisible();
  await shot(page, testInfo, "rich-text-viewer");
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(button).toBeFocused();
});

test("the chat of a node on the canvas shows them too, and stays open below a large one", async ({ page }, testInfo) => {
  await answer(page, "![The list of notes](shots/list.svg)\n\n```html\n<p>Hi</p>\n```");
  await page.goto(`${EPIC}/canvas?node=issue:43`);
  const panel = page.locator(".inspector[data-open]");
  await panel.getByRole("button", { name: /^Chat/ }).click();
  const image = panel.getByRole("img", { name: "The list of notes" });
  await expect.poll(() => image.evaluate(isLoaded)).toBe(true);
  await shot(page, testInfo, "rich-text-node");
  await image.click();
  await expect(page.getByRole("dialog").getByText("1 / 1")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog").getByText("1 / 1")).toBeHidden();
  await expect(image).toBeVisible();
});

test.describe("what Kaiba cannot show", () => {
  test.use({ allowedProblems: [/^console error: Failed to load resource: .* 404 .*\/file\?path=/] });

  test("is a short text with its path, and is asked for once", async ({ page }, testInfo) => {
    const asked: string[] = [];
    page.on("request", (request) => request.url().includes("/file?") && asked.push(request.url()));
    await answer(
      page,
      "![Gone](shots/gone.png) and ![Linked](shots/link.png) and ![Outside](../outside.png)",
      "![Here](shots/pixel.png)\n\n[A report](shots/gone.html)\n\n![A clip](shots/gone.mp4)",
    );
    await page.goto(AGENT);
    for (const path of ["shots/gone.png", "shots/link.png", "../outside.png"]) {
      await expect(log(page).getByText(path, { exact: true })).toBeVisible();
    }
    await expect(log(page).getByText("Image not available:")).toHaveCount(3);
    await expect(log(page).getByText("Video not available:")).toHaveCount(1);
    await expect(log(page).getByRole("img")).toHaveCount(1);
    await log(page).getByRole("button", { name: "Preview" }).click();
    await expect(log(page).getByText("File not available.")).toBeVisible();
    await expect(frameOf(page)).toHaveCount(0);
    await shot(page, testInfo, "rich-text-missing");
    expect(new Set(asked).size).toBe(asked.length);
  });
});

/** Every kind of Markdown that T3 Code shows. */
const EVERY = [
  "# Heading one\n## Heading two\n### Heading three",
  "**bold** *italic* ***both*** ~~struck~~ __under bold__ _under italic_ `inline code`",
  "A line\nand the next one",
  "1. first\n2. second\n\n- one\n- two\n  - nested\n\n- [ ] open task\n- [x] done task",
  "| Left | Middle | Right |\n| :--- | :---: | ---: |\n| a | [server.ts](/repo/server.ts:3) | c |",
  "> a quote\n> > in a quote",
  "---",
  "```ts\nconst answer = 42;\n```",
  '[a link](https://example.com) [a titled link](https://example.com/t "Title") <https://example.com/angle> https://example.com/bare',
  "[the server](/repo/src/server.ts:12) [a thread](t3-thread://v2/example/1) [a section](#scope)",
  "An address with marks (https://example.com/A_(b)) and `https://example.com/in-code`.",
  "![a picture](shots/pixel.png)",
  "![a clip](shots/demo.webm)",
  "A footnote[^1].\n\n[^1]: Its text.",
].join("\n\n");

test("every kind of Markdown, with local files and other schemes as text", async ({ page }, testInfo) => {
  // Tall, so that the screenshot has all of it.
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 1280, height: 2000 });
  await answer(page, EVERY);
  await page.goto(AGENT);
  const shown = log(page);
  for (const name of ["Heading one", "Heading two", "Heading three"]) await expect(shown.getByRole("heading", { name })).toBeVisible();
  await expect(shown.locator("strong").first()).toHaveText("bold");
  await expect(shown.locator("del")).toHaveText("struck");
  await expect(shown.getByRole("table")).toBeVisible();
  await expect(shown.getByRole("button", { name: "Copy code" })).toBeVisible();
  await expect(shown.getByRole("link", { name: "a link", exact: true })).toHaveAttribute("href", "https://example.com");
  for (const [name, href] of [
    ["https://example.com/angle", "https://example.com/angle"],
    ["https://example.com/bare", "https://example.com/bare"],
    ["https://example.com/A_(b)", "https://example.com/A_(b)"],
  ] as const) {
    await expect(shown.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
  }
  await expect(shown.getByRole("link", { name: /in-code/ })).toHaveCount(0);
  for (const path of ["/repo/server.ts:3", "/repo/src/server.ts:12"]) {
    await expect(shown.locator("code", { hasText: path })).toBeVisible();
  }
  await expect(shown.getByText("a thread a section")).toBeVisible();
  await expect(shown.getByText("t3-thread")).toHaveCount(0);
  await expect(shown.getByText("](/repo")).toHaveCount(0);
  await expect.poll(() => shown.getByRole("img", { name: "a picture" }).evaluate(isLoaded)).toBe(true);
  await expectNoOverflow(page);
  await shot(page, testInfo, "rich-text-every");
});

test("a video of the checkout plays in the message", async ({ page }, testInfo) => {
  const parts: number[] = [];
  page.on("response", (response) => response.url().includes("demo.webm") && parts.push(response.status()));
  await answer(page, "The run:\n\n![The run](shots/demo.webm)\n\nAnd [again](shots/demo.webm).");
  await page.goto(AGENT);
  const video = log(page).locator("video");
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute("controls", "");
  await expect.poll(() => video.evaluate((one: HTMLVideoElement) => [one.videoWidth, one.paused])).toEqual([160, true]);
  await video.evaluate(async (one: HTMLVideoElement) => {
    one.muted = true;
    await one.play();
  });
  await expect.poll(() => video.evaluate((one: HTMLVideoElement) => one.currentTime)).toBeGreaterThan(0);
  expect(parts).toContain(206);
  await expectNoOverflow(page);
  await shot(page, testInfo, "rich-text-video");
});

test("a video of another site is a link, and nothing is asked from there", async ({ page }) => {
  await using elsewhere = await listen();
  await answer(page, `![A film](${elsewhere.origin}/a.mp4)\n\n[A clip](${elsewhere.origin}/b.webm)`);
  await page.goto(AGENT);
  await expect(log(page).getByRole("link", { name: "Image: A film" })).toBeVisible();
  await expect(log(page).getByRole("link", { name: "A clip" })).toBeVisible();
  await expect(log(page).locator("video")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(elsewhere.connections).toEqual([]);
});

test("an image of another site is a link, and nothing is asked from there", async ({ page }) => {
  await using elsewhere = await listen();
  await answer(
    page,
    `![A cat](${elsewhere.origin}/cat.png?q=secret) ![x" onerror="alert(1)](${elsewhere.origin}/b.png) <img src="${elsewhere.origin}/c.png" onerror="alert(1)">`,
  );
  await page.goto(AGENT);
  await expect(log(page).getByRole("link", { name: "Image: A cat" })).toHaveAttribute("href", `${elsewhere.origin}/cat.png?q=secret`);
  await expect(log(page).getByText("<img src=")).toBeVisible();
  await expect(log(page).getByRole("img")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(elsewhere.connections).toEqual([]);
});

test("a bare address next to an image makes no image of another site", async ({ page }) => {
  await using elsewhere = await listen();
  // A link of a part of these would leave the "[" of the image to end at the address of the other site.
  const messages = [`${elsewhere.origin}/p.png?`, "/elsewhere?"].map(
    (other) => `![p <https://example.com/[> \`q](${other}\`https://example.com/b\\)c\n\nr](shots/list.png)`,
  );
  await answer(
    page,
    ...messages,
    "Run *.ts through `a*`, see https://example.com/in-code, or `b`.",
    "Block *.ads.test but allow https://example.com/*/x, not `https://example.com/*/y`, see https://example.com/free or `z`.",
  );
  await page.goto(AGENT);
  await expect(log(page).locator("code", { hasText: "see https://example.com/in-code, or" })).toBeVisible();
  await expect(log(page).getByRole("link", { name: "https://example.com/free", exact: true })).toBeVisible();
  const sources = await log(page).locator("img").evaluateAll((images) => images.map((image) => image.getAttribute("src") ?? ""));
  for (const source of sources) expect(source).toMatch(/^\/api\//);
  await page.waitForTimeout(300);
  expect(elsewhere.connections).toEqual([]);
});

/** Chromium says so about the scripts that Playwright itself puts into a frame. */
const NO_SCRIPTS = /Blocked script execution in '[^']*\/(?:previews\/|file\?)/;

test.describe("HTML", () => {
  test.use({ allowedProblems: [NO_SCRIPTS] });

  test("in a message is code, and a preview after a click", async ({ page }, testInfo) => {
    const made: string[] = [];
    page.on("request", (request) => request.url().includes("/api/previews") && made.push(request.method()));
    await answer(
      page,
      "A banner:\n\n```html\n<style>p { margin: 2rem; padding: 1rem; background: rgb(200, 230, 255) }</style>\n<p>Saved <b>offline</b></p>\n<script>document.body.textContent = 'Scripts run'</script>\n```\n\nShall I use it?",
    );
    await page.goto(AGENT);
    const card = log(page).getByRole("region", { name: "HTML" });
    await expect(card.getByRole("button", { name: "Code", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(card.getByText("<script>")).toBeVisible();
    await expect(frameOf(page)).toHaveCount(0);
    expect(made).toEqual([]);
    await shot(page, testInfo, "rich-text-html-code");

    await card.getByRole("button", { name: "Preview" }).click();
    const text = page.frameLocator("iframe.html-card-frame").getByText("Saved offline");
    await expect(text).toBeVisible();
    await expect(text).toHaveCSS("background-color", "rgb(200, 230, 255)");
    await expect(frameOf(page)).toHaveAttribute("sandbox", "");
    expect(made).toEqual(["POST", "GET"]);
    // The first page can be gone by now, so each look makes a new one.
    await card.getByRole("button", { name: "Code", exact: true }).click();
    await card.getByRole("button", { name: "Preview" }).click();
    await expect(text).toBeVisible();
    expect(made).toEqual(["POST", "GET", "POST", "GET"]);
    await expectNoOverflow(page);
    await shot(page, testInfo, "rich-text-html-preview");
    await card.getByRole("button", { name: "Code", exact: true }).click();
    await expect(frameOf(page)).toHaveCount(0);
  });

  test("in a file is below the text that links to it, and loads after a click", async ({ page }, testInfo) => {
    await answer(page, "All cases are in [the report](shots/report.html).");
    await page.goto(AGENT);
    const card = log(page).getByRole("region", { name: "HTML file shots/report.html" });
    await expect(log(page).getByText("All cases are in the report.")).toBeVisible();
    await expect(frameOf(page)).toHaveCount(0);
    await card.getByRole("button", { name: "Preview" }).click();
    await expect(page.frameLocator("iframe.html-card-frame").getByRole("heading", { name: "Offline queue" })).toBeVisible();
    await shot(page, testInfo, "rich-text-html-file");
    await card.getByRole("button", { name: "Code", exact: true }).click();
    await expect(card.getByText("<!doctype html>")).toBeVisible();
    await expectNoOverflow(page);
  });

  test.describe("that attacks", () => {
    // Chromium tells about what it has blocked.
    test.use({ allowedProblems: [/Content Security Policy|Blocked script execution|sandboxed|ERR_BLOCKED_BY_CSP|Failed to load resource/i] });

    const attack = (origin: string) => `
      <link rel="preconnect" href="${origin}"><link rel="stylesheet" href="${origin}/a.css"><link rel="prefetch" href="${origin}/p">
      <noscript><link rel="preconnect" href="${origin}"></noscript>
      <meta http-equiv="refresh" content="0;url=${origin}/refresh">
      <style>@import "${origin}/b.css"; @font-face { font-family: x; src: url(${origin}/x.woff) } p { font-family: x; background: url(${origin}/c.png) }</style>
      <img src="${origin}/d.png" onerror="parent.hacked = true"><video src="${origin}/v.mp4" poster="${origin}/v.png"></video>
      <svg><image href="${origin}/e.png"/><script>parent.hacked = true</script></svg>
      <iframe src="${origin}/f"></iframe><object data="${origin}/g"></object>
      <script>top.hacked = true; fetch("${origin}/h"); localStorage.x = 1</script>
      <form action="${origin}/i"><button>Send</button></form><a href="${origin}/j">Away</a>
      <a href="${origin}/k" target="_blank">New</a><a href="/epics" target="_top">Top</a><p>Shown</p>`;

    async function expectStill(page: Page): Promise<void> {
      const frame = page.frameLocator("iframe.html-card-frame");
      await expect(frame.getByText("Shown")).toBeVisible();
      const address = page.url();
      await frame.getByRole("button", { name: "Send" }).click();
      for (const name of ["New", "Top", "Away"]) {
        const link = frame.getByText(name, { exact: true });
        if (await link.isVisible()) await link.click();
      }
      await page.waitForTimeout(500);
      expect(page.url()).toBe(address);
      expect(page.context().pages()).toHaveLength(1);
      expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    }

    test("runs nothing, loads nothing and leads nowhere", async ({ page }) => {
      await using elsewhere = await listen();
      await answer(page, `\`\`\`html\n${attack(elsewhere.origin)}\n\`\`\``);
      await page.goto(AGENT);
      await log(page).getByRole("button", { name: "Preview" }).click();
      await expectStill(page);
      expect(elsewhere.connections).toEqual([]);
    });

    test("opens no connection for what only a browser takes for a tag", async ({ page }) => {
      await using elsewhere = await listen();
      const inner = `<iframe src="${elsewhere.origin}"></iframe>`;
      for (const hidden of [
        `<template><col><style></template>${inner}`,
        `<div><svg></div><style><!--</style>${inner}-->`,
        `<<script></script>${inner.slice(1)}`,
      ]) {
        await answer(page, `\`\`\`html\n<p>Shown</p>${hidden}\n\`\`\``);
        await page.goto(AGENT);
        await log(page).getByRole("button", { name: "Preview" }).click();
        await expect(page.frameLocator("iframe.html-card-frame").getByText("Shown")).toBeVisible();
        await page.waitForTimeout(500);
        expect.soft(elsewhere.connections.splice(0), hidden).toEqual([]);
      }
    });

    test("does no more when only the policy and the sandbox hold it", async ({ page }) => {
      await using elsewhere = await listen();
      const html = attack(elsewhere.origin);
      await page.route("**/api/previews/*", async (route) => route.fulfill({ response: await route.fetch(), body: html }));
      await answer(page, "```html\n<p>x</p>\n```");
      await page.goto(AGENT);
      await log(page).getByRole("button", { name: "Preview" }).click();
      await expectStill(page);
      // A connection can be opened before the policy is asked, but nobody gets a request.
      expect(elsewhere.connections.filter((request) => request !== "nothing")).toEqual([]);
    });
  });
});

// #244 mounts the assistant in the new-epic draft; run these there
test.describe.fixme("the assistant", () => {
  test.use({ allowedProblems: [NO_SCRIPTS] });

  test("shows a file of an agent, and HTML", async ({ page }, testInfo) => {
    await page.goto(`${EPIC}/chat`);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(
      "say: The agent made this:\n\n![The list of notes](~/app/shots/list.svg)\n\n```html\n<p>Hello</p>\n```",
    );
    await page.getByRole("button", { name: "Send message" }).click();
    const image = page.getByRole("img", { name: "The list of notes" });
    await expect.poll(() => image.evaluate(isLoaded)).toBe(true);
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.frameLocator("iframe.html-card-frame").getByText("Hello")).toBeVisible();
    if (!isMobile(testInfo)) await expectNoOverflow(page);
    await shot(page, testInfo, "rich-text-assistant");
  });
});
