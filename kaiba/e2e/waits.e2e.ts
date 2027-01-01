import type { Locator, Page } from "@playwright/test";
import { messageText } from "../server/waits/message.ts";
import type { EpicEvent, EpicListItem, EpicListResponse, WorldSnapshot } from "../src/shared/contracts.ts";
import type { NodeWait, WaitMessage } from "../src/shared/waits.ts";
import { serveLive } from "./live.ts";
import { expectNoOverflow, healthOf, hideEpics, isMobile, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

test.beforeEach(({ page }) => hideEpics(page));

// The server derives the waits, so here every answer about them comes from the test.

const EPIC = "example-app-42";
const WAITING = "issue:45";
const LONG = "issue:46";
const STUCK = "issue:44";

/** The time of the server is some seconds later, so a busy machine has most of a minute. */
const NOW = Date.parse("2026-01-05T11:30:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const wait = (node: string, more: Partial<NodeWait>): NodeWait => ({
  id: `event:${node}`,
  node,
  since: ago(12),
  on: "ci",
  detail: null,
  target: null,
  last_activity_at: ago(1),
  level: "waiting",
  agents: 0,
  offer: null,
  ...more,
});
const waiting = wait(WAITING, { detail: "#52", agents: 2 });
const long = wait(LONG, {
  on: "child",
  target: STUCK,
  since: ago(45),
  last_activity_at: ago(25),
  level: "warning",
});
const lease = { on: "lease", detail: "emulators", since: ago(100) } as const;
const TEXT = messageText(EPIC, { node: STUCK, ...lease });
const [FIRST, SECOND] = ["44000000000000000000000000000001", "44000000000000000000000000000002"];
const stuck = wait(STUCK, {
  ...lease,
  last_activity_at: ago(75),
  level: "stuck",
  offer: {
    text: TEXT,
    targets: [
      { sessionId: FIRST, provider: "claudeAgent", title: "Queue edits while offline" },
      { sessionId: SECOND, provider: "antigravity", title: "Offline queue review" },
    ],
  },
});
const sentTo = (node: string, more: Partial<WaitMessage> = {}): WaitMessage => ({
  wait_id: `event:${node}`,
  node,
  session_id: SECOND,
  provider: "antigravity",
  text: TEXT,
  sent_at: ago(3),
  automatic: false,
  status: "queued",
  error: null,
  ...more,
});

const AUTOMATIC: Partial<WaitMessage> = {
  automatic: true,
  provider: "claudeAgent",
  status: "failed",
  error: "Kaiba restarted",
};

const card = (page: Page, id: string) => page.locator(`[data-node="${id}"]`);
const badge = (page: Page, id: string) => card(page, id).locator(".node-wait");
const side = (page: Page, name: string) => page.getByRole("complementary", { name });
const jobOf = (page: Page, id: string) => side(page, "Live jobs").locator(`[data-job="${id}"]`);
const alertOf = (page: Page, node: string) =>
  side(page, "Alerts").locator(`[data-alert="epic:${EPIC}:wait:${node}"]`);
/** All of it, but for what the browser rounds. */
const WHOLE = { ratio: 0.99 };
const inspector = (page: Page) => page.locator(".inspector[data-open]");
/** What happens at the node, in one sentence. */
const sentence = (page: Page) => inspector(page).getByTestId("node-now");
const message = (page: Page) => inspector(page).getByTestId("wait-message");
/** What the chat offers to send. */
const suggestion = (page: Page) => inspector(page).getByTestId("wait-suggestion");
const openChat = async (page: Page) => {
  await inspector(page).locator(".node-chat").click();
  await expect(inspector(page)).toHaveAttribute("data-view", "chat");
};

/** Opens the panel, which can be open already. */
async function openSide(page: Page, button: RegExp, name: string) {
  const opener = page.getByRole("button", { name: button });
  if ((await opener.getAttribute("aria-expanded")) === "false") await opener.click();
  await expect(side(page, name)).toBeVisible();
}
const openJobs = (page: Page) => openSide(page, /^Jobs/, "Live jobs");
const openAlerts = (page: Page) => openSide(page, /^(Alerts:|No alerts)/, "Alerts");
async function choose(page: Page, id: string) {
  await card(page, id).focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toHaveAttribute("data-about", id);
}

