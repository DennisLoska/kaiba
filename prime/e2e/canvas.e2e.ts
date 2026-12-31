import type { Locator, Page, TestInfo } from "@playwright/test";
import type { EpicEvent, EpicState } from "../src/shared/contracts.ts";
import { fold } from "../src/shared/fold.ts";
import { syntheticEpic } from "../tests/client/replay/synthetic.ts";
import { expect, test } from "./problems.ts";

const CANVAS = "/epics/example-app-42/canvas";
const isMobile = (testInfo: TestInfo) => testInfo.project.name.startsWith("mobile");
const card = (page: Page, id: string) => page.locator(`[data-node="${id}"]`);
const world = (page: Page) => page.getByTestId("world");
const inspector = (page: Page) => page.locator(".inspector[data-open]");
const dock = (page: Page) => page.getByRole("region", { name: "Replay" });
const scrubber = (page: Page) => page.getByLabel("Position in the history");
const shot = (page: Page, testInfo: TestInfo, name: string) =>
  page.screenshot({ path: `.verify/screenshots/${name}-${testInfo.project.name}.png` });

interface View {
  x: number;
  y: number;
  zoom: number;
}
const readView = (page: Page): Promise<View> =>
  world(page).evaluate((element) => {
    const { a, e, f } = new DOMMatrix(getComputedStyle(element).transform);
    return { x: e, y: f, zoom: a };
  });
const isResting = async (page: Page) => (await world(page).getAttribute("data-moving")) === null;

/** Waits until neither the camera nor a card moves, and returns the view. */
async function settled(page: Page): Promise<View> {
  await expect.poll(() => isResting(page)).toBe(true);
  return readView(page);
}
async function open(page: Page): Promise<View> {
  await page.goto(CANVAS);
  await expect(card(page, "phase:charter")).toBeVisible();
  return settled(page);
}
async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (!result) throw new Error("The element is not visible");
  return result;
}
/** A free spot of the canvas, near its left edge. */
async function ground(page: Page) {
  const stage = await box(page.getByTestId("stage"));
  return { x: stage.x + 6, y: stage.y + stage.height * 0.55 };
}

test("shows every node with its status as a word, without overlap", async ({ page }, testInfo) => {
  await open(page);
  await expect(page.locator("[data-node]")).toHaveCount(14);
  await expect(card(page, "issue:43")).toContainText("Merged");
  await expect(card(page, "issue:46")).toContainText("Skipped");
  await expect(card(page, "scout:sync")).toHaveAccessibleName(
    "Scout: sync protocol, Scout, Passed",
  );
  await expect(page.locator("[data-edge]")).toHaveCount(14);
  await expect(page.getByText("Reconstructed from GitHub")).toHaveCount(0);
  const cards = await page.locator("[data-node]").evaluateAll((all) =>
    all.map((element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    }),
  );
  for (const [index, a] of cards.entries()) {
    for (const b of cards.slice(index + 1)) {
      const apart =
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
      expect(apart).toBe(true);
    }
  }
  await shot(page, testInfo, "canvas-live");
});

test("a wheel zooms around the cursor, and the buttons zoom and fit", async ({
  page,
}, testInfo) => {
  const before = await open(page);
  const stage = await box(page.getByTestId("stage"));
  const cursor = { x: stage.width * 0.4, y: stage.height * 0.4 };
  const under = (view: View) => ({
    x: (cursor.x - view.x) / view.zoom,
    y: (cursor.y - view.y) / view.zoom,
  });
  await page.mouse.move(stage.x + cursor.x, stage.y + cursor.y);
  await page.mouse.wheel(0, -240);
  await expect.poll(async () => (await readView(page)).zoom).toBeGreaterThan(before.zoom * 1.15);
  const zoomed = await settled(page);
  expect(under(zoomed).x).toBeCloseTo(under(before).x, 0);
  expect(under(zoomed).y).toBeCloseTo(under(before).y, 0);

  await page.getByRole("button", { name: "Fit to screen" }).click();
  await expect.poll(async () => (await readView(page)).zoom).toBeLessThan(zoomed.zoom);
  await settled(page);
  const free = await box(page.getByTestId("stage"));
  for (const id of ["phase:charter", "acceptance:app"]) {
    const at = await box(card(page, id));
    expect(at.x).toBeGreaterThanOrEqual(free.x);
    expect(at.x + at.width).toBeLessThanOrEqual(free.x + free.width);
    expect(at.y + at.height).toBeLessThanOrEqual((await box(dock(page))).y);
  }
  if (isMobile(testInfo)) return;
  const fitted = await readView(page);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(async () => (await readView(page)).zoom).toBeGreaterThan(fitted.zoom * 1.2);
});

