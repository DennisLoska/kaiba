import type { Locator, Page } from "@playwright/test";
import type {
  AgentSession,
  DeliveryStatus,
  SessionDelivery,
  SessionEntry,
  SessionState,
} from "../src/shared/sessions.ts";
import { isMobile } from "./pages.ts";
import { expect, test } from "./problems.ts";

// What the agents say and what Kaiba answers comes from a fake in the page, so each test decides both.
// Only one test talks to the fixture server.

const CANVAS = "/epics/example-app-42/canvas";
const AGENT = "a".repeat(32);
const REVIEWER = "b".repeat(32);
const MENTION = "c".repeat(32);
const OTHER = "d".repeat(32);

/**
 * What a request gets: `accept` a new delivery, `lose` no answer, `wait` one when the test says so. What
 * that one is can still change until then.
 */
type Answer = "accept" | "lose" | "wait" | { status: number; error: string };
interface Setup {
  lists: Record<string, AgentSession[]>;
  logs: Record<string, SessionEntry[]>;
  states: Record<string, SessionState>;
}
interface Fake extends Setup {
  answer: Answer;
  listStatus: number;
  /** How often the page asked for a list. */
  listed: number;
  calls: { path: string; body: unknown }[];
  open: { id: string; send: (event: string, data: unknown) => void; end: () => void }[];
  /** The most streams that were open at the same time. */
  peak: number;
  /** Sessions whose stream ends before its first entries. */
  silent: string[];
  /** Answers the request that waits. */
  finish: () => void;
}
declare global {
  interface Window {
    fake: Fake;
  }
}

/** Runs in the page. An answer that is made there logs no network error. */
function install({ free, ...setup }: Setup & { free: SessionState }) {
  const fake: Fake = {
    ...setup,
    answer: "accept",
    listStatus: 200,
    listed: 0,
    calls: [],
    open: [],
    peak: 0,
    silent: [],
    finish: () => {},
  };
  window.fake = fake;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const list = (node: string) => {
    fake.listed += 1;
    if (fake.listStatus !== 200) return json({ error: "Broken" }, fake.listStatus);
    return json({ sessions: fake.lists[node] ?? [] });
  };
  const stream = (id: string, signal: AbortSignal) => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const leave = () => {
          fake.open = fake.open.filter((each) => each !== me);
        };
        const me: Fake["open"][number] = {
          id,
          send: (event, data) =>
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
          end() {
            leave();
            controller.close();
          },
        };
        if (fake.silent.includes(id)) return controller.close();
        fake.open.push(me);
        fake.peak = Math.max(fake.peak, fake.open.length);
        signal.addEventListener("abort", () => {
          if (!fake.open.includes(me)) return;
          leave();
          controller.error(signal.reason);
        });
        me.send("session.entries", { reset: true, entries: fake.logs[id] ?? [] });
        me.send("session.state", fake.states[id] ?? free);
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  };
  const post = async (path: string, body: unknown) => {
    fake.calls.push({ path, body });
    const delivery: SessionDelivery = {
      id: `delivery-${fake.calls.length}`,
      status: "queued",
      createdAt: "2026-01-05T10:48:00.000Z",
      error: null,
    };
    if (fake.answer === "wait") await new Promise<void>((resolve) => (fake.finish = resolve));
    const { answer } = fake;
    if (answer === "lose") throw new TypeError("Failed to fetch");
    if (typeof answer === "object") return json({ error: answer.error }, answer.status);
    return json({ delivery }, 202);
  };

  const original = window.fetch;
  const replacement = async (input: URL | RequestInfo, init?: RequestInit) => {
    const path = String(input);
    // The page encodes the colon of a node ID.
    const node = /^\/api\/epics\/[^/]+\/nodes\/([^/]+)\/sessions$/.exec(path)?.[1];
    if (node !== undefined) return list(decodeURIComponent(node));
    const [, id, what] = /^\/api\/sessions\/([^/]+)\/(\w+)$/.exec(path) ?? [];
    if (id === undefined || what === undefined) return original(input, init);
    if (what === "stream") return stream(id, init?.signal as AbortSignal);
    return post(path, JSON.parse(String(init?.body)));
  };
  window.fetch = Object.assign(replacement, original);
}

const session = (id: string, more: Partial<AgentSession> = {}): AgentSession => ({
  id,
  provider: "claudeAgent",
  title: null,
  matchType: "thread",
  branch: null,
  updatedAt: "2026-01-05T10:00:00.000Z",
  sendMode: "when-idle",
  sendReason: null,
  held: false,
  ...more,
});
/** Newer than the agent of the node, as a reviewer usually is. */
const reviewer = (more: Partial<AgentSession> = {}) =>
  session(REVIEWER, {
    provider: "codex",
    title: "Review",
    matchType: "worktree",
    updatedAt: "2026-01-05T11:00:00.000Z",
    ...more,
  });
const mention = session(MENTION, { provider: "antigravity", matchType: "mention" });

const entry = (id: string, text: string, more: Partial<SessionEntry> = {}): SessionEntry => ({
  id,
  role: "assistant",
  text,
  truncated: false,
  ts: "2026-01-05T10:47:58.000Z",
  ...more,
});
const talk: SessionEntry[] = [
  entry("1", "Add a note store.", { role: "user" }),
  entry("2", "I start with a failing test."),
  entry("3", "Write: tests/store.test.ts", { role: "tool" }),
];
/** More than any log can show at once. */
const longTalk = Array.from({ length: 30 }, (_, index) =>
  entry(`long-${index}`, `Step ${index}\n\nwith a second paragraph`),
);