/** The canvas at a moment in which three issues are in work. */
async function start(page: Page, waits: NodeWait[], messages: WaitMessage[] = []) {
  const live = await serveLive(page, 36, ({ seq, patch }: EpicEvent) =>
    seq === 36 ? { patch: { ...patch, nodes: { ...Object(patch.nodes), [LONG]: { status: "waiting" } } } } : {},
  );
  live.setWaits(waits, messages);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({
    ...body,
    ts: new Date(NOW + 10_000).toISOString(),
    quota: [],
    waits: [],
  }));
  await page.goto(`/epics/${EPIC}/canvas`);
  await expect(card(page, "phase:charter")).toBeVisible({ timeout: 15_000 });
  return live;
}

/** Nothing of it is beyond the sides of the region, which ends up on the screen after it has slid in. */
async function expectUncut(region: Locator) {
  const cut = () => region.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    const parts = [...element.querySelectorAll("p, span, button, time, textarea")].filter((part) => {
      const at = part.getBoundingClientRect();
      // Words for a screen reader only are one pixel wide.
      return at.width > 1 && (at.left < left - 1 || at.right > right + 1);
    });
    const isOutside = left < 0 || right > innerWidth;
    return [...(isOutside ? ["the region"] : []), ...parts.map(({ outerHTML }) => outerHTML.slice(0, 200))];
  });
  await expect.poll(cut).toEqual([]);
}

test("a wait shows on its card, in the jobs and as an alert, and returns when it gets worse", async ({
  page,
}, testInfo) => {
  const live = await start(page, [stuck, waiting, long]);
  let loads = 0;
  page.on("domcontentloaded", () => {
    loads += 1;
  });

  await test.step("the cards", async () => {
    for (const [id, level, time, words] of [
      [WAITING, "waiting", "12m", "Waiting, waits for CI: #52 for 12m, 2 agents working"],
      [LONG, "warning", "45m", "Waiting, waits for #44 for 45m, long wait"],
      [STUCK, "stuck", "1h 40m", "Running, waits for a lease: Android emulators for 1h 40m, stuck"],
    ] as const) {
      await expect(card(page, id)).toHaveAttribute("data-wait", level);
      await expect(badge(page, id)).toHaveAttribute("data-level", level);
      await expect(badge(page, id)).toContainText(time);
      await expect(card(page, id)).toHaveAccessibleName(new RegExp(`, Issue, ${words}$`));
    }
    await expect(page.locator("[data-wait]:is([data-node])")).toHaveCount(3);
    // Somebody works for the first one, so it breathes like a card that runs. The other one is idle.
    const breath = (id: string) =>
      card(page, id)
        .locator(".node-face")
        .evaluate((face) => getComputedStyle(face, "::after").animationName);
    await expect(card(page, WAITING)).toHaveAttribute("data-working", "");
    await expect(badge(page, WAITING).locator(".node-agents")).toHaveText("2");
    expect(await breath(WAITING)).toBe("canvas-breathe");
    await expect(card(page, LONG)).not.toHaveAttribute("data-working");
    await expect(badge(page, LONG).locator(".node-agents")).toHaveCount(0);
    expect(await breath(LONG)).toBe("none");
  });

  await test.step("the jobs", async () => {
    await openJobs(page);
    for (const [id, level, time, words] of [
      [WAITING, "waiting", "12m", "Waits for CI: #52, 2 agents working"],
      [LONG, "warning", "45m", "Long wait: waits for #44, quiet for 25m"],
      [STUCK, "stuck", "1h 40m", "Stuck: waits for a lease: Android emulators, quiet for 1h 15m"],
    ] as const) {
      await expect(jobOf(page, id).locator("[data-level]")).toHaveAttribute("data-level", level);
      await expect(jobOf(page, id).locator("[data-level]")).toHaveText(words);
      await expect(jobOf(page, id)).toContainText(`Waiting for ${time}`);
    }
    await expectUncut(side(page, "Live jobs"));
    await shot(page, testInfo, "waits-jobs");
  });

  await test.step("the alerts", async () => {
    await openAlerts(page);
    const ids = await side(page, "Alerts")
      .locator("[data-alert]")
      .evaluateAll((all) => all.map((row) => row.getAttribute("data-alert")));
    expect(ids).toEqual([STUCK, LONG].map((node) => `epic:${EPIC}:wait:${node}`));
    await expect(alertOf(page, STUCK)).toContainText("#44 is stuck");
    await expect(alertOf(page, STUCK)).toContainText("Waits for a lease: Android emulators, quiet for 1h 15m");
    await expect(alertOf(page, STUCK)).toContainText("Error · Epic");
    await expect(alertOf(page, LONG)).toContainText("#46 has been waiting a while");
    await expect(alertOf(page, LONG)).toContainText("Warning · Epic");
    await expectUncut(side(page, "Alerts"));
    await expectNoOverflow(page);
    await shot(page, testInfo, "waits-alerts");
  });

  await test.step("a dismissed one stays away until the node is stuck", async () => {
    await alertOf(page, LONG).getByRole("button", { name: /^Dismiss/ }).click();
    await expect(alertOf(page, LONG)).toHaveCount(0);
    // The wait goes on, which the card says, and that is no reason to return.
    live.setWaits([stuck, waiting, { ...long, agents: 1 }]);
    await live.waitsChanged();
    await expect(badge(page, LONG).locator(".node-agents")).toHaveText("1");
    await expect(alertOf(page, LONG)).toHaveCount(0);
    live.setWaits([stuck, waiting, { ...long, last_activity_at: ago(61), level: "stuck" }]);
    await live.waitsChanged();
    await expect(alertOf(page, LONG)).toContainText("#46 is stuck");
    await expect(alertOf(page, LONG)).toContainText("Error · Epic");
    await expect(page.getByTestId("alert-news")).toHaveText("New alert: #46 is stuck");
    await expect(badge(page, LONG)).toHaveAttribute("data-level", "stuck");
    expect(loads).toBe(0);
  });
});