test("a pan beyond the end gives way and swings back", async ({ page }) => {
  await open(page);
  const start = await ground(page);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("no viewport");
  const readLeft = async () => (await readView(page)).x;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // Several pulls to the right, as far as the window allows.
  for (let pull = 0; pull < 3; pull += 1) {
    await page.mouse.move(viewport.width - 4, start.y, { steps: 6 });
    await page.mouse.up();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
  }
  await page.mouse.move(viewport.width - 4, start.y, { steps: 6 });
  const pulled = await readLeft();
  // The left edge of the content may rest in the middle of the canvas, and not further right.
  expect(pulled).toBeGreaterThan(viewport.width / 2 + 5);
  await page.waitForTimeout(100);
  await page.mouse.up();
  await settled(page);
  expect(await readLeft()).toBeCloseTo(viewport.width / 2, 0);
});

test("a dragged card stays where it was put, until a reset", async ({ page }, testInfo) => {
  await open(page);
  const node = card(page, "phase:charter");
  const readPlace = () => node.evaluate((element) => element.style.transform);
  const home = await readPlace();
  const at = await box(node);
  const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 70, { steps: 8 });
  await expect(node).toHaveAttribute("data-held", "");
  await page.mouse.up();
  await expect(node).not.toHaveAttribute("data-held");
  const moved = await box(node);
  expect(moved.x + moved.width / 2 - from.x).toBeCloseTo(40, 0);
  expect(moved.y + moved.height / 2 - from.y).toBeCloseTo(70, 0);
  // A drag is not a click.
  await expect(inspector(page)).toHaveCount(0);
  const place = await readPlace();
  expect(place).not.toBe(home);
  await shot(page, testInfo, "canvas-dragged");

  await page.reload();
  await expect(node).toBeVisible();
  await expect.poll(readPlace).toBe(place);
  await page.getByRole("button", { name: "Settings" }).click();
  const reset = page.getByRole("button", { name: "Reset positions" });
  await reset.click();
  await expect.poll(readPlace).toBe(home);
  await expect(reset).toBeDisabled();
  await page.reload();
  await expect.poll(readPlace).toBe(home);
});

test("the settings filter, change the layout and close again", async ({ page }, testInfo) => {
  await open(page);
  const toggle = page.getByRole("button", { name: "Settings" });
  const panel = page.getByRole("complementary", { name: "Canvas settings" });
  await expect(panel).toBeHidden();
  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await shot(page, testInfo, "canvas-settings");

  await panel.getByRole("button", { name: /^Merged/ }).click();
  await expect(card(page, "issue:43")).toHaveClass(/is-faded/);
  await expect(card(page, "issue:46")).not.toHaveClass(/is-faded/);
  await panel.getByRole("button", { name: "Wave 3" }).click();
  await expect(card(page, "issue:46")).toHaveClass(/is-faded/);
  await panel.getByRole("button", { name: "Show all" }).click();
  await expect(page.locator(".is-faded")).toHaveCount(0);

  await expect(page.locator("[data-lane]")).toHaveCount(9);
  await panel.getByRole("switch", { name: "Lanes for phases and waves" }).click();
  await expect(page.locator("[data-lane]")).toHaveCount(0);
  await panel.getByRole("button", { name: "Compact" }).click();
  await expect(card(page, "issue:43")).toHaveCSS("height", "76px");
  await page.reload();
  await expect(card(page, "issue:43")).toHaveCSS("height", "76px");
  await shot(page, testInfo, "canvas-compact");
});