const FREE: SessionState = {
  sendMode: "when-idle",
  sendReason: null,
  held: false,
  deliveries: [],
  interrupt: { deliveryId: null, reason: "No turn from Kaiba is running" },
};
const delivery = (
  id: string,
  status: DeliveryStatus,
  error: string | null = null,
): SessionDelivery => ({ id, status, createdAt: "2026-01-05T10:48:00.000Z", error });
/** Kaiba runs the turn of `id`. */
const running = (id: string, ...more: SessionDelivery[]): SessionState => ({
  ...FREE,
  held: true,
  deliveries: [delivery(id, "sending"), ...more],
  interrupt: { deliveryId: id, reason: null },
});

const card = (page: Page, id: string) => page.locator(`[data-node="${id}"]`);
const inspector = (page: Page) => page.locator(".inspector[data-open]");
const panel = (page: Page) => page.locator('[data-panel="session"]');
const tab = (page: Page, name: string | RegExp) => inspector(page).getByRole("tab", { name });
const log = (page: Page) => page.getByRole("region", { name: "Session log" });
const row = (page: Page, id: string) => log(page).locator(`[data-entry="${id}"]`);
const field = (page: Page) => page.getByRole("textbox", { name: /^Message to/ });
const button = (page: Page, name: string) =>
  panel(page).getByRole("button", { name, exact: true });
const hint = (page: Page) => page.getByTestId("session-hint");
const deliveries = (page: Page) => page.getByTestId("delivery");
const picker = (page: Page) => page.getByRole("combobox", { name: "Session" });
const details = (page: Page) => page.getByTestId("context-card");