test("a restart of the server brings back no dismissed alert, and says none again", async ({ page }) => {
  const live = await start(page, [stuck, long]);
  await openAlerts(page);
  await alertOf(page, LONG).getByRole("button", { name: /^Dismiss/ }).click();
  await expect(alertOf(page, LONG)).toHaveCount(0);

  // The server has not read the sessions yet, so for now nobody looks stuck.
  const calm = [stuck, long].map((each): NodeWait => ({ ...each, level: "waiting", offer: null }));
  live.setWaits(calm, [], false);
  await live.waitsChanged();
  await expect(badge(page, STUCK)).toHaveAttribute("data-level", "waiting");
  await expect(alertOf(page, STUCK)).toHaveCount(0);

  live.setWaits([stuck, long]);
  await live.waitsChanged();
  await expect(alertOf(page, STUCK)).toBeVisible();
  await expect(badge(page, LONG)).toHaveAttribute("data-level", "warning");
  await expect(alertOf(page, LONG)).toHaveCount(0);
  await expect(page.getByTestId("alert-news")).toHaveText("");
});

test.describe("the message to a stuck agent", () => {
  // The browser logs the refusal that the test asks for.
  test.use({ allowedProblems: [/status of 409/] });

  test("goes out once, and what became of it stays visible", async ({ page }, testInfo) => {
    const live = await start(page, [stuck, waiting, long]);
    const posts: { path: string; body: unknown }[] = [];
    let finish = () => {};
    const answer = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await page.route("**/nudge", async (route) => {
      const request = route.request();
      posts.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
      if (posts.length === 1) {
        return route.fulfill({ status: 409, json: { error: "This session cannot take the message" } });
      }
      await answer;
      return route.fulfill({ status: 202, json: { message: sentTo(STUCK) } });
    });
    const send = suggestion(page).getByRole("button", { name: "Send message" });

    await test.step("the offer", async () => {
      await choose(page, STUCK);
      await expect(sentence(page)).toHaveAttribute("data-level", "stuck");
      await expect(sentence(page)).toHaveText("Stuck: waits for a lease: Android emulators, quiet for 1h 15m");
      await expect(inspector(page).locator(".node-chat")).toContainText("A message is ready");
      await openChat(page);
      // To the letter, as the agent gets exactly this.
      expect(await suggestion(page).getByTestId("wait-text").textContent()).toBe(TEXT);
      await inspector(page).getByRole("button", { name: "More about this chat" }).click();
      await page.getByRole("menuitemradio", { name: /Offline queue review/ }).click();
      await expect(inspector(page).getByRole("heading", { level: 3 })).toHaveText("Antigravity · Offline queue review");
    });

    await test.step("a refusal in words, and another try", async () => {
      await send.click();
      await expect(inspector(page).getByTestId("wait-refusal")).toHaveText("This session cannot take the message");
      await expect(send).toBeFocused();
      await expectUncut(suggestion(page));
      await send.dblclick();
      await page.keyboard.press("Enter");
      await expect(suggestion(page).getByRole("button", { name: "Sending" })).toHaveAttribute("aria-busy", "true");
      await expect(inspector(page).getByTestId("wait-refusal")).toHaveText("");
      live.setWaits([{ ...stuck, offer: null }, waiting, long], [sentTo(STUCK)]);
      finish();
    });

    await test.step("the message", async () => {
      await expect(suggestion(page)).toHaveCount(0);
      // The button with the focus is gone.
      await expect(inspector(page)).toBeFocused();
      const body = { waitId: stuck.id, sessionId: SECOND };
      const path = `/api/epics/${EPIC}/nodes/issue%3A44/nudge`;
      expect(posts).toEqual([{ path, body }, { path, body }]);
      await inspector(page).getByRole("button", { name: "Back to #44" }).click();
      await expect(message(page)).toHaveAttribute("data-status", "queued");
      await expect(message(page)).toContainText("Waiting · sent by you to Antigravity 3 minutes ago");
      await expect(message(page).locator("time")).toHaveAttribute("datetime", sentTo(STUCK).sent_at);
      await expect(message(page)).toHaveAttribute("title", TEXT);
      await expectUncut(inspector(page).locator('[data-panel="overview"]'));
      await shot(page, testInfo, "waits-message");

      // The wait is over, and the message says what became of it.
      live.setWaits([waiting, long], [sentTo(STUCK, { status: "delivered" }), sentTo(LONG, AUTOMATIC)]);
      await live.waitsChanged();
      await expect(message(page)).toHaveAttribute("data-status", "delivered");
      await expect(message(page)).toContainText("Delivered · sent by you");
      await expect(sentence(page)).not.toContainText("waits for");
      await expect(badge(page, STUCK)).toHaveCount(0);
      await choose(page, LONG);
      await expect(sentence(page)).toContainText("waits for #44");
      await expect(message(page)).toContainText("Failed: Kaiba restarted · sent automatically to Claude Code");
    });
  });
});