test("a click on a card opens everything about it", async ({ page }, testInfo) => {
  await open(page);
  await card(page, "issue:43").focus();
  await settled(page);
  await card(page, "issue:43").click();
  const drawer = inspector(page);
  await expect(drawer.getByRole("heading", { level: 2 })).toHaveText(
    "Add a transactional note store",
  );
  await expect(drawer).toContainText("implementer");
  await expect(drawer).toContainText("example/builder-1");
  await expect(drawer).toContainText("src/store/**");
  await expect(drawer).toContainText("7726b0e");
  await expect(drawer).toContainText("79f16e2");
  await expect(drawer).toContainText("1 of 3");
  await expect(drawer).toContainText("reviewer-a");
  await expect(drawer).toContainText("Temp disk is 91% full");
  await expect(drawer).toContainText("Resolved");
  await expect(drawer.getByRole("link", { name: "PR #51" })).toHaveAttribute(
    "href",
    "https://github.com/example/app/pull/51",
  );
  await expect(drawer.getByRole("link", { name: "Open thread" })).toHaveAttribute(
    "href",
    "t3-thread://v2/example/43",
  );
  await expect(drawer.getByRole("link", { name: "Open the run" })).toHaveAttribute(
    "href",
    /^https:/,
  );
  await settled(page);
  // The card is not below the drawer.
  const [node, side] = [await box(card(page, "issue:43")), await box(drawer)];
  if (isMobile(testInfo)) expect(node.y + node.height).toBeLessThanOrEqual(side.y);
  else expect(node.x + node.width).toBeLessThanOrEqual(side.x);
  await shot(page, testInfo, "canvas-inspector");

  // An event of the node leads to its moment, for the canvas and the drawer.
  await drawer.getByRole("button", { name: /No progress for 10 minutes/ }).click();
  await expect(drawer).toContainText("Blocked");
  await expect(card(page, "issue:43")).toHaveAttribute("data-status", "blocked");
  // The hazard was opened one event later.
  await expect(drawer.getByRole("heading", { name: "Hazards" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
});

test("scrubbing shows the statuses of that moment", async ({ page }, testInfo) => {
  await open(page);
  await expect(dock(page)).toContainText("LIVE");
  await scrubber(page).fill("36");
  await expect(dock(page)).toContainText("REPLAY");
  await expect(dock(page)).toContainText("36/80");
  await expect(page.getByTestId("caption")).toHaveText("PR #52 opened");
  await expect(card(page, "issue:44")).toHaveAttribute("data-status", "running");
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "waiting");
  await expect(card(page, "release:app")).toHaveCount(0);
  await expect(page.locator('[data-edge="issue:43->issue:44"]')).toHaveAttribute(
    "data-tone",
    "active",
  );
  await shot(page, testInfo, "canvas-replay");

  await page.getByRole("button", { name: "Step back" }).click();
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "running");
  await page.getByRole("button", { name: "Step forward" }).click();
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "waiting");

  await scrubber(page).fill("0");
  await expect(page.locator("[data-node]")).toHaveCount(0);
  await expect(page.getByTestId("caption")).toHaveText("Before the first event");

  await page.getByRole("button", { name: "Jump to live" }).click();
  await expect(dock(page)).toContainText("LIVE");
  await expect(dock(page)).toContainText("80/80");
  await expect(page.locator("[data-node]")).toHaveCount(14);
});