async function choose(page: Page, id: string) {
  await card(page, id).focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toContainText(id);
}
async function openCanvas(page: Page) {
  await page.goto(CANVAS);
  // On a busy machine a new browser takes seconds to draw anything.
  await expect(card(page, "phase:charter")).toBeVisible({ timeout: 15_000 });
}
/** Opens the session of `issue:43`, which is that of its own agent unless the test says otherwise. */
async function start(page: Page, setup: Partial<Setup> = {}) {
  const lists = { "issue:43": [session(AGENT)], "issue:44": [session(OTHER)], ...setup.lists };
  const logs = { [AGENT]: talk, ...setup.logs };
  await page.addInitScript(install, { lists, logs, states: setup.states ?? {}, free: FREE });
  await openCanvas(page);
  await choose(page, "issue:43");
  await expect(field(page)).toBeVisible();
  // A click with `force` does not wait for the sheet, and would hit what is behind it.
  await inspector(page).evaluate((element) =>
    Promise.all(element.getAnimations().map(({ finished }) => finished)),
  );
  // A state arrives on an open stream only.
  await expect.poll(() => openIds(page)).toHaveLength(1);
}
async function pick(page: Page, name: RegExp) {
  await picker(page).click();
  await page.getByRole("option", { name }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

const openIds = (page: Page) => page.evaluate(() => window.fake.open.map(({ id }) => id));
const calls = (page: Page) => page.evaluate(() => window.fake.calls);
const sent = async (page: Page) => (await calls(page)).map(({ body }) => (body as { text: string }).text);
const listed = (page: Page) => page.evaluate(() => window.fake.listed);
const answer = (page: Page, next: Answer) =>
  page.evaluate((value) => void (window.fake.answer = value), next);
/** Also for the streams that open later. */
const setState = (page: Page, next: SessionState) =>
  page.evaluate((state) => {
    for (const { id, send } of window.fake.open) {
      window.fake.states[id] = state;
      send("session.state", state);
    }
  }, next);
const say = (page: Page, entries: SessionEntry[], reset = false) =>
  page.evaluate((data) => {
    for (const { send } of window.fake.open) send("session.entries", data);
  }, { reset, entries });

/** The page comes back from behind another tab, and loads this list. */
const reload = (page: Page, sessions: AgentSession[]) =>
  page.evaluate((next) => {
    window.fake.lists["issue:43"] = next;
    for (const value of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  }, sessions);

const gapBelow = (page: Page) =>
  log(page).evaluate((element) =>
    Math.round(element.scrollHeight - element.scrollTop - element.clientHeight),
  );
/** Where the camera is, as soon as it has not moved for a while. */
async function resting(page: Page): Promise<string> {
  let last = "";
  let same = 0;
  await expect
    .poll(
      async () => {
        const now = await page.getByTestId("world").evaluate((world) =>
          world.dataset.moving === undefined && world.dataset.morph === undefined
            ? getComputedStyle(world).transform
            : "moving",
        );
        same = now === last && now !== "moving" ? same + 1 : 0;
        last = now;
        return same;
      },
      { intervals: [150] },
    )
    .toBeGreaterThanOrEqual(3);
  return last;
}
const isBlocked = (locator: Locator) => expect(locator).toHaveAttribute("aria-disabled", "true");
const isReady = (locator: Locator) => expect(locator).toHaveAttribute("aria-disabled", "false");

test("a card of an agent opens its session, and another one its overview", async ({ page }) => {
  await openCanvas(page);
  await card(page, "issue:43").focus();
  await resting(page);
  await card(page, "issue:43").click();
  await expect(tab(page, "Session")).toHaveAttribute("aria-selected", "true");
  await expect(log(page)).toContainText("I start with a failing test");
  // The second click on a card keeps the tab that the user chose.
  await tab(page, "Overview").click();
  await resting(page);
  await card(page, "issue:43").click();
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true");

  await choose(page, "issue:44");
  await expect(tab(page, "Session")).toHaveAttribute("aria-selected", "true");
  await choose(page, "phase:charter");
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true");

  // A link chooses the card before the user does anything.
  await page.goto(`${CANVAS}?node=issue:43`);
  await expect(log(page)).toContainText("I start with a failing test", { timeout: 15_000 });
  await expect(tab(page, "Session")).toHaveAttribute("aria-selected", "true");
});

test("a message goes over HTTP to the agent and shows up in its log", async ({
  page,
}, testInfo) => {
  await openCanvas(page);
  await choose(page, "issue:43");
  await expect(log(page)).toContainText("I start with a failing test");
  // The tests of all projects share this session, so only the own text counts.
  const text = `Hello from ${testInfo.project.name}`;
  await field(page).fill(text);
  const answered = page.waitForResponse((response) => response.url().endsWith("/messages"));
  await button(page, "Send").click();
  expect((await answered).status()).toBe(202);
  await expect(log(page).getByText(text)).toBeVisible();
  await expect(field(page)).toHaveValue("");
});

test("the agent of the node comes first, and each session keeps its own draft", async ({ page }) => {
  await start(page, {
    lists: { "issue:43": [reviewer(), session(AGENT, { title: "Note store" })] },
    logs: { [REVIEWER]: [entry("r", "The transaction covers both tables.")] },
  });
  await expect(picker(page)).toContainText("Claude Code · Note store");
  await expect(panel(page)).toContainText("This node's agent");
  await expect(row(page, "2")).toBeVisible();
  expect(await openIds(page)).toEqual([AGENT]);
  if (!(await details(page).isVisible())) await button(page, "Details").click();
  await expect(details(page)).toContainText("implementer");
  await field(page).fill("For the author");

  await picker(page).click();
  // Nothing says which role the others have.
  await expect(page.getByRole("option", { name: /Note store/ })).toContainText(
    "This node's agent · implementer · Free",
  );
  await expect(page.getByRole("option", { name: /Codex/ })).toContainText("Same worktree · Free");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);

  await pick(page, /Codex/);
  await expect(panel(page)).toContainText("Same worktree");
  await expect(row(page, "r")).toBeVisible();
  await expect(row(page, "2")).toHaveCount(0);
  await expect(page.getByLabel("Message to Codex")).toHaveValue("");
  expect(await openIds(page)).toEqual([REVIEWER]);
  // The role of the node says nothing about its reviewer.
  await expect(details(page)).toContainText("Codex");
  await expect(details(page)).not.toContainText("implementer");

  await pick(page, /Note store/);
  await expect(page.getByLabel("Message to Claude Code")).toHaveValue("For the author");
  await expect(row(page, "2")).toBeVisible();
});

test("a node without a session says so, and a failed list can be tried again", async ({ page }) => {
  await page.addInitScript(install, { lists: {}, logs: {}, states: {}, free: FREE });
  await openCanvas(page);
  await choose(page, "issue:43");
  await expect(panel(page)).toContainText("No agent session found for this node.");
  await expect(details(page)).toContainText("Merged");
  // The node knows its agent also without a session.
  await expect(details(page).locator("dt:text-is('Agent') + dd")).toHaveText(
    "implementer · example/builder-1",
  );
  await expect(field(page)).toHaveCount(0);

  await page.evaluate(() => void (window.fake.listStatus = 500));
  await choose(page, "issue:44");
  await expect(panel(page)).toContainText("The sessions could not be loaded.");
  await page.evaluate((found) => {
    window.fake.listStatus = 200;
    window.fake.lists["issue:44"] = [found];
  }, session(OTHER));
  await button(page, "Try again").click();
  await expect(field(page)).toBeVisible();
  await expect(panel(page)).not.toContainText("could not be loaded");
  await expect(inspector(page)).toBeFocused();
});

test("new entries arrive, a known one is replaced, and the others stay", async ({ page }) => {
  await start(page);
  await expect(log(page).locator("[data-entry]")).toHaveCount(3);
  const before = await row(page, "1").elementHandle();
  await say(page, [
    entry("2", "I start with **two** failing tests.", { truncated: true }),
    entry("4", "Both are green now."),
  ]);
  await expect(row(page, "4")).toContainText("Both are green now.");
  await expect(row(page, "2").locator("strong")).toHaveText("two");
  await expect(row(page, "2")).toContainText("Cut off here.");
  await expect(row(page, "4")).not.toContainText("Cut off here.");
  const ids = () =>
    log(page)
      .locator("[data-entry]")
      .evaluateAll((all) => all.map((element) => element.getAttribute("data-entry")));
  expect(await ids()).toEqual(["1", "2", "3", "4"]);
  // Else a text that somebody is selecting would be gone with every new entry.
  expect(await row(page, "1").evaluate((now, then) => now === then, before)).toBe(true);

  await say(page, [entry("9", "A fresh start.")], true);
  await expect(row(page, "9")).toBeVisible();
  expect(await ids()).toEqual(["9"]);
});

test("the log follows its end until the reader scrolls up", async ({ page }) => {
  await start(page, { logs: { [AGENT]: longTalk } });
  const jump = button(page, "Jump to latest");
  await expect(row(page, "long-29")).toBeVisible();
  await expect.poll(() => gapBelow(page)).toBeLessThanOrEqual(1);
  for (let index = 0; index < 8; index += 1) {
    await say(page, [entry(`new-${index}`, `News ${index}\n\nand more\n\nand more`)]);
  }
  await expect(row(page, "new-7")).toBeInViewport();
  await expect.poll(() => gapBelow(page)).toBeLessThanOrEqual(1);
  await expect(jump).toHaveCount(0);

  await log(page).evaluate((element) => element.scrollTo(0, 100));
  await expect(jump).toBeVisible();
  await say(page, [entry("unseen", "Nobody reads this yet.")]);
  await expect(row(page, "unseen")).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(await log(page).evaluate((element) => element.scrollTop)).toBe(100);

  await jump.click();
  await expect.poll(() => gapBelow(page)).toBeLessThanOrEqual(1);
  await expect(log(page)).toBeFocused();
  await expect(jump).toHaveCount(0);
  await say(page, [entry("seen", "And it follows again.\n\nTo the end.")]);
  await expect(row(page, "seen")).toBeInViewport();
  await expect.poll(() => gapBelow(page)).toBeLessThanOrEqual(1);
});

test("at the cap, the log follows its end, and a reader further up is not moved", async ({ page }) => {
  // As many entries as the page keeps, all with the same height: for each new one, an old one goes.
  const full = Array.from({ length: 300 }, (_, index) => entry(`full-${index}`, `Step ${index}`));
  await start(page, { logs: { [AGENT]: full } });
  const jump = button(page, "Jump to latest");
  const entries = log(page).locator("[data-entry]");
  await expect(entries).toHaveCount(300);
  await expect.poll(() => gapBelow(page)).toBeLessThanOrEqual(1);
  const more = async (name: string) => {
    for (let index = 0; index < 5; index += 1) {
      await say(page, [0, 1].map((part) => entry(`${name}-${index}-${part}`, `Step ${index}`)));
      await expect(row(page, `${name}-${index}-1`)).toHaveCount(1);
      // A frame for the scroll event of the browser, and one for what it causes.
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    }
    await expect(entries).toHaveCount(300);
  };
  await more("followed");
  await expect(jump).toHaveCount(0);
  await expect(row(page, "followed-4-1")).toBeInViewport();
  expect(await gapBelow(page)).toBeLessThanOrEqual(1);

  const read = row(page, "full-150");
  await read.evaluate((element) => element.scrollIntoView());
  await expect(jump).toBeVisible();
  const before = (await read.boundingBox())?.y ?? 0;
  await more("unseen");
  await expect(jump).toBeVisible();
  expect(Math.abs(((await read.boundingBox())?.y ?? -1000) - before)).toBeLessThanOrEqual(1);

  await jump.click();
  await expect(row(page, "unseen-4-1")).toBeInViewport();
  await more("again");
  await expect(jump).toHaveCount(0);
  await expect(row(page, "again-4-1")).toBeInViewport();
});

test("the page says what happens to a message before it is sent", async ({ page }) => {
  await start(page, { lists: { "issue:43": [session(AGENT), reviewer()] } });
  const word = page.getByTestId("session-state");
  const thread = panel(page).getByRole("link", { name: "Open thread" });
  const held: SessionState = { ...FREE, held: true };
  const HELD = "Waits until the other program closes this session. It does not reach the running turn.";

  await expect(hint(page)).toHaveText("Kaiba resumes the session with this message.");
  await expect(word).toHaveText("Free");
  await setState(page, { ...FREE, sendMode: "live", held: null });
  await expect(hint(page)).toHaveText("The agent gets this at once.");
  await expect(word).toHaveText("State unknown");
  await setState(page, running("turn"));
  await expect(hint(page)).toHaveText("Waits until the current turn ends.");
  await expect(word).toHaveText("Working on your message");
  await expect(thread).toHaveCount(0);
  await setState(page, held);
  await expect(hint(page)).toHaveText(HELD);
  await expect(word).toHaveText("In use");
  await expect(thread).toHaveAttribute("href", "t3-thread://v2/example/43");

  const reason = "The folder of this session no longer exists";
  await setState(page, { ...FREE, sendMode: "unsupported", sendReason: reason });
  await expect(hint(page)).toHaveText(reason);
  await expect(thread).toHaveCount(0);
  await field(page).fill("Anybody there?");
  await isBlocked(button(page, "Send"));
  await field(page).press("Enter");
  await field(page).press("Control+Enter");
  await button(page, "Send").click({ force: true });
  expect(await calls(page)).toEqual([]);
  // The same way works as soon as the session takes messages.
  await setState(page, FREE);
  await isReady(button(page, "Send"));
  await field(page).fill("Anybody there?");
  await field(page).press("Control+Enter");
  await expect.poll(() => sent(page)).toEqual(["Anybody there?"]);

  // The thread of the node is not that of its reviewer.
  await pick(page, /Codex/);
  await setState(page, held);
  await expect(hint(page)).toHaveText(HELD);
  await expect(thread).toHaveCount(0);
});

test("Enter sends with a keyboard and breaks the line on a phone", async ({ page }, testInfo) => {
  await start(page);
  await field(page).fill("One");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("two");
  await expect(field(page)).toHaveValue("One\ntwo");
  // The Enter and the Escape of an input method only end its composition.
  for (const key of ["Enter", "Escape"]) {
    await field(page).dispatchEvent("keydown", {
      key,
      ctrlKey: key === "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
  }
  await expect(field(page)).toBeFocused();
  await expect(inspector(page)).toBeVisible();
  expect(await calls(page)).toEqual([]);

  await page.keyboard.press("Enter");
  if (isMobile(testInfo)) {
    await expect(field(page)).toHaveValue("One\ntwo\n");
    expect(await calls(page)).toEqual([]);
  } else {
    await expect
      .poll(() => calls(page))
      .toEqual([{ path: `/api/sessions/${AGENT}/messages`, body: { text: "One\ntwo" } }]);
    await expect(field(page)).toHaveValue("");
  }
  const before = (await calls(page)).length;
  await field(page).fill("Three");
  await page.keyboard.press("Control+Enter");
  await expect.poll(() => sent(page)).toHaveLength(before + 1);
  expect((await sent(page)).at(-1)).toBe("Three");
  await expect(field(page)).toHaveValue("");
});

test("a message that did not get through stays in the field", async ({ page }) => {
  await start(page);
  await field(page).fill("Keep me");
  const expectKept = async (text: string) => {
    await expect(panel(page).getByText(text)).toBeVisible();
    await expect(field(page)).toHaveValue("Keep me");
    await expect(field(page)).toBeEditable();
  };
  await answer(page, "lose");
  await button(page, "Send").click();
  await expectKept(
    "No answer from Kaiba. The message may have arrived. Check the log before you send it again.",
  );
  await answer(page, { status: 409, error: "Too many messages wait for this session" });
  await button(page, "Send").click();
  await expectKept("Too many messages wait for this session");
  const before = await listed(page);
  await answer(page, { status: 404, error: "Session not found" });
  await button(page, "Send").click();
  await expectKept("Kaiba has restarted. Send it again.");
  // Only a list makes the session known again.
  await expect.poll(() => listed(page)).toBeGreaterThan(before);

  await answer(page, "wait");
  await field(page).press("Control+Enter");
  await expect(field(page)).not.toBeEditable();
  await field(page).press("Control+Enter");
  await page.keyboard.type("more");
  await button(page, "Nudge").click({ force: true });
  await button(page, "Send").click({ force: true });
  await expect(field(page)).toHaveValue("Keep me");
  expect(await calls(page)).toHaveLength(4);
  await page.evaluate(() => window.fake.finish());
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeEditable();
});

test("the text of a failed delivery comes back once", async ({ page }) => {
  await start(page);
  const fail = (...ids: string[]) =>
    setState(page, {
      ...FREE,
      deliveries: ids.map((id) => delivery(id, "failed", "The agent did not start")),
    });
  // The state can arrive before the answer to the request.
  await answer(page, "wait");
  await field(page).fill("First");
  await button(page, "Send").click();
  await expect(field(page)).not.toBeEditable();
  await fail("delivery-1");
  await expect(deliveries(page)).toContainText("Failed: The agent did not start");
  await page.evaluate(() => window.fake.finish());
  await expect(field(page)).toBeEditable();
  await expect(field(page)).toHaveValue("First");
  await field(page).fill("");
  await setState(page, { ...FREE, held: true, deliveries: [delivery("delivery-1", "failed", "Again")] });
  await expect(deliveries(page)).toContainText("Failed: Again");
  await expect(field(page)).toHaveValue("");

  // With a draft in the way, the user decides.
  await answer(page, "accept");
  for (const [index, text] of ["Second", "Third"].entries()) {
    await field(page).fill(text);
    await button(page, "Send").click();
    await expect(field(page)).toHaveValue("");
    expect(await calls(page)).toHaveLength(index + 2);
  }
  await field(page).fill("My draft");
  await fail("delivery-2", "delivery-3");
  await expect(deliveries(page)).toHaveCount(2);
  await expect(field(page)).toHaveValue("My draft");
  const [second, third] = [deliveries(page).nth(0), deliveries(page).nth(1)];
  await expect(second).toContainText("Second");
  await third.getByRole("button", { name: "Discard" }).click();
  await expect(third.getByRole("button")).toHaveCount(0);
  await expect(field(page)).toHaveValue("My draft");
  await expect(inspector(page)).toBeFocused();
  await second.getByRole("button", { name: "Put it back" }).click();
  await expect(field(page)).toHaveValue("My draft\n\nSecond");
  await expect(button(page, "Put it back")).toHaveCount(0);
  await expect(inspector(page)).toBeFocused();
});

test("a failed request does not hide the text of a delivery that failed meanwhile", async ({
  page,
}) => {
  await start(page);
  await field(page).fill("First");
  await button(page, "Send").click();
  await expect(field(page)).toHaveValue("");
  await answer(page, "wait");
  await field(page).fill("Second");
  await button(page, "Send").click();
  await expect(field(page)).not.toBeEditable();
  await setState(page, { ...FREE, deliveries: [delivery("delivery-1", "failed", "It did not start")] });
  await expect(deliveries(page)).toContainText("Failed: It did not start");

  await answer(page, "lose");
  await page.evaluate(() => window.fake.finish());
  await expect(field(page)).toBeEditable();
  await expect(field(page)).toHaveValue("Second");
  await expect(panel(page)).toContainText("No answer from Kaiba.");
  await button(page, "Put it back").click();
  await expect(field(page)).toHaveValue("Second\n\nFirst");
});

test("a session that only mentions the node gets nothing before the user agrees", async ({
  page,
}) => {
  await start(page, { lists: { "issue:43": [mention], "issue:44": [session(OTHER), mention] } });
  const agree = button(page, "Use this agent");
  const needsConsent = async () => {
    await expect(hint(page)).toHaveText("This session only mentions the node.");
    await expect(agree).toBeVisible();
    await isBlocked(button(page, "Send"));
  };
  await needsConsent();
  await button(page, "Nudge").click({ force: true });
  await expect(field(page)).toHaveValue("");
  await field(page).fill("Hello");
  await field(page).press("Control+Enter");
  await button(page, "Send").click({ force: true });
  expect(await calls(page)).toEqual([]);

  await agree.click();
  await expect(agree).toHaveCount(0);
  await expect(inspector(page)).toBeFocused();
  await expect(hint(page)).toHaveText("Kaiba resumes the session with this message.");
  await button(page, "Send").click();
  await expect.poll(() => sent(page)).toEqual(["Hello"]);

  // It only holds for the node where the user said so. There, a choice in the picker says it too.
  await choose(page, "issue:44");
  await pick(page, /Antigravity/);
  await expect(hint(page)).toHaveText("Kaiba resumes the session with this message.");
  await choose(page, "issue:43");
  await field(page).fill("Hello again");
  await needsConsent();
});

test("a steering button only writes the text", async ({ page }) => {
  await start(page);
  const NUDGE =
    "Say in two sentences what you are doing and what blocks you. Then continue with the next step.";
  await button(page, "Nudge").click();
  await expect(field(page)).toHaveValue(NUDGE);
  await expect(field(page)).toBeFocused();
  await button(page, "Nudge").click();
  await expect(field(page)).toHaveValue(NUDGE);

  await field(page).fill("The tests are red.");
  await button(page, "Pivot").click();
  // The user goes on writing where the text ends.
  await page.keyboard.type(" Use SQLite.");
  await expect(field(page)).toHaveValue(
    "The tests are red.\n\nChange of plan. Drop the current approach and do this instead: Use SQLite.",
  );
  await field(page).fill("");
  await button(page, "Unblock").click();
  await expect(field(page)).toHaveValue(
    "You are unblocked. This is the decision you were waiting for:",
  );
  expect(await calls(page)).toEqual([]);
});

test("only the turn that the dialog was opened for is stopped", async ({ page }) => {
  await start(page, { states: { [AGENT]: running("turn-1", delivery("next", "queued")) } });
  const stop = button(page, "Stop turn");
  const dialog = page.getByRole("dialog", { name: "Stop this turn?" });
  const keep = dialog.getByRole("button", { name: "Keep running" });
  await isReady(stop);
  await stop.click();
  await expect(keep).toBeFocused();
  await expect(dialog).toContainText("Changes that it already made stay.");
  await expect(dialog).toContainText("1 more message waits. Kaiba sends it right after this.");
  await keep.click();
  await expect(dialog).toHaveCount(0);
  await expect(stop).toBeFocused();
  expect(await calls(page)).toEqual([]);

  await stop.click();
  await expect(keep).toBeFocused();
  // While the user thinks, the turn ends and the next one starts.
  await setState(page, running("turn-2", delivery("b", "queued"), delivery("c", "queued")));
  await expect(dialog).toContainText(
    "2 more messages wait. Kaiba sends the next one right after this.",
  );
  await answer(page, { status: 409, error: "This turn has already ended." });
  await dialog.getByRole("button", { name: "Stop turn" }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => calls(page))
    .toEqual([{ path: `/api/sessions/${AGENT}/interrupt`, body: { deliveryId: "turn-1" } }]);
  await expect(stop).toBeFocused();
  await expect(panel(page).getByText("This turn has already ended.")).toBeVisible();

  // A turn of somebody else: the button says why not.
  const reason = "Another program runs this session. Stop it there.";
  await setState(page, { ...FREE, held: true, interrupt: { deliveryId: null, reason } });
  await isBlocked(stop);
  await stop.click({ force: true });
  await expect(panel(page).getByRole("status").getByText(reason)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(await calls(page)).toHaveLength(1);
});

test("a waiting message can be taken back", async ({ page }) => {
  await start(page, {
    states: { [AGENT]: running("turn", delivery("one", "queued"), delivery("two", "queued")) },
  });
  await expect(deliveries(page)).toHaveText([/^Working on it/, /^Waiting/, /^Waiting/]);
  // A turn that runs is stopped with its own button, which asks first.
  await expect(deliveries(page).nth(0).getByRole("button")).toHaveCount(0);
  await deliveries(page).nth(2).getByRole("button", { name: "Withdraw" }).click();
  await expect
    .poll(() => calls(page))
    .toEqual([{ path: `/api/sessions/${AGENT}/interrupt`, body: { deliveryId: "two" } }]);
  await setState(page, running("turn", delivery("one", "queued"), delivery("two", "stopped")));
  await expect(inspector(page)).toBeFocused();
  await expect(deliveries(page)).toHaveText([/^Working on it/, /^Waiting/, /^Stopped/]);
  await expect(button(page, "Withdraw")).toHaveCount(1);
});

test("a refused stop is told next to the error of a message that was not sent", async ({ page }) => {
  await start(page, { states: { [AGENT]: running("turn") } });
  const status = panel(page).getByRole("status");
  const sendError = status.getByText("Too many requests. Try again in a minute.");
  await answer(page, { status: 429, error: "Too many requests. Try again in a minute." });
  await field(page).fill("Keep me");
  await button(page, "Send").click();
  await expect(sendError).toBeVisible();

  await answer(page, { status: 409, error: "This turn has already ended." });
  await button(page, "Stop turn").click();
  const dialog = page.getByRole("dialog", { name: "Stop this turn?" });
  await dialog.getByRole("button", { name: "Stop turn" }).click();
  // Until then it is in front of the button.
  await expect(dialog).toHaveCount(0);
  await expect(status.getByText("This turn has already ended.")).toBeVisible();
  await expect(sendError).toBeVisible();
  await expect(field(page)).toHaveValue("Keep me");

  // The reason of a blocked button is told the same way.
  const reason = "Another program runs this session. Stop it there.";
  await setState(page, { ...FREE, held: true, interrupt: { deliveryId: null, reason } });
  await isBlocked(button(page, "Stop turn"));
  await button(page, "Stop turn").click({ force: true });
  await expect(status.getByText(reason)).toBeVisible();
  await expect(sendError).toBeVisible();
  await expect(status.getByText("This turn has already ended.")).toHaveCount(0);

  await field(page).fill("Something else");
  await expect(status.getByText(reason)).toHaveCount(0);
  await expect(sendError).toHaveCount(0);
});

test("a refused withdrawal is told next to the error of a message that was not sent", async ({
  page,
}) => {
  await start(page, { states: { [AGENT]: running("turn", delivery("one", "queued")) } });
  const status = panel(page).getByRole("status");
  const sendError = status.getByText("Too many requests. Try again in a minute.");
  await answer(page, { status: 429, error: "Too many requests. Try again in a minute." });
  await field(page).fill("Keep me");
  await button(page, "Send").click();
  await expect(sendError).toBeVisible();

  await answer(page, "lose");
  await button(page, "Withdraw").click();
  await expect(status.getByText("No answer from Kaiba.", { exact: true })).toBeVisible();
  await expect(sendError).toBeVisible();
  await expect(field(page)).toHaveValue("Keep me");
});

test("a control that the server takes away leaves the focus in the inspector", async ({ page }) => {
  const waiting: SessionState = { ...FREE, held: true, deliveries: [delivery("one", "queued")] };
  await start(page, { states: { [AGENT]: waiting } });
  const before = await resting(page);
  const withdraw = button(page, "Withdraw");
  const thread = panel(page).getByRole("link", { name: "Open thread" });
  for (const control of [withdraw, thread]) {
    await setState(page, waiting);
    await control.focus();
    await expect(control).toBeFocused();
    // The turn starts.
    await setState(page, running("one"));
    await expect(control).toHaveCount(0);
    await expect(inspector(page)).toBeFocused();
    await page.keyboard.type("jl");
    expect(await resting(page)).toBe(before);
  }

  // The user has left it before, so the focus stays where it is.
  await setState(page, waiting);
  await withdraw.focus();
  await withdraw.blur();
  await setState(page, running("one"));
  await expect(withdraw).toHaveCount(0);
  await expect(page.locator("body")).toBeFocused();
});

test("Escape leaves the dialog, the field and the inspector one by one", async ({ page }) => {
  await start(page, { states: { [AGENT]: running("turn") } });
  await button(page, "Stop turn").click();
  const dialog = page.getByRole("dialog", { name: "Stop this turn?" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button(page, "Stop turn")).toBeFocused();
  await expect(inspector(page)).toBeVisible();
  expect(await calls(page)).toEqual([]);

  await field(page).click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  await expect(card(page, "issue:43")).toBeFocused();
});

test("writing a message never moves the canvas", async ({ page }) => {
  await start(page);
  const before = await resting(page);
  await field(page).click();
  await page.keyboard.type("jlgf+0");
  await expect(field(page)).toHaveValue("jlgf+0");
  expect(await resting(page)).toBe(before);

  // A disabled button would give the focus to the page, where these letters are commands.
  await field(page).fill("");
  await isBlocked(button(page, "Send"));
  await button(page, "Send").click({ force: true });
  await page.keyboard.type("jlgf+0");
  expect(await resting(page)).toBe(before);
  await expect(inspector(page)).toContainText("issue:43");
  await page.getByTestId("stage").focus();
  await page.keyboard.press("l");
  await expect.poll(() => resting(page)).not.toBe(before);
});

test("an image of an agent is a link, and nothing asks for it", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("picture")) asked.push(request.url());
  });
  await start(page, {
    logs: {
      [AGENT]: [
        entry("remote", "![A chart](https://images.example/picture-1.png)"),
        entry("relative", "![](/picture-2.png)"),
        entry("nested", "![A [small] chart](https://images.example/picture-3.png)"),
        entry("double", "!![Twice](https://images.example/picture-4.png)"),
        entry("html", '<img src="/picture-5.png">'),
        entry("user", "![Mine](/picture-6.png)", { role: "user" }),
        entry("tool", "Read: ![Tool](/picture-7.png)", { role: "tool" }),
        entry("last", "That was all."),
      ],
    },
  });
  await expect(row(page, "last")).toBeVisible();
  await expect(row(page, "remote").getByRole("link", { name: "Image: A chart" })).toHaveAttribute(
    "href",
    "https://images.example/picture-1.png",
  );
  await expect(row(page, "html")).toContainText("<img");
  await page.waitForTimeout(300);
  await expect(log(page).locator("img")).toHaveCount(0);
  expect(asked).toEqual([]);
});

test("only the session in sight has a stream", async ({ page }) => {
  await start(page, { lists: { "issue:43": [session(AGENT), reviewer()] } });
  const expectOpen = (...ids: string[]) => expect.poll(() => openIds(page)).toEqual(ids);
  await expectOpen(AGENT);
  await pick(page, /Codex/);
  await expectOpen(REVIEWER);
  await tab(page, "Overview").click();
  await expectOpen();
  await tab(page, "Session").click();
  await expectOpen(REVIEWER);

  const show = (visibility: DocumentVisibilityState) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, visibility);
  await show("hidden");
  await expectOpen();
  await show("visible");
  await expectOpen(REVIEWER);

  await choose(page, "issue:44");
  await expectOpen(OTHER);
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  await expectOpen();
  await choose(page, "phase:charter");
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true");
  await expectOpen();
  await choose(page, "issue:43");
  await expectOpen(AGENT);
  expect(await page.evaluate(() => window.fake.peak)).toBe(1);
});

test("a session that left the list stays chosen", async ({ page }) => {
  await start(page);
  await field(page).fill("For the agent");
  // Kaiba has restarted: it no longer knows the session, and the node has another one by now.
  await page.evaluate(
    ({ id, other }) => {
      window.fake.lists["issue:43"] = [other];
      window.fake.silent = [id];
      window.fake.open[0]?.end();
    },
    { id: AGENT, other: reviewer({ held: true }) },
  );
  await expect(panel(page)).toContainText("Connection lost. Trying again.");
  await expect(panel(page)).toContainText("This session is no longer listed for this node.");
  await expect(page.getByLabel("Message to Claude Code")).toHaveValue("For the agent");
  await expect(row(page, "2")).toBeVisible();

  await expect(panel(page)).toContainText("Another session of this node is in use.");
  await button(page, "Show it").click();
  await expect(page.getByLabel("Message to Codex")).toHaveValue("");
  await expect.poll(() => openIds(page)).toEqual([REVIEWER]);
  await expect(panel(page)).not.toContainText("no longer listed");
  await expect(inspector(page)).toBeFocused();
});

test("a session that left the list while the list box was open can still be picked", async ({
  page,
}) => {
  const other = session(OTHER, { provider: "opencode", matchType: "worktree" });
  await start(page, {
    lists: { "issue:43": [session(AGENT), reviewer(), other] },
    logs: { [REVIEWER]: [entry("r", "The transaction covers both tables.")] },
  });
  await picker(page).click();
  await expect(page.getByRole("option")).toHaveCount(3);
  await reload(page, [session(AGENT), { ...other, held: true }]);
  // Only the new list says so.
  await expect(panel(page)).toContainText("Another session of this node is in use.");
  await page.getByRole("option", { name: /Codex/ }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);

  await expect(picker(page)).toContainText("Codex · Review");
  await expect(panel(page)).toContainText("This session is no longer listed for this node.");
  await expect(row(page, "r")).toBeVisible();
  await expect.poll(() => openIds(page)).toEqual([REVIEWER]);
  await page.getByLabel("Message to Codex").fill("For the reviewer");
  await button(page, "Send").click();
  await expect
    .poll(() => calls(page))
    .toEqual([{ path: `/api/sessions/${REVIEWER}/messages`, body: { text: "For the reviewer" } }]);
});

test("the list box stays open when only the chosen session is left", async ({ page }) => {
  await start(page, { lists: { "issue:43": [session(AGENT), reviewer()] } });
  await picker(page).click();
  await expect(page.getByRole("option")).toHaveCount(2);
  await reload(page, [session(AGENT, { matchType: "branch" })]);
  // Only the new list says so.
  await expect(panel(page)).toContainText("Same branch");
  await page.getByRole("option", { name: /Codex/ }).click();
  await expect(picker(page)).toContainText("Codex · Review");
  await expect(panel(page)).toContainText("This session is no longer listed for this node.");
  await expect(page.getByLabel("Message to Codex")).toBeVisible();
});

test("the log has room, and a thumb hits every button", async ({ page }, testInfo) => {
  const phone = isMobile(testInfo);
  await start(page, { logs: { [AGENT]: longTalk } });
  await expect(details(page)).toBeVisible({ visible: !phone });
  const names = ["Details", "Nudge", "Unblock", "Pivot", "Stop turn", "Send"];
  const parts = [field(page), ...names.map((name) => button(page, name))];
  for (const part of parts) await expect(part).toBeInViewport({ ratio: 1 });
  const heightOf = async (part: Locator) => (await part.boundingBox())?.height ?? 0;
  expect(await heightOf(log(page))).toBeGreaterThanOrEqual(phone ? 120 : 200);
  if (phone) {
    for (const part of parts) expect(await heightOf(part)).toBeGreaterThanOrEqual(44);
    return;
  }
  // The card gives way to the deliveries, and the log does not.
  await setState(page, running("turn", delivery("one", "queued"), delivery("two", "queued")));
  await expect(deliveries(page)).toHaveCount(3);
  await expect.poll(() => gapBelow(page)).toBeLessThanOrEqual(1);
  expect(await heightOf(log(page))).toBeGreaterThanOrEqual(200);
  for (const part of parts) await expect(part).toBeInViewport({ ratio: 1 });
});

test("during a replay the session still shows the present", async ({ page }) => {
  await start(page);
  const notice = panel(page).getByText("This is live. The canvas shows an earlier moment.");
  const chips = inspector(page).getByTestId("chips");
  await expect(chips).toContainText("Merged");
  await expect(notice).toHaveCount(0);

  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await page.getByLabel("Position in the history").fill("22");
  await settings.click();
  // A phone closed the inspector for the settings.
  await choose(page, "issue:43");
  await expect(chips).toContainText("Waiting");
  await expect(notice).toBeVisible();
  if (!(await details(page).isVisible())) await button(page, "Details").click();
  await expect(details(page)).toContainText("Merged");
  await expect(details(page)).not.toContainText("Waiting");
  // The panel that is closing has one, too.
  await page.getByTestId("replay-chip").getByRole("button", { name: "Jump to live" }).click();
  await expect(notice).toHaveCount(0);
  await expect(chips).toContainText("Merged");
});