test("the suggestion leaves room for the chat, and can be edited first", async ({ page }, testInfo) => {
  await start(page, [stuck]);
  await choose(page, STUCK);
  await openChat(page);
  await expectNoOverflow(page);
  await expectUncut(suggestion(page));
  await expect(suggestion(page).getByRole("button", { name: "Send message" })).toBeInViewport(WHOLE);
  await expect(inspector(page).getByRole("region", { name: "Session log" })).toBeInViewport();
  await shot(page, testInfo, "waits-offer");

  const composer = inspector(page).getByRole("textbox", { name: /^Message to/ });
  /** As when the user comes back from another tab: the sessions are read again. */
  const reload = async () => {
    const answer = page.waitForResponse((response) => response.url().endsWith("/sessions"));
    await page.evaluate(() => {
      for (const value of ["hidden", "visible"]) {
        Object.defineProperty(document, "visibilityState", { value, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }
    });
    await (await answer).finished();
    await page.waitForTimeout(200);
  };
  const text = suggestion(page).getByTestId("wait-text");
  await text.click();
  const element = await text.elementHandle();
  await reload();
  await expect(text).toHaveAttribute("aria-expanded", "true");
  await expect(text).toBeFocused();
  expect(await element?.evaluate((node) => node.isConnected)).toBe(true);

  await suggestion(page).getByRole("button", { name: "Edit first" }).click();
  await expect(suggestion(page)).toHaveCount(0);
  await reload();
  // It is in the field now, so it must not be offered a second time.
  await expect(suggestion(page)).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(TEXT);
  await page.keyboard.type(" Go on");
  await expect(composer).toHaveValue(`${TEXT} Go on`);
  await expect(composer).toBeInViewport(WHOLE);
  const post = inspector(page).getByRole("button", { name: "Send", exact: true });
  await post.scrollIntoViewIfNeeded();
  await expect(post).toBeInViewport(WHOLE);
  await expectNoOverflow(page);
  if (!isMobile(testInfo)) return;
  // A card in sight above the sheet keeps its badge.
  await expect(badge(page, STUCK)).toBeInViewport(WHOLE);
});

test("the past shows no waits", async ({ page }) => {
  await start(page, [stuck, waiting, long], [sentTo(STUCK)]);
  await expect(badge(page, STUCK)).toBeVisible();
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await page.getByLabel("Position in the history").fill("35");
  await settings.click();
  await expect(page.locator(".node-wait")).toHaveCount(0);
  await expect(page.locator("[data-node][data-wait]")).toHaveCount(0);
  await openJobs(page);
  await expect(jobOf(page, STUCK)).toBeVisible();
  await expect(side(page, "Live jobs").locator("[data-level]")).toHaveCount(0);
  await openAlerts(page);
  await expect(alertOf(page, STUCK)).toHaveCount(0);
  await choose(page, STUCK);
  await expect(sentence(page)).not.toHaveAttribute("data-level");
  await page.getByRole("button", { name: "Jump to live" }).first().click();
  await expect(sentence(page)).toHaveAttribute("data-level", "stuck");
  await expect(badge(page, STUCK)).toBeVisible();
});

test("on the dashboard stuck agents come first, then long waits", async ({ page }, testInfo) => {
  const quiet = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => ({
    epics: [
      { epic_id: "example-app-90", waits: { warning: 0, stuck: 0, quiet_since: null } },
      { epic_id: "example-app-91", waits: { warning: 2, stuck: 0, quiet_since: quiet(25) } },
      { epic_id: "example-app-92", waits: { warning: 0, stuck: 1, quiet_since: quiet(75) } },
      { epic_id: "example-app-93", waits: { warning: 1, stuck: 1, quiet_since: quiet(90) } },
    ].map((epic) => ({ ...(golden as EpicListItem), status: "active", health: healthOf("running"), closed_at: null, ...epic })),
  }));
  await page.goto("/epics");
  const epics = page.locator("[data-epic]");
  await expect(epics).toHaveCount(4);
  const order = await epics.evaluateAll((all) => all.map((each) => each.getAttribute("data-epic")));
  expect(order).toEqual([92, 93, 91, 90].map((id) => `example-app-${id}`));
  const reason = (id: number) => page.locator(`[data-epic="example-app-${id}"] [data-attention]`);
  await expect(reason(92)).toHaveAttribute("data-attention", "error");
  await expect(reason(92)).toHaveText(/^Needs attention.*1 node stuck, quiet for 1h 1[56]m$/);
  await expect(reason(93)).toHaveText(/1 node stuck.*1 long wait, quiet for up to 1h 3[01]m$/);
  await expect(reason(91)).toHaveAttribute("data-attention", "warning");
  await expect(reason(91)).toHaveText(/^Warning.*2 long waits, quiet for up to 2[56]m$/);
  await expect(reason(90)).toHaveCount(0);
  await expectNoOverflow(page);
  await shot(page, testInfo, "waits-dashboard");
});