test("playing runs through the events to the present", async ({ page }) => {
  await open(page);
  await scrubber(page).fill("76");
  await page.getByRole("button", { name: "4x" }).click();
  await expect(page.getByRole("button", { name: "4x" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(card(page, "acceptance:app")).toHaveAttribute("data-status", "running");
  await expect(dock(page)).toContainText("LIVE");
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();

  // From the present it starts at the beginning.
  await page.getByRole("button", { name: "Play" }).click();
  await expect(dock(page)).toContainText("REPLAY");
  await page.getByRole("button", { name: "Pause" }).click();
  const position = await scrubber(page).inputValue();
  expect(Number(position)).toBeLessThan(40);
  await page.waitForTimeout(400);
  expect(await scrubber(page).inputValue()).toBe(position);
});

test("the keyboard pans, zooms, selects and closes", async ({ page }) => {
  const before = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await settled(page)).x).toBeCloseTo(before.x - 80, 0);
  await page.keyboard.press("+");
  await expect.poll(async () => (await settled(page)).zoom).toBeGreaterThan(before.zoom * 1.2);
  await page.keyboard.press("0");
  await expect.poll(async () => (await settled(page)).zoom).toBeCloseTo(1, 3);

  const stage = page.getByTestId("stage");
  await stage.focus();
  await page.keyboard.press("Tab");
  await expect(card(page, "phase:charter")).toBeFocused();
  // The browser must not scroll the stage to show the card. The camera does that.
  expect(await stage.evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual([
    0, 0,
  ]);
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toContainText("phase:charter");
  await expect(inspector(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  await expect(card(page, "phase:charter")).toBeFocused();

  const readPlace = () =>
    card(page, "phase:charter").evaluate((element) => element.style.transform);
  const home = await readPlace();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(readPlace).not.toBe(home);
});

test.describe("on a touch screen", () => {
  test.skip(({ hasTouch }) => !hasTouch, "needs a touch screen");

  test("two fingers zoom", async ({ page }) => {
    const before = await open(page);
    const client = await page.context().newCDPSession(page);
    const fingers = (spread: number) => [
      { x: 195 - spread, y: 420, id: 1 },
      { x: 195 + spread, y: 420, id: 2 },
    ];
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(40) });
    for (const spread of [50, 60, 70, 80]) {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: fingers(spread),
      });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect((await settled(page)).zoom).toBeCloseTo(before.zoom * 2, 1);
    await expect(inspector(page)).toHaveCount(0);
  });

  test("a tap opens a card", async ({ page }) => {
    await open(page);
    await card(page, "phase:charter").tap();
    await expect(inspector(page)).toContainText("phase:charter");
  });

  test("a card revealed above the sheet stays there when it is tapped again", async ({ page }) => {
    await open(page);
    const last = card(page, "acceptance:app");
    await last.focus();
    await settled(page);
    await last.tap();
    await expect(inspector(page)).toContainText("acceptance:app");
    await settled(page);
    const before = await box(last);
    await last.tap();
    await settled(page);
    const after = await box(last);
    expect(after.y).toBeCloseTo(before.y, 0);
    await page.waitForTimeout(500);
    expect(after.y + after.height).toBeLessThanOrEqual((await box(inspector(page))).y);
  });

  test("a long press picks a card up, and only a move saves its place", async ({ page }) => {
    await open(page);
    const node = card(page, "phase:charter");
    const at = await box(node);
    const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    const client = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][]) =>
      client.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    const saved = () =>
      page.evaluate(() => localStorage.getItem("prime:canvas:positions:example-app-42"));

    await touch("touchStart", [[from.x, from.y]]);
    await expect(node).toHaveAttribute("data-held", "");
    await touch("touchEnd", []);
    await expect(node).not.toHaveAttribute("data-held");
    expect(await saved()).toBeNull();
    await expect(inspector(page)).toHaveCount(0);

    await touch("touchStart", [[from.x, from.y]]);
    await expect(node).toHaveAttribute("data-held", "");
    await touch("touchMove", [[from.x + 20, from.y + 30]]);
    await touch("touchMove", [[from.x + 30, from.y + 60]]);
    await touch("touchEnd", []);
    await expect(node).not.toHaveAttribute("data-held");
    const moved = await box(node);
    expect(moved.x - at.x).toBeCloseTo(30, 0);
    expect(moved.y - at.y).toBeCloseTo(60, 0);
    expect(await saved()).toContain("phase:charter");
  });

  test("a third finger does not disturb the other two", async ({ page }) => {
    await open(page);
    const client = await page.context().newCDPSession(page);
    const points = [
      { x: 120, y: 420, id: 1 },
      { x: 270, y: 420, id: 2 },
    ];
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points });
    const before = await readView(page);
    for (const y of [300, 340, 380]) {
      const touchPoints = [...points, { x: 200, y, id: 3 }];
      const type = y === 300 ? "touchStart" : "touchMove";
      await client.send("Input.dispatchTouchEvent", { type, touchPoints });
    }
    await page.waitForTimeout(100);
    expect(await readView(page)).toEqual(before);
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  });
});

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("nothing moves on its own", async ({ page }) => {
    await open(page);
    await scrubber(page).fill("36");
    await expect(page.locator('[data-tone="active"] .edge-pulse').first()).toBeHidden();
    const animations = await page.evaluate(
      () =>
        document.getAnimations().filter(({ effect }) => {
          const timing = effect?.getComputedTiming();
          return timing?.iterations === Number.POSITIVE_INFINITY;
        }).length,
    );
    expect(animations).toBe(0);
    // Every view on the way is recorded: one jump, and nothing in between.
    await page.getByRole("button", { name: "Settings" }).click();
    await world(page).evaluate((element) => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      new MutationObserver(() => {
        if (seen.at(-1) !== element.style.transform) seen.push(element.style.transform);
      }).observe(element, { attributes: true, attributeFilter: ["style"] });
    });
    await page.getByRole("button", { name: "Zoom in", exact: true }).first().click();
    const seen = () => page.evaluate(() => Reflect.get(window, "seen") as string[]);
    await expect.poll(seen).toHaveLength(1);
    await page.waitForTimeout(200);
    expect(await seen()).toHaveLength(1);
  });
});

test("the animation switch stops the flow", async ({ page }) => {
  await open(page);
  await scrubber(page).fill("36");
  const pulse = page.locator('[data-tone="active"] .edge-pulse').first();
  await expect(pulse).toHaveCSS("animation-name", "canvas-flow");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Animations" }).click();
  await expect(pulse).toHaveCSS("display", "none");
});

test("an imported epic says so, and an unsafe address is no link", async ({ page }, testInfo) => {
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const response = await route.fetch();
    const text = (await response.text())
      .replaceAll('"provenance":"live"', '"provenance":"imported-github"')
      .replaceAll("https://github.com/example/app/pull/51", "javascript:alert(1)")
      .replaceAll("t3-thread://v2/example/43", "file:///etc/hostname");
    await route.fulfill({ response, body: text });
  });
  await open(page);
  await expect(page.getByText("Reconstructed from GitHub")).toBeVisible();
  await shot(page, testInfo, "canvas-imported");
  await card(page, "issue:43").focus();
  await settled(page);
  await card(page, "issue:43").click();
  await expect(inspector(page)).toContainText("PR #51");
  await expect(inspector(page).getByRole("link", { name: "PR #51" })).toHaveCount(0);
  await expect(inspector(page).getByRole("link", { name: "Open thread" })).toHaveCount(0);
  await expect(inspector(page).getByRole("link", { name: "Open the run" })).toHaveCount(1);
});

test("200 nodes and 2,000 events stay usable", async ({ page }, testInfo) => {
  const events: EpicEvent[] = syntheticEpic(200, 2_000);
  const state = fold(events) as EpicState;
  await page.route("**/api/epics/example-large-1**", (route) =>
    route.fulfill({ json: { state, hazards: [], handoffs: [], has_summary: false } }),
  );
  await page.route("**/api/epics/example-large-1/events?**", (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    const page = events.slice(after, after + 1_000);
    const has_more = after + 1_000 < events.length;
    return route.fulfill({ json: { events: page, last_seq: events.length, has_more } });
  });
  await page.goto("/epics/example-large-1/canvas");
  await expect(page.locator("[data-node]")).toHaveCount(200);
  await settled(page);
  await shot(page, testInfo, "canvas-large");

  // The history moves and the canvas zooms, one step per frame. The limit is on the time that the
  // page itself works: the wall clock also counts the turns that other processes get.
  const TURNS = 40;
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable", { timeDomain: "threadTicks" });
  const worked = async () => {
    const { metrics } = await session.send("Performance.getMetrics");
    const task = metrics.find(({ name }) => name === "TaskDuration");
    if (!task) throw new Error("no TaskDuration");
    return task.value * 1_000;
  };
  const before = await worked();
  const longest = await page.evaluate(async (turns) => {
    const input = document.querySelector<HTMLInputElement>(".replay-range");
    const stage = document.querySelector<HTMLElement>(".canvas-stage");
    if (!input || !stage) throw new Error("not ready");
    const frame = () => new Promise<number>(requestAnimationFrame);
    const times: number[] = [];
    let last = await frame();
    for (let turn = 0; turn < turns; turn += 1) {
      input.value = String(300 + ((turn * 389) % 1_600));
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      stage.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: turn % 8 < 4 ? -120 : 120,
          clientX: 200,
          clientY: 300,
          cancelable: true,
        }),
      );
      const now = await frame();
      times.push(now - last);
      last = now;
    }
    return times.sort((a, b) => a - b)[Math.floor(times.length * 0.9)] ?? 0;
  }, TURNS);
  const perTurn = ((await worked()) - before) / TURNS;
  console.log(
    `${testInfo.project.name}: ${perTurn.toFixed(0)} ms of work per step, ` +
      `90 % of the frames took at most ${longest.toFixed(0)} ms`,
  );
  // More than nothing, so a metric that stops counting does not pass.
  expect(perTurn).toBeGreaterThan(1);
  expect(perTurn).toBeLessThan(300);
});

test("new events arrive while the page is open, and a replay stays where it is", async ({
  page,
}) => {
  let served = 35;
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const body = await (await route.fetch()).json();
    const events = body.events.filter(({ seq }: EpicEvent) => seq <= served);
    await route.fulfill({ json: { events, last_seq: served, has_more: false } });
  });
  const news = Promise.withResolvers<void>();
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    connections += 1;
    if (connections > 1) return;
    await news.promise;
    const changed = 'event: epic.changed\ndata: {"epic_id":"example-app-42","last_seq":80}\n\n';
    await route.fulfill({ contentType: "text/event-stream", body: changed });
  });
  await open(page);
  await expect(dock(page)).toContainText("35/35");
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "running");
  await scrubber(page).fill("20");
  served = 80;
  news.resolve();
  await expect(dock(page)).toContainText("20/80");
  await expect(card(page, "issue:43")).toHaveAttribute("data-status", "waiting");
  await page.getByRole("button", { name: "Jump to live" }).click();
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "merged");
});

/** An epic of which the test decides how much has happened, and when the page hears about it. */
async function serveLive(page: Page, initial: number) {
  const live = { served: initial, asked: [] as number[] };
  const all = "http://127.0.0.1";
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const after = Number(new URL(route.request().url(), all).searchParams.get("after"));
    live.asked.push(after);
    const body = await (await route.fetch()).json();
    const events = body.events.filter(({ seq }: EpicEvent) => seq <= live.served);
    await route.fulfill({ json: { events, last_seq: live.served, has_more: false } });
  });
  await page.route("**/api/epics/example-app-42", async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, state: { ...body.state, seq: live.served } } });
  });
  // The page reads the stream with fetch, so a stream that the test can write to replaces it there.
  await page.addInitScript(() => {
    const original = window.fetch;
    const replacement = (input: URL | RequestInfo, init?: RequestInit) => {
      if (input !== "/api/stream") return original(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          Object.assign(window, {
            say: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
          });
        },
      });
      const headers = { "Content-Type": "text/event-stream" };
      return Promise.resolve(new Response(body, { headers }));
    };
    window.fetch = Object.assign(replacement, original);
  });
  const say = (kind: string, data: object) =>
    page.evaluate(
      (text) => (Reflect.get(window, "say") as (text: string) => void)(text),
      `event: ${kind}\ndata: ${JSON.stringify({ epic_id: "example-app-42", ...data })}\n\n`,
    );
  return {
    asked: live.asked,
    async grow(to: number) {
      live.served = to;
      await say("epic.event", { seq: to });
    },
    async rewrite(to: number) {
      live.served = to;
      await say("epic.changed", { last_seq: to });
    },
  };
}

test("a new event is added to what is there, also while a card is in the hand", async ({
  page,
}) => {
  const live = await serveLive(page, 35);
  await open(page);
  await expect(dock(page)).toContainText("35/35");
  const node = card(page, "phase:charter");
  // A phone starts where the work is, which is further down.
  await page.keyboard.press("Tab");
  await node.focus();
  await settled(page);
  const at = await box(node);
  const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 60, { steps: 5 });
  // This one brings new nodes, so the layout changes.
  await live.grow(76);
  await expect(dock(page)).toContainText("76/76");
  await page.waitForTimeout(400);
  const held = await box(node);
  await expect(node).toHaveAttribute("data-held", "");
  expect(held.x + held.width / 2).toBeCloseTo(from.x + 30, 0);
  expect(held.y + held.height / 2).toBeCloseTo(from.y + 60, 0);
  await page.mouse.up();
  await expect(card(page, "deploy:app")).toHaveCount(1);
  expect(live.asked.at(-1)).toBe(35);
});

test("the links of the inspector keep the focus when the history is loaded again", async ({
  page,
}) => {
  const live = await serveLive(page, 79);
  await open(page);
  // The keyboard also reaches a card that a phone does not show at first.
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const links = inspector(page).locator("dd a");
  await expect(links).toHaveCount(4);
  const before = await links.elementHandles();
  for (const [index, seq] of [80, 78, 80, 79].entries()) {
    await links.nth(index).focus();
    await live.rewrite(seq);
    await expect(dock(page)).toContainText(`${seq}/${seq}`);
    await expect(links.nth(index)).toBeFocused();
  }
  for (const link of before) expect(await link.evaluate((a) => a.isConnected)).toBe(true);
});

test("a history that got shorter does not leave a replay behind", async ({ page }) => {
  const live = await serveLive(page, 35);
  await open(page);
  await scrubber(page).fill("20");
  await expect(dock(page)).toContainText("REPLAY");
  await live.rewrite(15);
  await expect(dock(page)).toContainText("15/15");
  await expect(dock(page)).toContainText("LIVE");
  await live.grow(30);
  await expect(dock(page)).toContainText("30/30");
  await expect(dock(page)).toContainText("LIVE");
});

test("a setting that is not about the layout leaves the view alone", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Zoom in" }).first().click();
  const before = await settled(page);
  await page.getByRole("switch", { name: "Animations" }).click();
  await page.getByRole("switch", { name: "Lanes for phases and waves" }).click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  expect(await settled(page)).toEqual(before);
});

test("pressing a card stops a canvas that is still moving", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a throw leaves the narrow layout");
  await open(page);
  const start = await ground(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 160, start.y, { steps: 4 });
  await page.mouse.up();
  const node = card(page, "scout:sync");
  const at = await node.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  const first = await box(node);
  await page.waitForTimeout(200);
  expect(await box(node)).toEqual(first);
  await page.mouse.move(at.x + 20, at.y + 90, { steps: 4 });
  const moved = await box(node);
  // The face of a card in the hand is larger, its place is not.
  expect(moved.x - first.x).toBeCloseTo(20, 0);
  expect(moved.y - first.y).toBeCloseTo(90, 0);
  await page.mouse.up();
});

test("a button released outside of the window ends the drag", async ({ page }) => {
  const before = await open(page);
  const start = await ground(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y, { steps: 3 });
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const left = await settled(page);
  await page.mouse.move(start.x + 90, start.y, { steps: 3 });
  expect(await settled(page)).toEqual(left);
  await page.mouse.up();
  await page.mouse.wheel(0, -240);
  await expect.poll(async () => (await readView(page)).zoom).toBeGreaterThan(before.zoom);
});

test("two open panels become one when the window gets narrower", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a phone shows one panel at a time");
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page);
  const panel = page.getByRole("complementary", { name: "Canvas settings" });
  await expect(panel).toBeVisible();
  await card(page, "issue:43").click();
  await expect(inspector(page)).toBeVisible();
  await expect(panel).toBeVisible();
  // Another layout keeps the chosen card in sight.
  await panel.getByRole("button", { name: "Compact" }).click();
  await settled(page);
  await page.waitForTimeout(700);
  const node = await box(card(page, "issue:43"));
  expect(node.x + node.width).toBeLessThanOrEqual((await box(inspector(page))).x);
  await page.setViewportSize({ width: 800, height: 700 });
  await expect(panel).toBeHidden();
  await expect(inspector(page)).toBeVisible();
});

test("closing the settings by choosing a card does not move the view", async ({
  page,
}, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has no room for a card next to the settings");
  await page.setViewportSize({ width: 1100, height: 800 });
  await open(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await settled(page);
  const before = await readView(page);
  await card(page, "phase:charter").click();
  await expect(inspector(page)).toBeVisible();
  expect(await settled(page)).toEqual(before);
});

test("the dock stays usable between the panels of a narrow window", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has other panels");
  await page.setViewportSize({ width: 800, height: 700 });
  await open(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await card(page, "acceptance:app").focus();
  await settled(page);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("complementary", { name: "Canvas settings" })).toBeHidden();
  await settled(page);
  await page.waitForTimeout(500);
  const [side, bar] = [await box(inspector(page)), await box(dock(page))];
  expect(bar.x).toBeGreaterThanOrEqual(0);
  expect(bar.x + bar.width).toBeLessThanOrEqual(side.x);
  await page.getByRole("button", { name: "4x" }).click();
  await shot(page, testInfo, "canvas-narrow");
});
