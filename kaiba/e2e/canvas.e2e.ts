import type { Locator, Page, TestInfo } from "@playwright/test";
import type { EpicEvent, EpicState, Hazard, WorldSnapshot } from "../src/shared/contracts.ts";
import { fold } from "../src/shared/fold.ts";
import { syntheticEpic } from "../tests/client/replay/synthetic.ts";
import { serveLive } from "./live.ts";
import { expectNoOverflow, hideEpics, patchJson } from "./pages.ts";
import { expect, test } from "./problems.ts";

test.beforeEach(({ page }) => hideEpics(page));

const CANVAS = "/epics/example-app-42/canvas";
const isMobile = (testInfo: TestInfo) => testInfo.project.name.startsWith("mobile");
const card = (page: Page, id: string) => page.locator(`[data-node="${id}"]`);
const world = (page: Page) => page.getByTestId("world");
const inspector = (page: Page) => page.locator(".inspector[data-open]");
const panel = (page: Page) => page.getByRole("complementary", { name: "Canvas settings" });
const settingsButton = (page: Page) => page.getByRole("button", { name: "Settings", exact: true });
/** Also while the panel around it is closed, because it says what the page shows. */
const replay = (page: Page) =>
  page.getByRole("region", { name: "Replay", includeHidden: true });
const chip = (page: Page) => page.getByTestId("replay-chip");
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
const isResting = (page: Page) =>
  world(page).evaluate(
    ({ dataset }) => dataset.moving === undefined && dataset.morph === undefined,
  );

/** Waits until neither the camera nor a card moves, and returns the view. */
async function settled(page: Page): Promise<View> {
  await expect.poll(() => isResting(page)).toBe(true);
  return readView(page);
}
/** The first view after a page load. On a busy machine a new browser takes seconds to draw anything. */
const appears = (page: Page, id: string) =>
  expect(card(page, id)).toBeVisible({ timeout: 15_000 });
async function open(page: Page): Promise<View> {
  await page.goto(CANVAS);
  await appears(page, "phase:charter");
  return settled(page);
}
async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (!result) throw new Error("The element is not visible");
  return result;
}
/** This closes the inspector, as both have the same place. */
async function openPanel(page: Page) {
  if (await panel(page).isVisible()) return;
  // The sheet of a phone is in front of the tabs.
  const isPhone = (page.viewportSize()?.width ?? 0) < 768;
  if (isPhone && (await inspector(page).count()) > 0) {
    await inspector(page).getByRole("button", { name: "Close the panel" }).click();
  }
  await settingsButton(page).click();
  await expect(panel(page)).toBeVisible();
}
async function closePanel(page: Page) {
  if (!(await panel(page).isVisible())) return;
  await settingsButton(page).click();
  await expect(panel(page)).toBeHidden();
}
/** Goes to an event with the slider, and leaves the panel as it was. */
async function scrub(page: Page, seq: number) {
  const wasOpen = await panel(page).isVisible();
  await openPanel(page);
  await scrubber(page).fill(String(seq));
  if (!wasOpen) await closePanel(page);
}
async function choose(page: Page, id: string) {
  await card(page, id).focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toBeVisible();
}
/** A part of the overview that is closed at first. */
const foldOf = (page: Page, name: "details" | "hazards" | "events") =>
  inspector(page).locator(`[data-fold="${name}"]`);
async function openFold(page: Page, name: "details" | "hazards" | "events") {
  const button = foldOf(page, name).getByRole("heading", { level: 3 }).getByRole("button").first();
  if ((await button.getAttribute("aria-expanded")) === "false") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}
const chatButton = (page: Page) => page.locator(".inspector[data-open] .node-chat");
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
    expect(at.y + at.height).toBeLessThanOrEqual((await box(page.locator(".canvas-zoom"))).y);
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
  const middle = (await box(page.getByTestId("stage"))).width / 2;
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
  expect(pulled).toBeGreaterThan(middle + 5);
  await page.waitForTimeout(100);
  await page.mouse.up();
  await settled(page);
  expect(await readLeft()).toBeCloseTo(middle, 0);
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
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const reset = page.getByRole("button", { name: "Reset positions" });
  await reset.click();
  await expect.poll(readPlace).toBe(home);
  await expect(reset).toBeDisabled();
  await page.reload();
  await expect.poll(readPlace).toBe(home);
});

const orientation = (page: Page, name: "Horizontal" | "Vertical") =>
  page.getByRole("group", { name: "Layout" }).getByRole("button", { name, exact: true });

test("the settings filter, change the layout and close again", async ({ page }, testInfo) => {
  await open(page);
  const toggle = settingsButton(page);
  await expect(panel(page)).toBeHidden();
  await toggle.click();
  await expect(panel(page)).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.waitForTimeout(500);
  await shot(page, testInfo, "canvas-settings");

  await panel(page).getByRole("button", { name: /^Merged/ }).click();
  await expect(card(page, "issue:43")).toHaveClass(/is-faded/);
  await expect(card(page, "issue:46")).not.toHaveClass(/is-faded/);
  await panel(page).getByRole("button", { name: "Wave 3" }).click();
  await expect(card(page, "issue:46")).toHaveClass(/is-faded/);
  await panel(page).getByRole("button", { name: "Show all" }).click();
  await expect(page.locator(".is-faded")).toHaveCount(0);

  const lanes = page.getByRole("switch", { name: "Lanes for phases and waves" });
  await orientation(page, "Horizontal").click();
  await expect(page.locator("[data-lane]")).toHaveCount(9);
  await expect(lanes).toBeChecked();
  await orientation(page, "Vertical").click();
  await expect(page.locator("[data-lane]")).toHaveCount(0);
  await expect(card(page, "issue:43")).toHaveCSS("height", "76px");
  await expect(lanes).toBeDisabled();
  await expect(lanes).not.toBeChecked();
  await orientation(page, "Horizontal").click();
  await expect(card(page, "issue:43")).toHaveCSS("height", "124px");
  await lanes.click();
  await expect(page.locator("[data-lane]")).toHaveCount(0);
  await page.reload();
  await expect(card(page, "issue:43")).toHaveCSS("height", "124px");
  await expect(page.locator("[data-lane]")).toHaveCount(0);
  // Like every tab it is remembered, but not on a phone, where it covers a lot.
  await expect(panel(page)).toBeVisible({ visible: !isMobile(testInfo) });
  await closePanel(page);
});

test("a phone starts vertical, and a stored mode means nothing", async ({ page }, testInfo) => {
  const key = "kaiba:canvas:settings";
  await page.goto("/epics");
  await page.evaluate((name) => localStorage.setItem(name, '{"mode":"compact"}'), key);
  await open(page);
  const [start, other, height] = isMobile(testInfo)
    ? (["Vertical", "Horizontal", "76px"] as const)
    : (["Horizontal", "Vertical", "124px"] as const);
  await expect(card(page, "issue:43")).toHaveCSS("height", height);
  await openPanel(page);
  await expect(orientation(page, start)).toHaveAttribute("aria-pressed", "true");
  await expect(orientation(page, other)).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("switch", { name: "Animations" }).click();
  const stored = await page.evaluate((name) => localStorage.getItem(name), key);
  expect(JSON.parse(stored ?? "")).toEqual({
    animate: false,
    lanes: true,
    ...(isMobile(testInfo) ? {} : { tab: "settings" }),
  });
});

test("horizontal has columns of lanes, and vertical has rows around one line", async ({
  page,
}, testInfo) => {
  await open(page);
  /** The middle of every row on the screen, from top to bottom. */
  const rowCenters = () =>
    page.locator("[data-node]").evaluateAll((all) => {
      const rows = new Map<number, { left: number; right: number }>();
      for (const element of all) {
        const { left, right, top } = element.getBoundingClientRect();
        const row = rows.get(Math.round(top)) ?? { left, right };
        rows.set(Math.round(top), {
          left: Math.min(row.left, left),
          right: Math.max(row.right, right),
        });
      }
      return [...rows].sort(([a], [b]) => a - b).map(([, { left, right }]) => (left + right) / 2);
    });
  const expectRows = async () => {
    await expect(page.locator("[data-lane]")).toHaveCount(0);
    const centers = await rowCenters();
    expect(centers.length).toBeGreaterThanOrEqual(7);
    for (const center of centers) expect(Math.abs(center - (centers[0] ?? 0))).toBeLessThan(1);
  };
  await openPanel(page);
  await orientation(page, "Vertical").click();
  await expect(orientation(page, "Vertical")).toHaveAttribute("aria-pressed", "true");
  await expect(orientation(page, "Horizontal")).toHaveAttribute("aria-pressed", "false");
  await closePanel(page);
  await page.waitForTimeout(400);
  await settled(page);
  await expectRows();

  // It is remembered, and everything still fits on the screen.
  await page.reload();
  await appears(page, "phase:charter");
  await settled(page);
  await expectRows();
  await shot(page, testInfo, "canvas-vertical");
  await page.getByRole("button", { name: "Fit to screen" }).click();
  await settled(page);
  const [first, last] = [
    await box(card(page, "phase:charter")),
    await box(card(page, "acceptance:app")),
  ];
  expect(first.y).toBeGreaterThanOrEqual(0);
  expect(last.y + last.height).toBeLessThanOrEqual((await box(page.locator(".canvas-zoom"))).y);

  // An edge ends in the middle of the sides that face each other.
  await scrub(page, 36);
  await settled(page);
  const edge = page.locator('[data-edge="issue:43->issue:44"]');
  await expect(edge.locator(".edge-pulse")).toHaveCSS("animation-name", "canvas-flow");
  const ends = await edge.locator(".edge-line").evaluate((path: SVGPathElement) => {
    const matrix = path.getScreenCTM();
    const at = (length: number) => path.getPointAtLength(length).matrixTransform(matrix ?? undefined);
    const [a, b] = [at(0), at(path.getTotalLength())];
    return { from: { x: a.x, y: a.y }, to: { x: b.x, y: b.y } };
  });
  const [from, to] = [await box(card(page, "issue:43")), await box(card(page, "issue:44"))];
  if (from.y + from.height < to.y) {
    expect(ends.from.x).toBeCloseTo(from.x + from.width / 2, 0);
    expect(ends.from.y).toBeCloseTo(from.y + from.height, 0);
    expect(ends.to.x).toBeCloseTo(to.x + to.width / 2, 0);
    expect(ends.to.y).toBeCloseTo(to.y, 0);
  } else {
    // Both can be in one row of a phone.
    expect(isMobile(testInfo)).toBe(true);
    expect(ends.from.y).toBeCloseTo(from.y + from.height / 2, 0);
    expect(ends.to.y).toBeCloseTo(to.y + to.height / 2, 0);
  }
  await page.getByRole("button", { name: "Jump to live" }).click();
  if (!isMobile(testInfo)) {
    // Every phase and wave is below the one before. A phone has two columns in reading order.
    const steps = ["phase:charter", "phase:discovery", "issue:43", "issue:44", "acceptance:app"];
    const tops = await Promise.all(steps.map(async (id) => (await box(card(page, id))).y));
    expect(tops).toEqual([...new Set(tops)].sort((a, b) => a - b));
  }

  await openPanel(page);
  await orientation(page, "Horizontal").click();
  await closePanel(page);
  await page.waitForTimeout(400);
  await settled(page);
  const lanes = await page.locator("[data-lane]").evaluateAll((all) =>
    all.map((element) => {
      const { left, top, right } = element.getBoundingClientRect();
      return { left, top, right };
    }),
  );
  expect(lanes).toHaveLength(9);
  for (const [index, lane] of lanes.slice(1).entries()) {
    expect(lane.left).toBeGreaterThan(lanes[index]?.right ?? 0);
    expect(lane.top).toBeCloseTo(lanes[index]?.top ?? 0, 0);
  }
  await shot(page, testInfo, "canvas-horizontal");
});

test("each orientation remembers its own places", async ({ page }) => {
  await open(page);
  const readPlace = () =>
    card(page, "phase:charter").evaluate((element) => element.style.transform);
  const turn = async (name: "Horizontal" | "Vertical") => {
    await openPanel(page);
    await orientation(page, name).click();
    await closePanel(page);
    await page.waitForTimeout(400);
    await settled(page);
  };
  await turn("Horizontal");
  const home = await readPlace();
  await turn("Vertical");
  const start = await readPlace();
  await card(page, "phase:charter").focus();
  await settled(page);
  // The keyboard goes down the rows.
  await page.keyboard.press("ArrowDown");
  await expect(card(page, "phase:charter")).not.toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(card(page, "phase:charter")).toBeFocused();
  await page.keyboard.press("Alt+ArrowRight");
  const moved = start.replace(/-?[\d.]+/, (x) => String(Number(x) + 24));
  await expect.poll(readPlace).toBe(moved);
  await turn("Horizontal");
  expect(await readPlace()).toBe(home);
  await turn("Vertical");
  expect(await readPlace()).toBe(moved);
  await openPanel(page);
  await page.getByRole("button", { name: "Reset positions" }).click();
  await expect.poll(readPlace).toBe(start);
});

/** Presses the other layout and watches one card and the edges until everything has arrived. */
const watchToggle = (page: Page) =>
  page.evaluate(async () => {
    const node = document.querySelector<HTMLElement>('[data-node="acceptance:app"]');
    const edges = document.querySelector<SVGElement>(".canvas-edges");
    const edge = document.querySelector(".edge-line");
    const plane = document.querySelector<HTMLElement>(".canvas-world");
    const button = document.querySelector<HTMLElement>(
      '[role="group"][aria-label="Layout"] [aria-pressed="false"]',
    );
    if (!node || !edges || !edge || !plane || !button) throw new Error("not ready");
    const look = () => {
      const { e, f } = new DOMMatrix(getComputedStyle(node).transform);
      return {
        style: node.style.transform,
        drawn: `translate(${Math.round(e)}px, ${Math.round(f)}px)`,
        path: edge.getAttribute("d"),
        opacity: Number(getComputedStyle(edges).opacity),
        morph: plane.dataset.morph !== undefined,
        byCss: node
          .getAnimations()
          .some((one) => one instanceof CSSTransition && one.transitionProperty === "transform"),
      };
    };
    const before = look();
    button.click();
    const after = [look()];
    const start = performance.now();
    const isOver = () => {
      const now = after.at(-1);
      return performance.now() - start > 1_000 && !now?.morph && now?.opacity === 1;
    };
    // A second is plenty, but not on a busy machine.
    while (!isOver() && performance.now() - start < 5_000) {
      await new Promise(requestAnimationFrame);
      after.push(look());
    }
    return { before, after };
  });

test("the toggle moves the cards by CSS, and the edges come back at the end", async ({ page }) => {
  test.slow();
  await open(page);
  const expectMorph = async () => {
    const { before, after } = await watchToggle(page);
    const [first, last] = [after[0], after.at(-1)];
    if (!first || !last) throw new Error("nothing was seen");
    // The final place is there at once, and nothing but CSS writes the way to it.
    expect(first.style).not.toBe(before.style);
    expect(new Set(after.map(({ style }) => style)).size).toBe(1);
    expect(first.drawn).toBe(before.drawn);
    expect(first.byCss).toBe(true);
    const way = after.filter(({ drawn }) => drawn !== before.drawn && drawn !== last.drawn);
    expect(way.length).toBeGreaterThan(3);
    expect(last.drawn).toBe(last.style);
    // The edges keep their old way until nobody sees them, and return only when the cards are there.
    expect(last.path).not.toBe(before.path);
    expect(new Set(after.map(({ path }) => path))).toEqual(new Set([before.path, last.path]));
    expect(first.path).toBe(before.path);
    const taken = after.filter(({ path, morph }) => path === last.path && morph);
    expect(taken.length).toBeGreaterThan(0);
    for (const { opacity } of taken) expect(opacity).toBeLessThan(0.05);
    expect(last).toMatchObject({ opacity: 1, morph: false, byCss: false });
  };
  // There and back, without a pause between them. A machine that is too busy to draw spoils a
  // measurement, so it gets more than one. What is wrong would be so each time.
  await expect(async () => {
    await expectMorph();
    await expectMorph();
  }).toPass({ timeout: 60_000 });
});

/**
 * Presses the other layout, and says whether the cards are on their way then. Both in the page,
 * because on a busy machine they could arrive before the test asks.
 */
const turnLayout = (page: Page) =>
  page.evaluate(() => {
    document
      .querySelector<HTMLElement>('[role="group"][aria-label="Layout"] [aria-pressed="false"]')
      ?.click();
    return document.querySelector<HTMLElement>(".canvas-world")?.dataset.morph !== undefined;
  });

test("there and back again quickly ends where it began", async ({ page }) => {
  await open(page);
  await openPanel(page);
  const path = () => page.locator(".edge-line").first().getAttribute("d");
  const place = () => box(card(page, "acceptance:app"));
  await page.waitForTimeout(500);
  await settled(page);
  const before = [await path(), await place()];
  expect(await turnLayout(page)).toBe(true);
  await page.waitForTimeout(100);
  expect(await turnLayout(page)).toBe(true);
  await settled(page);
  await expect(page.locator(".canvas-edges")).toHaveCSS("opacity", "1");
  expect([await path(), await place()]).toEqual(before);
});

test("the Animations switch also stops the way to another layout", async ({ page }) => {
  await open(page);
  await openPanel(page);
  await page.getByRole("switch", { name: "Animations" }).click();
  const { before, after } = await watchToggle(page);
  expect(after[0]?.style).not.toBe(before.style);
  for (const { drawn, style, byCss, morph, opacity } of after) {
    expect(drawn).toBe(style);
    expect({ byCss, morph, opacity }).toEqual({ byCss: false, morph: false, opacity: 1 });
  }
  // Switched on again, nothing is left of the change that was not shown.
  await page.getByRole("switch", { name: "Animations" }).click();
  await expect(world(page)).not.toHaveAttribute("data-morph");
});

test("live updates that move nothing do not keep the edges away", async ({ page }) => {
  const live = await serveLive(page, 79);
  await open(page);
  await openPanel(page);
  expect(await turnLayout(page)).toBe(true);
  let seq = 79;
  let isOver = false;
  const end = Date.now() + 3_000;
  // Closer together than the way of the cards takes.
  while (!isOver && Date.now() < end) {
    seq = seq === 79 ? 80 : 79;
    await live.rewrite(seq);
    await page.waitForTimeout(100);
    isOver = (await world(page).getAttribute("data-morph")) === null;
  }
  expect(isOver).toBe(true);
  await expect(page.locator(".canvas-edges")).toHaveCSS("opacity", "1");
});

test("a card that is moved with the keyboard swings, without CSS", async ({ page }) => {
  await open(page);
  await card(page, "phase:charter").focus();
  await settled(page);
  await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('[data-node="phase:charter"]');
    const seen = { places: new Set<string>(), byCss: false };
    Object.assign(window, { seen });
    const look = () => {
      seen.places.add(node?.style.transform ?? "");
      seen.byCss ||= (node?.getAnimations() ?? []).some(
        (one) => one instanceof CSSTransition && one.transitionProperty === "transform",
      );
      requestAnimationFrame(look);
    };
    look();
  });
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(700);
  const seen = await page.evaluate(() => {
    const { places, byCss } = Reflect.get(window, "seen");
    return { places: places.size as number, byCss: byCss as boolean };
  });
  expect(seen.places).toBeGreaterThan(5);
  expect(seen.byCss).toBe(false);
});

test("a card in the hand stays there while the layout changes", async ({ page }) => {
  await open(page);
  await card(page, "phase:charter").focus();
  await settled(page);
  const node = card(page, "phase:charter");
  const at = await box(node);
  const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 50, { steps: 4 });
  await expect(node).toHaveAttribute("data-held", "");
  const held = await node.evaluate((element) => element.style.transform);
  const seen = await page.evaluate(async () => {
    document
      .querySelector<HTMLElement>('[role="group"][aria-label="Layout"] [aria-pressed="false"]')
      ?.click();
    const ways = (id: string) =>
      (document.querySelector(`[data-node="${id}"]`)?.getAnimations() ?? []).filter(
        (one) => one instanceof CSSTransition && one.transitionProperty === "transform",
      ).length;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return { held: ways("phase:charter"), other: ways("acceptance:app") };
  });
  expect(seen).toEqual({ held: 0, other: 1 });
  expect(await node.evaluate((element) => element.style.transform)).toBe(held);
  await page.mouse.up();
});

test("a card that is grabbed on its way stays below the pointer", async ({ page }) => {
  await open(page);
  const moved = await page.evaluate(async () => {
    const node = document.querySelector<HTMLElement>('[data-node="acceptance:app"]');
    if (!node) throw new Error("not ready");
    document
      .querySelector<HTMLElement>('[role="group"][aria-label="Layout"] [aria-pressed="false"]')
      ?.click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    await new Promise(requestAnimationFrame);
    const from = node.getBoundingClientRect();
    const send = (type: string, x: number, y: number) =>
      node.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          buttons: 1,
          clientX: x,
          clientY: y,
        }),
      );
    send("pointerdown", from.x + 9, from.y + 9);
    send("pointermove", from.x + 29, from.y + 19);
    const ways = [];
    for (let turn = 0; turn < 40; turn += 1) {
      const now = node.getBoundingClientRect();
      ways.push([Math.round(now.x - from.x), Math.round(now.y - from.y)].join());
      await new Promise(requestAnimationFrame);
    }
    send("pointerup", from.x + 29, from.y + 19);
    return [...new Set(ways)];
  });
  expect(moved).toEqual(["20,10"]);
});

/** Changes events on their way to the page. */
async function patchEvents(page: Page, change: (event: EpicEvent) => Partial<EpicEvent>) {
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const body = await (await route.fetch()).json();
    const events = body.events.map((event: EpicEvent) => ({ ...event, ...change(event) }));
    await route.fulfill({ json: { ...body, events } });
  });
}

test("a long summary never widens the replay, and nothing of it is cut off", async ({
  page,
}, testInfo) => {
  // Everything is measured at up to six widths, which takes a busy machine a while.
  test.slow();
  const long = "A summary that goes on and on. ".repeat(10) + "x".repeat(60);
  await patchEvents(page, () => ({ summary: long }));
  await open(page);
  await openPanel(page);
  const overflow = (locator: Locator) =>
    locator.evaluate((element) => element.scrollWidth - element.clientWidth);
  const expectInside = async (width: number) => {
    const [side, group] = [await box(panel(page)), await box(replay(page))];
    expect(side.x).toBeGreaterThanOrEqual(0);
    expect(side.x + side.width).toBeLessThanOrEqual(width);
    expect(await overflow(panel(page))).toBe(0);
    expect(await overflow(replay(page))).toBe(0);
    for (const control of await replay(page).locator("button, input, time, h2").all()) {
      const at = await box(control);
      expect(at.x).toBeGreaterThanOrEqual(group.x - 0.5);
      expect(at.x + at.width).toBeLessThanOrEqual(group.x + group.width + 0.5);
      expect(at.y + at.height).toBeLessThanOrEqual(group.y + group.height + 0.5);
    }
    // One below the other: what happens, where in the history, when, and the buttons.
    const rows = [
      await box(page.getByTestId("caption")),
      await box(scrubber(page)),
      await box(replay(page).locator(".replay-moment")),
      await box(replay(page).getByRole("button", { name: "Play" })),
    ];
    for (const [index, row] of rows.slice(1).entries()) {
      const above = rows[index];
      expect(row.y).toBeGreaterThanOrEqual((above?.y ?? 0) + (above?.height ?? 0) - 0.5);
    }
    expect(rows[1]?.width).toBeCloseTo(group.width, 0);
    // The buttons and the speeds share a row, and do not touch.
    const speeds = await box(replay(page).getByRole("group", { name: "Speed" }));
    const forward = await box(replay(page).getByRole("button", { name: "Step forward" }));
    expect(speeds.x).toBeGreaterThanOrEqual(forward.x + forward.width);
    // Every speed can be hit with a finger, and its text fits.
    for (const speed of await replay(page).getByRole("group", { name: "Speed" }).getByRole("button").all()) {
      expect((await box(speed)).width).toBeGreaterThanOrEqual(24);
      expect(await overflow(speed)).toBe(0);
    }
  };
  const widths = isMobile(testInfo) ? [320, 344, 360, 375, 385, 390] : [768, 1024, 1280];
  await scrubber(page).fill("36");
  await expect(page.getByTestId("caption")).toHaveAttribute("title", long);
  /** In the card, as the sheet of a phone is at the bottom of a window that changes. */
  const placeOfSlider = async () => (await box(scrubber(page))).y - (await box(replay(page))).y;
  // Both are measured once the card has arrived.
  await page.waitForTimeout(600);
  const top = await placeOfSlider();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(500);
    await expectInside(width);
    await shot(page, testInfo, `replay-long-${width}`);
  }
  await page.getByRole("button", { name: "Jump to live" }).click();
  await expectInside(widths.at(-1) ?? 0);
  // A short text takes the same room, so playing moves nothing.
  await scrubber(page).fill("0");
  await expect(page.getByTestId("caption")).toHaveText("Before the first event");
  expect(await placeOfSlider()).toBeCloseTo(top, 0);

  // The chip fits into the narrowest window.
  await closePanel(page);
  await page.setViewportSize({ width: widths[0] ?? 0, height: 800 });
  await page.waitForTimeout(500);
  const [bar, way] = [await box(chip(page)), await box(chip(page).getByRole("button"))];
  expect(bar.x).toBeGreaterThanOrEqual(0);
  expect(way.x + way.width).toBeLessThanOrEqual(widths[0] ?? 0);
  await shot(page, testInfo, "replay-chip");
});

test("a chip says for as long as the page shows the past, and leads back", async ({ page }) => {
  await open(page);
  await expect(chip(page)).toHaveCount(0);
  await openPanel(page);
  await scrubber(page).fill("36");
  const back = page.getByRole("button", { name: "Jump to live" });
  await expect(chip(page)).toContainText("REPLAY 36/80");
  await expect(chip(page)).toBeInViewport({ ratio: 1 });
  await closePanel(page);
  await expect(chip(page)).toContainText("REPLAY 36/80");
  await choose(page, "issue:43");
  await expect(chip(page)).toBeInViewport({ ratio: 1 });
  await expect(back).toHaveCount(1);
  await back.click();
  await expect(chip(page)).toHaveCount(0);
  await expect(replay(page)).toContainText("LIVE");
  await expect(card(page, "acceptance:app")).toHaveCount(1);
});

test("the buttons of the replay are as high as its speeds", async ({ page }, testInfo) => {
  await open(page);
  await openPanel(page);
  await page.waitForTimeout(600);
  const names = ["Step back", "Play", "Step forward", "1x", "2x", "4x"];
  const boxes = await Promise.all(
    names.map((name) => box(replay(page).getByRole("button", { name, exact: true }))),
  );
  expect(new Set(boxes.map(({ height }) => Math.round(height))).size).toBe(1);
  expect(new Set(boxes.map(({ y }) => Math.round(y))).size).toBe(1);
  if (!isMobile(testInfo)) return;
  for (const { height } of boxes) expect(height).toBeGreaterThanOrEqual(44);
  for (const { width } of boxes.slice(0, 3)) expect(width).toBeGreaterThanOrEqual(44);
});

test("the inspector has room for its content on a short phone", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo), "a phone has a sheet");
  // What is left between the bars of a mobile browser.
  for (const [width, height, least] of [
    [320, 568, 80],
    [375, 553, 110],
    [390, 664, 110],
  ] as const) {
    await page.setViewportSize({ width, height });
    await open(page);
    await card(page, "issue:43").focus();
    await page.keyboard.press("Enter");
    const drawer = inspector(page);
    await expect(drawer).toBeVisible();
    await page.waitForTimeout(600);
    const sheet = await box(drawer);
    const stage = await box(page.getByTestId("stage"));
    expect(sheet.y).toBeGreaterThanOrEqual(stage.y);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(stage.y + stage.height);
    expect((await box(drawer.locator('[data-panel="overview"]'))).height).toBeGreaterThan(least);
    // The status and the whole title can be read, and the way to the chat is in sight.
    const strip = drawer.getByTestId("chips");
    expect(await strip.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    await expect(drawer.getByRole("heading", { level: 2 })).toHaveText("Add a transactional note store");
    await expect(chatButton(page)).toBeInViewport({ ratio: 1 });
    await openFold(page, "events");
    // While the list still opens, Playwright tries the click again with the event at the lower edge of the panel.
    await page.waitForTimeout(500);
    const row = drawer.locator("[data-event]").nth(4);
    await row.locator("button").first().click();
    await expect(row.getByTestId("event-details")).toBeInViewport();
    await expect(row.locator("button").first()).toBeInViewport({ ratio: 1 });
    await shot(page, testInfo, `inspector-short-${width}`);
  }
});

test("the chosen card stays in sight when the window becomes a phone, and back", async ({
  page,
}, testInfo) => {
  test.skip(isMobile(testInfo), "starts wide");
  const expectInSight = async (isPhone: boolean) => {
    await page.waitForTimeout(700);
    await settled(page);
    const [node, stage] = [await box(card(page, "issue:43")), await box(page.getByTestId("stage"))];
    const side = await box(inspector(page));
    expect(node.x).toBeGreaterThanOrEqual(stage.x);
    expect(node.y).toBeGreaterThanOrEqual(stage.y);
    expect(node.x + node.width).toBeLessThanOrEqual(isPhone ? stage.x + stage.width : side.x);
    expect(node.y + node.height).toBeLessThanOrEqual(isPhone ? side.y : stage.y + stage.height);
  };
  for (const [width, height] of [
    [390, 844],
    [700, 800],
  ] as const) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page);
    await card(page, "issue:43").focus();
    await page.keyboard.press("Enter");
    await expectInSight(false);
    await page.setViewportSize({ width, height });
    await expectInSight(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expectInSight(false);
  }
});

test("everything still fits where the inspector leaves no room", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo), "a phone has a sheet");
  await page.setViewportSize({ width: 700, height: 550 });
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toBeVisible();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Fit to screen" }).focus();
  await page.keyboard.press("Enter");
  expect((await settled(page)).zoom).toBeGreaterThan(0.05);
});

test("a node that was renamed shows its title of that moment", async ({ page }) => {
  await patchEvents(page, (event) => {
    if (event.seq !== 40) return {};
    return { patch: { ...event.patch, nodes: { "issue:43": { label: "A new title", wave: 2 } } } };
  });
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const drawer = inspector(page);
  await expect(drawer).toContainText("Wave 2");
  await openFold(page, "details");
  await expect(drawer).not.toContainText("Title then");
  await scrub(page, 22);
  // A phone closed it for the panel.
  await choose(page, "issue:43");
  await expect(drawer).toContainText("Wave 1");
  await expect(drawer).toContainText("Title then");
  await expect(foldOf(page, "details").locator("dl")).toContainText("Add a transactional note store");
  await expect(drawer.getByRole("heading", { level: 2 })).toHaveText("A new title");
});

/** Where an event of the drawer is. */
const placeOf = (row: Locator) => row.evaluate((element) => element.getBoundingClientRect().top);

test("a click on an event never moves it", async ({ page }, testInfo) => {
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const drawer = inspector(page);
  await openFold(page, "events");
  await settled(page);
  await page.waitForTimeout(500);
  const rows = drawer.locator("[data-event]");
  const seqs = await rows.evaluateAll((all) => all.map((row) => Number(row.dataset.event)));
  expect(seqs.length).toBeGreaterThan(10);
  // There and back, so the replay jumps over other events in both directions.
  for (const index of [3, 9, 1, 12, 5, seqs.length - 1, 0]) {
    const row = drawer.locator(`[data-event="${seqs[index]}"]`);
    const button = row.locator("button").first();
    await button.scrollIntoViewIfNeeded();
    const before = await placeOf(row);
    await button.click();
    await expect(row.getByTestId("event-details")).toBeVisible();
    await expect(button).toHaveAttribute("aria-current", "step");
    await expect(row).toContainText("Selected");
    await expect(page.getByTestId("caption")).toHaveText(
      (await button.locator("span span").first().textContent()) ?? "",
    );
    // Although everything above it is about another moment now.
    expect(await placeOf(row)).toBeCloseTo(before, 0);
  }
  await expect(drawer.getByTestId("event-details")).toHaveCount(7);
  // The arrow closes the details of any event, and leaves the replay where it is.
  const other = drawer.locator(`[data-event="${seqs[1]}"]`);
  const arrow = other.getByRole("button", { name: `Details of event ${seqs[1]}` });
  await expect(arrow).toHaveAttribute("aria-expanded", "true");
  await arrow.scrollIntoViewIfNeeded();
  const place = await placeOf(other);
  await arrow.click();
  await expect(arrow).toHaveAttribute("aria-expanded", "false");
  await expect(other.getByTestId("event-details")).toHaveCount(0);
  await expect(replay(page)).toContainText(`${seqs[0]}/80`);
  expect(await placeOf(other)).toEqual(place);
  // The second click on an event closes its details too, and it stays where it is.
  const first = drawer.locator(`[data-event="${seqs[0]}"]`);
  await first.locator("button").first().scrollIntoViewIfNeeded();
  const before = await placeOf(first);
  await first.locator("button").first().click();
  await expect(first.getByTestId("event-details")).toHaveCount(0);
  await expect(first).toContainText(`At seq ${seqs[0]}`);
  expect(await placeOf(first)).toEqual(before);
  await shot(page, testInfo, "inspector-events");

  // Another card starts at its top, with the same parts open and no event.
  await page.getByRole("button", { name: "Jump to live" }).click();
  await card(page, "issue:44").focus();
  await page.keyboard.press("Enter");
  await expect(drawer.getByRole("list", { name: "Events" })).toBeVisible();
  await expect(drawer.getByTestId("event-details")).toHaveCount(0);
  expect(await drawer.locator('[data-panel="overview"]').evaluate((panel) => panel.scrollTop)).toBe(0);
});

test("the Tab key goes from the title of the events straight to them", async ({ page }) => {
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  await openFold(page, "events");
  await page.keyboard.press("Tab");
  await expect(inspector(page).locator("[data-event] button").first()).toBeFocused();
});

test("what is open in the panel stays so for every node and after a reload", async ({ page }) => {
  await open(page);
  await choose(page, "issue:43");
  for (const name of ["details", "hazards", "events"] as const) {
    await expect(foldOf(page, name).getByRole("button").first()).toHaveAttribute("aria-expanded", "false");
  }
  await openFold(page, "details");
  await choose(page, "issue:44");
  await expect(foldOf(page, "details")).toContainText("issue:44");
  await page.reload();
  await appears(page, "issue:44");
  await expect(foldOf(page, "details")).toContainText("issue:44");
  await expect(foldOf(page, "events").getByRole("button").first()).toHaveAttribute("aria-expanded", "false");
});

test("later events stay readable behind a line that says why", async ({ page }, testInfo) => {
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const drawer = inspector(page);
  await openFold(page, "events");
  const line = drawer.getByText(/^After replay point/);
  await expect(line).toHaveCount(0);
  await scrub(page, 22);
  await choose(page, "issue:43");
  await expect(line).toHaveText("After replay point · seq 22");
  const rows = await drawer.locator("[data-event]").evaluateAll((all) =>
    all.map((row) => ({
      seq: Number(row.dataset.event),
      later: row.textContent?.includes("Later") ?? false,
      line: row.querySelector(".replay-divider") !== null,
      opacity: [row, ...row.querySelectorAll("*")].every(
        (element) => getComputedStyle(element).opacity === "1",
      ),
    })),
  );
  const later = rows.filter(({ seq }) => seq > 22);
  expect(later.length).toBeGreaterThan(0);
  expect(rows.filter((row) => row.later)).toEqual(later);
  expect(rows.filter((row) => row.line)).toEqual(later.slice(0, 1));
  expect(rows.every(({ opacity }) => opacity)).toBe(true);
  await expect(drawer.locator(".opacity-60")).toHaveCount(0);
  // The line has its place between two events and covers no text.
  await line.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const pill = await box(line);
  const texts = await drawer.locator("[data-event] button > span > span:not(:empty)").evaluateAll((all) =>
    all.map((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return { top, bottom };
    }),
  );
  for (const { top, bottom } of texts) {
    expect(bottom <= pill.y + 1 || top >= pill.y + pill.height - 1).toBe(true);
  }
  await shot(page, testInfo, "inspector-later");
});

test("nothing makes the inspector scroll sideways", async ({ page }, testInfo) => {
  const word = "abcdefghij".repeat(30);
  await patchEvents(page, (event) => {
    if (event.node !== "issue:43") return {};
    const url = `https://github.com/example/app/actions/runs/${word}`;
    const nodes = Object(event.patch.nodes)["issue:43"] as object | undefined;
    return {
      summary: `${event.summary} ${word}`,
      data: { ...event.data, url, payload: { [word]: [word, { deep: word }] }, [word]: word },
      patch: nodes
        ? {
            ...event.patch,
            nodes: { "issue:43": { ...nodes, url, label: word, activity: word, model: word } },
          }
        : event.patch,
    };
  });
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const drawer = inspector(page);
  const expectNarrow = async () => {
    const wide = await drawer.locator("[data-panel], [data-panel] *").evaluateAll((all) => {
      const panel = all[0]?.closest(".inspector")?.getBoundingClientRect();
      const isOutside = (element: Element) => {
        if (element.getClientRects().length === 0) return false;
        // The picker keeps a native one for screen readers, which nobody sees.
        if (element.closest("select")) return false;
        const { left, right } = element.getBoundingClientRect();
        return !panel || left < panel.left - 1 || right > panel.right + 1;
      };
      return all
        .filter(
          (element) =>
            isOutside(element) ||
            (element.matches("[data-panel]") && element.scrollWidth > element.clientWidth),
        )
        .map((element) => element.outerHTML.slice(0, 200));
    });
    expect(wide).toEqual([]);
  };
  await openFold(page, "details");
  await openFold(page, "hazards");
  await page.waitForTimeout(600);
  await expectNarrow();
  await chatButton(page).click();
  await expect(drawer.getByRole("region", { name: "Session log" })).toBeVisible();
  await expectNarrow();
  await drawer.getByRole("button", { name: "Back to #43" }).click();
  await openFold(page, "events");
  for (const index of [2, 6]) {
    await drawer.locator("[data-event]").nth(index).locator("button").first().click();
    await expect(drawer.getByTestId("event-details").first()).toBeVisible();
    await expectNarrow();
  }
  await shot(page, testInfo, "inspector-long");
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
  // The facts that one looks for first, and the rest behind a click.
  await expect(drawer.getByTestId("key-facts")).toContainText("Checks passed");
  await expect(drawer.getByTestId("key-facts")).toContainText("PASS");
  await expect(drawer).not.toContainText("src/store/**");
  await openFold(page, "details");
  await openFold(page, "hazards");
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
  await expect(foldOf(page, "events").getByRole("button").first()).toHaveText(/Events\s*20/);
  await openFold(page, "events");
  await drawer.getByRole("button", { name: /No progress for 10 minutes/ }).click();
  await expect(drawer).toContainText("Blocked");
  await expect(drawer.getByTestId("event-details")).toBeVisible();
  await expect(card(page, "issue:43")).toHaveAttribute("data-status", "blocked");
  await expect(drawer.getByTestId("node-now")).toHaveText("No progress for 10 minutes");
  // The hazard was opened one event later.
  await expect(foldOf(page, "hazards")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
});

test("scrubbing shows the statuses of that moment", async ({ page }, testInfo) => {
  await open(page);
  await expect(replay(page)).toContainText("LIVE");
  await openPanel(page);
  await scrubber(page).fill("36");
  await expect(replay(page)).toContainText("REPLAY");
  await expect(replay(page)).toContainText("36/80");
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
  await expect(replay(page)).toContainText("LIVE");
  await expect(replay(page)).toContainText("80/80");
  await expect(page.locator("[data-node]")).toHaveCount(14);
});

test("playing runs through the events to the present", async ({ page }) => {
  await open(page);
  await openPanel(page);
  await scrubber(page).fill("76");
  await page.getByRole("button", { name: "4x" }).click();
  await expect(page.getByRole("button", { name: "4x" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(card(page, "acceptance:app")).toHaveAttribute("data-status", "running");
  await expect(replay(page)).toContainText("LIVE");
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();

  // From the present it starts at the beginning.
  await page.getByRole("button", { name: "Play" }).click();
  await expect(replay(page)).toContainText("REPLAY");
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
  await expect(inspector(page)).toHaveAttribute("data-about", "phase:charter");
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
    await expect(inspector(page)).toHaveAttribute("data-about", "phase:charter");
  });

  test("a card revealed above the sheet stays there when it is tapped again", async ({ page }) => {
    await open(page);
    const last = card(page, "acceptance:app");
    await last.focus();
    await settled(page);
    await last.tap();
    await expect(inspector(page)).toHaveAttribute("data-about", "acceptance:app");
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
      page.evaluate(() => localStorage.getItem("kaiba:canvas:positions:example-app-42"));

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
    await openPanel(page);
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
    await settled(page);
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

    // Another layout is there at once, with its edges.
    await page.getByRole("button", { name: "Jump to live" }).click();
    const { before, after } = await watchToggle(page);
    expect(after[0]?.style).not.toBe(before.style);
    for (const { drawn, style, byCss, morph, opacity } of after) {
      expect(drawn).toBe(style);
      expect({ byCss, morph, opacity }).toEqual({ byCss: false, morph: false, opacity: 1 });
    }
  });

  // Without motion, because this looks at some thirty places where the view comes to rest.
  test("h, j, k and l do what the arrow keys do", async ({ page }) => {
    await open(page);
    /** Where a key leads from the view of everything. */
    const after = async (key: string) => {
      await page.keyboard.press("Shift+F");
      const from = await settled(page);
      await page.keyboard.press(key);
      const to = await settled(page);
      return { x: Math.round(to.x - from.x), y: Math.round(to.y - from.y) };
    };
    expect((await after("l")).x).toBe(-80);
    for (const [letter, arrow] of [
      ["h", "ArrowLeft"],
      ["j", "ArrowDown"],
      ["k", "ArrowUp"],
      ["l", "ArrowRight"],
    ] as const) {
      const step = await after(letter);
      expect(Math.abs(step.x + step.y)).toBeGreaterThan(20);
      expect(step).toEqual(await after(arrow));
      const large = await after(`Shift+${letter.toUpperCase()}`);
      expect(Math.abs(large.x + large.y)).toBeGreaterThan(Math.abs(step.x + step.y));
      expect(large).toEqual(await after(`Shift+${arrow}`));
    }

    const focused = () =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.node);
    for (const [letter, arrow] of [
      ["l", "ArrowRight"],
      ["j", "ArrowDown"],
      ["h", "ArrowLeft"],
      ["k", "ArrowUp"],
    ] as const) {
      await card(page, "issue:45").focus();
      await page.keyboard.press(arrow);
      const wanted = await focused();
      await card(page, "issue:45").focus();
      await page.keyboard.press(letter);
      expect(await focused()).toBe(wanted);
    }

    const node = card(page, "issue:45");
    await node.focus();
    const place = () =>
      node.evaluate((element) => {
        const { e, f } = new DOMMatrix(element.style.transform);
        return { x: Math.round(e), y: Math.round(f) };
      });
    const { x, y } = await place();
    await page.keyboard.press("Alt+l");
    await expect.poll(place).toEqual({ x: x + 24, y });
    await page.keyboard.press("Alt+k");
    await expect.poll(place).toEqual({ x: x + 24, y: y - 24 });
  });
});

test("the animation switch stops the flow", async ({ page }) => {
  await open(page);
  await openPanel(page);
  await scrubber(page).fill("36");
  const pulse = page.locator('[data-tone="active"] .edge-pulse').first();
  await expect(pulse).toHaveCSS("animation-name", "canvas-flow");
  await page.getByRole("switch", { name: "Animations" }).click();
  await expect(pulse).toHaveCSS("display", "none");
});

test("an unsafe address is no link", async ({ page }) => {
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const response = await route.fetch();
    const text = (await response.text())
      .replaceAll("https://github.com/example/app/pull/51", "javascript:alert(1)")
      .replaceAll("t3-thread://v2/example/43", "file:///etc/hostname");
    await route.fulfill({ response, body: text });
  });
  // What is observed names the same addresses.
  await page.route("**/api/epics/example-app-42", async (route) => {
    const response = await route.fetch();
    const text = (await response.text())
      .replaceAll("https://github.com/example/app/pull/51", "javascript:alert(1)")
      .replaceAll("t3-thread://v2/example/43", "file:///etc/hostname");
    await route.fulfill({ response, body: text });
  });
  await open(page);
  await card(page, "issue:43").focus();
  await settled(page);
  await card(page, "issue:43").click();
  await openFold(page, "details");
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
  await expect(replay(page)).toContainText("35/35");
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "running");
  await scrub(page, 20);
  served = 80;
  news.resolve();
  await expect(replay(page)).toContainText("20/80");
  await expect(card(page, "issue:43")).toHaveAttribute("data-status", "waiting");
  await page.getByRole("button", { name: "Jump to live" }).click();
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "merged");
});

test("a new event is added to what is there, also while a card is in the hand", async ({
  page,
}) => {
  const live = await serveLive(page, 35);
  await open(page);
  await expect(replay(page)).toContainText("35/35");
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
  await expect(replay(page)).toContainText("76/76");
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
  await openFold(page, "details");
  const links = inspector(page).locator('[data-panel="overview"] dd a');
  await expect(links).toHaveCount(4);
  const before = await links.elementHandles();
  for (const [index, seq] of [80, 78, 80, 79].entries()) {
    await links.nth(index).focus();
    await live.rewrite(seq);
    await expect(replay(page)).toContainText(`${seq}/${seq}`);
    await expect(links.nth(index)).toBeFocused();
  }
  for (const link of before) expect(await link.evaluate((a) => a.isConnected)).toBe(true);
});

test("a history that got shorter does not leave a replay behind", async ({ page }) => {
  const live = await serveLive(page, 35);
  await open(page);
  await scrub(page, 20);
  await expect(replay(page)).toContainText("REPLAY");
  await live.rewrite(15);
  await expect(replay(page)).toContainText("15/15");
  await expect(replay(page)).toContainText("LIVE");
  await live.grow(30);
  await expect(replay(page)).toContainText("30/30");
  await expect(replay(page)).toContainText("LIVE");
});

test("a setting that is not about the layout leaves the view alone", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  // Only this layout has lanes.
  await orientation(page, "Horizontal").click();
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

test("the tabs are one set: at most one card shows, and never next to a node", async ({ page }, testInfo) => {
  await open(page);
  const worldCard = page.getByRole("region", { name: "World", exact: true });
  const tabs = [
    [page.getByRole("button", { name: "World", exact: true }), worldCard],
    [jobsButton(page), jobs(page)],
    [alertsButton(page), alerts(page)],
    [settingsButton(page), panel(page)],
  ] as const;
  await expect(page.getByRole("group", { name: "Panels" }).getByRole("button")).toHaveCount(4);
  /** Only this card shows, and only its tab says so. */
  const expectOnly = async (shown: number | undefined) => {
    for (const [index, [tab, content]] of tabs.entries()) {
      await expect(tab).toHaveAttribute("aria-expanded", String(index === shown));
      await expect(content).toBeVisible({ visible: index === shown });
    }
  };
  await expectOnly(undefined);
  for (const [index, [tab]] of tabs.entries()) {
    await tab.click();
    await expectOnly(index);
    await page.waitForTimeout(500);
    await shot(page, testInfo, `tab-${index}`);
    // A node takes its place, and a tab takes the place of the node.
    await choose(page, "issue:43");
    await expectOnly(undefined);
    await tab.focus();
    await page.keyboard.press("Enter");
    await expect(inspector(page)).toHaveCount(0);
    await expectOnly(index);
  }
  // The second click on a tab closes it, and so does Escape.
  await settingsButton(page).click();
  await expectOnly(undefined);
  for (const [index, [tab]] of tabs.entries()) {
    await tab.click();
    await expectOnly(index);
    await page.keyboard.press("Escape");
    await expectOnly(undefined);
  }
});

test("only the toggle, the orchestrator and the tabs are above the canvas", async ({ page }, testInfo) => {
  await open(page);
  // The list of epics says which one it is.
  await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("width", "1px");
  await expect(page.locator(".canvas").getByText("example/app #42")).toHaveCount(0);
  await expect(page.locator(".canvas").getByText(/^(Done|In progress)$/)).toHaveCount(0);
  const view = page.getByRole("navigation", { name: "View" });
  // The agents in the list of epics have a link of that name, too, with their state after it.
  const orchestrator = page.getByRole("link", { name: "Orchestrator", exact: true });
  // A phone has no room for that button, and the chat of the toggle leads to the same place.
  if (isMobile(testInfo)) await expect(orchestrator).toHaveCount(0);
  const way = isMobile(testInfo) ? view.getByRole("link", { name: "Chat" }) : orchestrator;
  await expect(way).toBeInViewport({ ratio: 1 });
  const [button, toggle] = [await box(way), await box(view)];
  expect(Math.abs(button.y + button.height / 2 - toggle.y - toggle.height / 2)).toBeLessThan(2);
  if (isMobile(testInfo)) expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(44);
  await way.click();
  await expect(page).toHaveURL("/epics/example-app-42/chat/orchestrator");
});

const handle = (page: Page) => page.getByRole("separator", { name: "Resize the panel" });
const widthOf = async (page: Page) => (await box(inspector(page))).width;

test("a chat is wider than the overview, and both can be dragged and are remembered", async ({ page }, testInfo) => {
  await open(page);
  await choose(page, "issue:44");
  if (isMobile(testInfo)) {
    await expect(handle(page)).toBeHidden();
    return;
  }
  const expectBeside = async () => {
    await page.waitForTimeout(300);
    await settled(page);
    const node = await box(card(page, "issue:44"));
    expect(node.x + node.width).toBeLessThanOrEqual((await box(inspector(page))).x);
    const zoom = await box(page.locator(".canvas-zoom"));
    await expect.poll(async () => (await box(page.locator(".canvas-zoom"))).x + zoom.width).toBeLessThanOrEqual((await box(inspector(page))).x);
  };
  const overview = await widthOf(page);
  await chatButton(page).click();
  await expect(inspector(page)).toHaveAttribute("data-view", "chat");
  expect(await widthOf(page)).toBeGreaterThan(overview + 150);
  await expectBeside();
  await shot(page, testInfo, "node-chat-wide");

  const drag = async (by: number) => {
    const at = await box(handle(page));
    await page.mouse.move(at.x + 4, at.y + 80);
    await page.mouse.down();
    await page.mouse.move(at.x + 4 - by, at.y + 80, { steps: 5 });
    await page.mouse.up();
  };
  const before = await widthOf(page);
  await drag(90);
  expect(await widthOf(page)).toBeCloseTo(before + 90, 0);
  await expectBeside();
  // It never takes all of the page.
  await drag(2_000);
  const widest = await widthOf(page);
  expect(widest).toBeLessThanOrEqual((await box(page.getByTestId("stage"))).width - 300);
  await drag(-60);
  const chosen = await widthOf(page);
  expect(chosen).toBeCloseTo(widest - 60, 0);
  await page.reload();
  await appears(page, "issue:44");
  await expect.poll(() => widthOf(page)).toBeCloseTo(chosen, 0);
  await expectBeside();
  // The overview has its own width.
  await inspector(page).getByRole("button", { name: /^Back to/ }).click();
  expect(await widthOf(page)).toBeCloseTo(overview, 0);
  await handle(page).focus();
  await page.keyboard.press("ArrowLeft");
  expect(await widthOf(page)).toBeCloseTo(overview + 24, 0);
  await expect(handle(page)).toHaveAttribute("aria-valuenow", String(Math.round(overview + 24)));
  await handle(page).dblclick({ position: { x: 4, y: 80 } });
  expect(await widthOf(page)).toBeCloseTo(overview, 0);
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
});

test("a panel that is dragged leaves a view alone that the user has moved", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has a sheet");
  await open(page);
  await choose(page, "issue:44");
  await settled(page);
  const from = await ground(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 300, from.y, { steps: 6 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  const before = await settled(page);
  await handle(page).focus();
  for (let press = 0; press < 4; press += 1) await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(300);
  expect(await settled(page)).toEqual(before);
});

test("closing the settings by choosing a card moves the view no further than needed", async ({
  page,
}, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has no room for a card next to the settings");
  await page.setViewportSize({ width: 1100, height: 800 });
  await open(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settled(page);
  const before = await readView(page);
  await card(page, "phase:charter").click();
  await expect(inspector(page)).toBeVisible();
  expect(await settled(page)).toEqual(before);
});

test("the replay stays in reach next to the inspector of a narrow window", async ({
  page,
}, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has other panels");
  await page.setViewportSize({ width: 800, height: 700 });
  await open(page);
  await openPanel(page);
  await scrubber(page).fill("78");
  await choose(page, "acceptance:app");
  await expect(panel(page)).toBeHidden();
  await settled(page);
  await page.waitForTimeout(500);
  const [side, bar] = [await box(inspector(page)), await box(chip(page))];
  expect(bar.x).toBeGreaterThanOrEqual(0);
  expect(bar.x + bar.width).toBeLessThanOrEqual(side.x);
  await shot(page, testInfo, "canvas-narrow");
  await page.getByRole("button", { name: "Jump to live" }).click();
  await expect(chip(page)).toHaveCount(0);
  await expect(inspector(page)).toBeVisible();
  // There is no room for both, so the panel takes the place of the inspector.
  await openPanel(page);
  await expect(inspector(page)).toHaveCount(0);
  await page.getByRole("button", { name: "4x" }).click();
  await expect(page.getByRole("button", { name: "4x" })).toHaveAttribute("aria-pressed", "true");
});

test("g goes to the first node and G to the last, without those of a filter", async ({ page }) => {
  await open(page);
  const expectInSight = async (id: string) => {
    await expect(card(page, id)).toBeFocused();
    await settled(page);
    await expect(card(page, id)).toBeInViewport({ ratio: 1 });
  };
  // Close enough that not everything is in sight.
  await page.keyboard.press("0");
  await settled(page);
  await page.keyboard.press("Shift+G");
  await expectInSight("acceptance:app");
  await page.keyboard.press("g");
  await expectInSight("phase:charter");

  await openPanel(page);
  await panel(page).getByRole("button", { name: /^Passed/ }).click();
  await closePanel(page);
  const left = await page
    .locator("[data-node]:not(.is-faded)")
    .evaluateAll((all) => all.map((element) => (element as HTMLElement).dataset.node ?? ""));
  expect(left.length).toBeGreaterThan(1);
  expect(left).not.toContain("phase:charter");
  await page.getByTestId("stage").focus();
  await page.keyboard.press("g");
  await expectInSight(left[0] ?? "");
  await page.keyboard.press("Shift+G");
  await expectInSight(left.at(-1) ?? "");
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  await expect(card(page, left.at(-1) ?? "")).toBeFocused();
});

test("the keys leave text fields, dialogs and the shortcuts of the browser alone", async ({
  page,
}) => {
  await open(page);
  const before = await settled(page);
  const press = async () => {
    for (const key of ["j", "l", "g", "Shift+G", "f", "+", "0", "ArrowRight"]) {
      await page.keyboard.press(key);
    }
    expect(await settled(page)).toEqual(before);
    await expect(page.locator("[data-node]:focus")).toHaveCount(0);
  };
  // In the canvas itself, where the keys would work otherwise.
  for (const html of [
    "<input>",
    "<textarea></textarea>",
    "<select><option>One</option></select>",
    '<div contenteditable="true">Text</div>',
    '<div role="dialog"><button>In a dialog</button></div>',
  ]) {
    await page.getByTestId("stage").evaluate((stage, content) => {
      const holder = document.createElement("div");
      holder.id = "guest";
      holder.innerHTML = content;
      stage.append(holder);
      holder.querySelector<HTMLElement>("input, textarea, select, button, [contenteditable]")?.focus();
    }, html);
    expect(await page.evaluate(() => document.activeElement?.closest("#guest") !== null)).toBe(true);
    await press();
    await page.evaluate(() => document.querySelector("#guest")?.remove());
  }
  // A modal dialog also counts when the body has the focus.
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.textContent = "Modal";
    document.body.append(dialog);
    dialog.showModal();
    (document.activeElement as HTMLElement | null)?.blur();
  });
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await press();
  await page.evaluate(() => document.querySelector("dialog")?.remove());

  for (const modifier of ["Control", "Meta"]) {
    for (const key of ["j", "l", "g", "f"]) {
      await page.getByTestId("stage").dispatchEvent("keydown", {
        key,
        bubbles: true,
        ctrlKey: modifier === "Control",
        metaKey: modifier === "Meta",
      });
    }
    expect(await settled(page)).toEqual(before);
  }
  // And they work again.
  await page.keyboard.press("l");
  await expect.poll(async () => (await settled(page)).x).toBeCloseTo(before.x - 80, 0);
});

const linkTo = (id: string) => `${CANVAS}?node=${id}`;
/** The whole card is on the canvas, and not below the open inspector. */
async function expectInSight(page: Page, id: string, isPhone: boolean) {
  const [node, side] = [await box(card(page, id)), await box(inspector(page))];
  const stage = await box(page.getByTestId("stage"));
  expect(node.x).toBeGreaterThanOrEqual(stage.x);
  expect(node.y).toBeGreaterThanOrEqual(stage.y);
  if (isPhone) expect(node.y + node.height).toBeLessThanOrEqual(side.y);
  else expect(node.x + node.width).toBeLessThanOrEqual(side.x);
}
async function expectChosen(page: Page, id: string, testInfo: TestInfo) {
  await expect(card(page, id)).toHaveAttribute("aria-expanded", "true");
  await expect(inspector(page)).toHaveAttribute("data-about", id);
  await appears(page, id);
  await page.waitForTimeout(600);
  await settled(page);
  await expectInSight(page, id, isMobile(testInfo));
}

test("a link to a node opens it in the first view", async ({ page }, testInfo) => {
  // Every place of the canvas that anybody could have seen.
  await page.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { seen });
    const look = () => {
      const plane = document.querySelector<HTMLElement>(".canvas-world");
      if (plane && plane.style.visibility === "visible") seen.add(plane.style.transform);
      requestAnimationFrame(look);
    };
    look();
  });
  for (const id of ["acceptance:app", "issue:43"]) {
    await page.goto(linkTo(id));
    await expectChosen(page, id, testInfo);
    expect(await page.evaluate(() => (Reflect.get(window, "seen") as Set<string>).size)).toBe(1);
    await expect(page).toHaveURL(linkTo(id));
  }
  await shot(page, testInfo, "canvas-linked");
  await page.reload();
  await expectChosen(page, "issue:43", testInfo);
});

test("after a linked card is closed, new events leave the view alone", async ({ page }) => {
  const live = await serveLive(page, 35);
  await page.goto(linkTo("issue:43"));
  // The inspector is there a frame before the first view of the canvas.
  await appears(page, "issue:43");
  await settled(page);
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  const before = await settled(page);
  // These bring new nodes, so the layout grows.
  await live.grow(76);
  await expect(card(page, "deploy:app")).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(await settled(page)).toEqual(before);
});

test("after the keyboard left a linked card, new events leave the view alone", async ({ page }) => {
  const live = await serveLive(page, 35);
  for (const key of ["g", "Tab"]) {
    live.reset(35);
    await page.goto(linkTo("issue:43"));
    await appears(page, "issue:43");
    await settled(page);
    await page.getByTestId("stage").focus();
    await page.keyboard.press(key);
    await expect(card(page, "phase:charter")).toBeFocused();
    const before = await settled(page);
    await live.grow(76);
    await expect(card(page, "deploy:app")).toHaveCount(1);
    await page.waitForTimeout(300);
    expect(await settled(page)).toEqual(before);
  }
});

test("a card that is moved with Alt stays in sight, although a link chose another one", async ({
  page,
}, testInfo) => {
  await page.goto(linkTo("acceptance:app"));
  await expectChosen(page, "acceptance:app", testInfo);
  await page.keyboard.press("g");
  await expect(card(page, "phase:charter")).toBeFocused();
  await settled(page);
  // Beyond the bounds and back in, which changes them although the card is in sight already.
  for (const key of ["Alt+ArrowUp", "Alt+ArrowUp", "Alt+ArrowDown"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(700);
    await settled(page);
    await expectInSight(page, "phase:charter", isMobile(testInfo));
  }
});

test("a move with Alt that needs no other view leaves the view alone", async ({ page }) => {
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(700);
    await settled(page);
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(linkTo("acceptance:app"));
  await appears(page, "acceptance:app");
  await settled(page);
  await card(page, "deploy:app").focus();
  for (let press = 0; press < 3; press += 1) await page.keyboard.press("Alt+ArrowUp");
  // Another layout and back brings the chosen card into sight, with the focus still on this one.
  await resize(390);
  await resize(1280);
  await expect(card(page, "deploy:app")).toBeFocused();
  await expectInSight(page, "acceptance:app", false);
  await expectInSight(page, "deploy:app", false);
  const before = await readView(page);
  // Further beyond the bounds, so they grow.
  await page.keyboard.press("Alt+ArrowUp");
  await page.waitForTimeout(700);
  expect(await settled(page)).toEqual(before);
});

test("an address with two slashes at its start still leads to its card", async ({
  page,
  baseURL,
}) => {
  await page.goto(`${baseURL}/${CANVAS}`);
  await appears(page, "phase:charter");
  await settled(page);
  await choose(page, "issue:43");
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:43");
  await expect(page).toHaveURL(linkTo("issue:43"));
});

test("a link to a node that nobody knows is ignored", async ({ page }) => {
  for (const id of ["issue:999", "constructor", ""]) {
    await page.goto(linkTo(id));
    await appears(page, "phase:charter");
    await settled(page);
    await expect(inspector(page)).toHaveCount(0);
    await expect(page.locator('[data-node][aria-expanded="true"]')).toHaveCount(0);
  }
});

test("a card that its link came too early for can still be chosen", async ({ page }) => {
  const live = await serveLive(page, 35);
  for (const how of ["click", "Enter"]) {
    live.reset(35);
    await page.goto(linkTo("deploy:app"));
    await appears(page, "phase:charter");
    await settled(page);
    await live.grow(76);
    // The link itself stays ignored.
    await expect(card(page, "deploy:app")).toHaveAttribute("aria-expanded", "false");
    await settled(page);
    await expect(inspector(page)).toHaveCount(0);
    // The live jobs opened, and next to them not everything is in sight.
    await page.getByRole("button", { name: "Fit to screen" }).click();
    await settled(page);
    if (how === "click") await card(page, "deploy:app").click();
    else await choose(page, "deploy:app");
    await expect(card(page, "deploy:app")).toHaveAttribute("aria-expanded", "true");
    await expect(inspector(page)).toHaveAttribute("data-about", "deploy:app");
    await expect(page).toHaveURL(linkTo("deploy:app"));
  }
});

test("the address follows the choice, and back and forward follow the address", async ({
  page,
}, testInfo) => {
  await page.goto(`${CANVAS}?from=mail`);
  await appears(page, "phase:charter");
  await settled(page);
  const entries = await page.evaluate(() => history.length);
  await choose(page, "issue:43");
  await expect(page).toHaveURL(`${CANVAS}?from=mail&node=issue:43`);
  await choose(page, "issue:44");
  await expect(page).toHaveURL(`${CANVAS}?from=mail&node=issue:44`);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(`${CANVAS}?from=mail`);
  // Looking around is not a way that anybody wants to go back.
  expect(await page.evaluate(() => history.length)).toBe(entries);

  await choose(page, "issue:43");
  await page.getByRole("link", { name: "Graph", exact: true }).click();
  await expect(page).toHaveURL(CANVAS);
  await expect(inspector(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(`${CANVAS}?from=mail&node=issue:43`);
  await expectChosen(page, "issue:43", testInfo);
  await page.goForward();
  await expect(inspector(page)).toHaveCount(0);

  // Another page has an address of its own.
  await page.goBack();
  await expect(inspector(page)).toBeVisible();
  await page.getByRole("button", { name: "More views" }).click();
  await page.getByRole("menuitem", { name: "Summary" }).click();
  await expect(page).toHaveURL("/epics/example-app-42/summary");
  await page.goBack();
  await expectChosen(page, "issue:43", testInfo);
});

const jobs = (page: Page) => page.getByRole("complementary", { name: "Live jobs" });
const jobsButton = (page: Page) => page.getByRole("button", { name: /^Jobs/ });
const jobOf = (page: Page, id: string) => jobs(page).locator(`[data-job="${id}"]`);
const jobIds = (page: Page) =>
  jobs(page)
    .locator("[data-job]")
    .evaluateAll((all) => all.map((row) => (row as HTMLElement).dataset.job));
/** A phone never opens them by itself. */
async function openJobs(page: Page) {
  if ((await jobsButton(page).getAttribute("aria-expanded")) === "false") {
    await jobsButton(page).click();
  }
  await expect(jobs(page)).toBeVisible();
}
/** What the host said last, at a time of its own clock. */
const serveWorld = (page: Page, change: Partial<WorldSnapshot>) =>
  patchJson<WorldSnapshot>(page, "/api/world", (body) => ({ ...body, ...change }));
const storedSettings = async (page: Page) =>
  JSON.parse((await page.evaluate(() => localStorage.getItem("kaiba:canvas:settings"))) ?? "{}");

test("the live jobs say who works on what, and since when", async ({ page }, testInfo) => {
  await serveLive(page, 36);
  // Some 50 seconds before the next minute of both times below, as a busy machine takes a while.
  await serveWorld(page, { ts: "2026-01-05T11:30:10.000Z" });
  await open(page);
  await expect(jobsButton(page)).toHaveAccessibleName("Jobs: 3 active");
  // Work is going on, and there is room for it.
  await expect(jobs(page)).toBeVisible({ visible: !isMobile(testInfo) });
  await openJobs(page);
  expect(await jobIds(page)).toEqual(["issue:44", "issue:45", "phase:execution"]);
  const waiting = jobOf(page, "issue:45");
  await expect(waiting).toContainText("#45");
  await expect(waiting).toContainText("Show the sync state");
  await expect(waiting.getByLabel("Waiting", { exact: true })).toBeVisible();
  await expect(waiting).toContainText("PR #52 opened");
  await expect(waiting).toContainText("36m");
  // Two lines each. The rest is in the overview.
  await expect(waiting).not.toContainText("example/builder-2");
  for (const id of await jobIds(page)) expect((await box(jobOf(page, id as string))).height).toBeLessThan(56);
  await expectNoOverflow(page);
  await page.waitForTimeout(600);
  await shot(page, testInfo, "jobs");
});

test("without work the live jobs stay closed and say so", async ({ page }) => {
  await open(page);
  await expect(jobs(page)).toBeHidden();
  await expect(jobsButton(page)).toHaveAccessibleName("Jobs: none active");
  await openJobs(page);
  await expect(jobs(page)).toContainText("No agent is working");
  await jobs(page).getByRole("button", { name: "Close the live jobs" }).focus();
  await page.keyboard.press("Enter");
  await expect(jobs(page)).toBeHidden();
  await expect(jobsButton(page)).toBeFocused();
});

test("a job opens its card, and the inspector takes the place of the jobs", async ({
  page,
}, testInfo) => {
  await serveLive(page, 36);
  await open(page);
  await openJobs(page);
  await jobOf(page, "issue:45").focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:45");
  await expect(inspector(page)).toBeFocused();
  await expect(page).toHaveURL(linkTo("issue:45"));
  await expect(jobs(page)).toBeHidden();
  await expect(jobsButton(page)).toHaveAttribute("aria-expanded", "false");
  await page.waitForTimeout(600);
  await settled(page);
  await expectInSight(page, "issue:45", isMobile(testInfo));
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  await expect(card(page, "issue:45")).toBeFocused();
  if (isMobile(testInfo)) {
    await expect(jobs(page)).toBeHidden();
    return;
  }
  // They were open before, and come back.
  await expect(jobs(page)).toBeVisible();
  await jobOf(page, "issue:44").click();
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:44");
  // The button of a panel that the inspector covers brings the panel back.
  await jobsButton(page).click();
  await expect(inspector(page)).toHaveCount(0);
  await expect(jobs(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(jobs(page)).toBeHidden();
});

test("a focused job keeps the focus when events arrive", async ({ page }) => {
  const live = await serveLive(page, 35);
  await open(page);
  await openJobs(page);
  const row = jobOf(page, "issue:45");
  await row.focus();
  const element = await row.elementHandle();
  await expect(row).toContainText("Reading the issue");
  await live.grow(39);
  await expect(row).toContainText("Round 1 started");
  await expect(row.getByLabel("Waiting", { exact: true })).toBeVisible();
  await expect(row).toBeFocused();
  expect(await element?.evaluate((node) => node.isConnected)).toBe(true);
  // Other jobs come and go around it.
  await live.rewrite(38);
  await expect(row).toContainText("Checks passed on #52");
  await expect(row).toBeFocused();
});

test("a replay shows the jobs of its moment", async ({ page }, testInfo) => {
  await open(page);
  await scrub(page, 36);
  await openJobs(page);
  expect(await jobIds(page)).toEqual(["issue:44", "issue:45", "phase:execution"]);
  // Against the time of the event, and not of today.
  await expect(jobOf(page, "issue:44")).toContainText("27m");
  await expect(jobOf(page, "issue:45")).toContainText("26m");
  await page.waitForTimeout(600);
  await shot(page, testInfo, "jobs-replay");
  await scrub(page, 0);
  await openJobs(page);
  await expect(jobs(page)).toContainText("No agent is working at this moment");
});

test("the page remembers whether the jobs were open, but not on a phone", async ({
  page,
}, testInfo) => {
  await serveLive(page, 36);
  await open(page);
  if (isMobile(testInfo)) {
    await jobsButton(page).click();
    await expect(jobs(page)).toBeVisible();
    expect(await storedSettings(page)).toEqual({});
    await page.reload();
    await appears(page, "phase:charter");
    await expect(jobs(page)).toBeHidden();
    return;
  }
  await expect(jobs(page)).toBeVisible();
  await jobsButton(page).click();
  await expect(jobs(page)).toBeHidden();
  expect((await storedSettings(page)).tab).toBeNull();
  await page.reload();
  await appears(page, "phase:charter");
  await expect(jobs(page)).toBeHidden();
  await jobsButton(page).click();
  await expect(jobs(page)).toBeVisible();
  // Another tab takes its place, also after a reload.
  await openPanel(page);
  await expect(jobs(page)).toBeHidden();
  expect((await storedSettings(page)).tab).toBe("settings");
  await page.reload();
  await appears(page, "phase:charter");
  await expect(panel(page)).toBeVisible();
  await jobsButton(page).click();
  // A phone starts over.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(jobs(page)).toBeHidden();
  expect((await storedSettings(page)).tab).toBe("jobs");
});

test("the view makes room for the jobs, until the user takes over", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has a sheet");
  await serveLive(page, 36);
  await open(page);
  await page.waitForTimeout(600);
  const expectFree = async () => {
    const side = await box(jobs(page));
    const rights = await page
      .locator("[data-node]")
      .evaluateAll((all) => all.map((node) => node.getBoundingClientRect().right));
    expect(Math.max(...rights)).toBeLessThanOrEqual(side.x);
  };
  await expectFree();
  const narrow = await readView(page);
  await jobsButton(page).click();
  await expect.poll(async () => (await settled(page)).zoom).toBeGreaterThan(narrow.zoom * 1.1);
  await jobsButton(page).click();
  await expect.poll(async () => (await settled(page)).zoom).toBeCloseTo(narrow.zoom, 3);
  await expectFree();
  // The panel hangs below its button, which does not move, and ends above the zoom.
  const [button, side, zoom] = [
    await box(jobsButton(page)),
    await box(jobs(page)),
    await box(page.locator(".canvas-zoom")),
  ];
  expect(side.y).toBeGreaterThanOrEqual(button.y + button.height);
  expect(side.y + side.height).toBeLessThanOrEqual(zoom.y);
  // Choosing a card in sight moves nothing, and neither does closing it.
  await card(page, "phase:discovery").click();
  await expect(inspector(page)).toBeVisible();
  await page.waitForTimeout(500);
  const chosen = await settled(page);
  expect(chosen).toEqual(await readView(page));
  await page.keyboard.press("Escape");
  await expect(jobs(page)).toBeVisible();
  expect(await settled(page)).toEqual(chosen);
  await jobsButton(page).click();
  await page.waitForTimeout(300);
  expect(await settled(page)).toEqual(chosen);
  await page.getByRole("button", { name: "Fit to screen" }).click();
  await jobsButton(page).click();
  await page.waitForTimeout(600);
  await settled(page);
  await expectFree();
});

test("a card chosen while the view still follows moves it no further than needed", async ({
  page,
}, testInfo) => {
  test.skip(isMobile(testInfo), "a phone starts without the jobs");
  await serveLive(page, 36);
  const before = await open(page);
  await expect(jobs(page)).toBeVisible();
  await card(page, "phase:discovery").click();
  await expect(inspector(page)).toBeVisible();
  await page.waitForTimeout(500);
  expect(await settled(page)).toEqual(before);
});

test("the jobs of a phone are a sheet above the buttons", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo), "a wide screen has a panel");
  await serveLive(page, 36);
  for (const [width, height] of [
    [390, 844],
    [390, 600],
    [320, 520],
  ] as const) {
    await page.setViewportSize({ width, height });
    await open(page);
    await jobsButton(page).click();
    await expect(jobs(page)).toBeVisible();
    await page.waitForTimeout(600);
    await settled(page);
    const [stage, sheet, button] = [
      await box(page.getByTestId("stage")),
      await box(jobs(page)),
      await box(jobsButton(page)),
    ];
    expect(sheet.x).toBeGreaterThanOrEqual(0);
    expect(sheet.x + sheet.width).toBeLessThanOrEqual(width);
    expect(sheet.y).toBeGreaterThan(stage.y + 60);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(button.y);
    expect(button.height).toBeGreaterThanOrEqual(44);
    for (const control of await jobs(page).getByRole("button").all()) {
      expect((await box(control)).height).toBeGreaterThanOrEqual(43.5);
    }
    await expectNoOverflow(page);
    // The settings and the sheet are never open together.
    await settingsButton(page).click();
    await expect(jobs(page)).toBeHidden();
    await jobsButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(panel(page)).toBeHidden();
    await expect(jobs(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(jobs(page)).toBeHidden();
    await expect(jobsButton(page)).toBeFocused();
    await jobsButton(page).click();
    await jobOf(page, "issue:44").click();
    await expect(inspector(page)).toHaveAttribute("data-about", "issue:44");
    await page.keyboard.press("Escape");
    await expect(inspector(page)).toHaveCount(0);
    await expect(jobs(page)).toBeHidden();
  }
});

const pulseInto = (page: Page) => page.locator('[data-edge="issue:43->issue:45"] .edge-pulse');

test("an edge flows into a waiting node for as long as its agent works", async ({ page }) => {
  // The PR stays open after the thread is done.
  const live = await serveLive(page, 36, ({ seq }) => {
    const done = { nodes: { "issue:45": { thread: { status: "completed" } } } };
    return seq === 37 ? { patch: done } : {};
  });
  await open(page);
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "waiting");
  await expect(pulseInto(page)).toHaveCSS("animation-name", "canvas-flow");
  await live.grow(37);
  await expect(pulseInto(page)).toHaveCount(0);
  await expect(card(page, "issue:45")).toHaveAttribute("data-status", "waiting");
  await expect(page.locator('[data-edge="issue:43->issue:45"]')).toHaveAttribute(
    "data-tone",
    "done",
  );
});

test("the edge of a waiting node stays still without animations", async ({ page }) => {
  await serveLive(page, 36);
  await open(page);
  await expect(pulseInto(page)).toHaveCSS("animation-name", "canvas-flow");
  await openPanel(page);
  await page.getByRole("switch", { name: "Animations" }).click();
  await expect(pulseInto(page)).toHaveCSS("display", "none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await appears(page, "phase:charter");
  await expect(pulseInto(page)).toHaveCSS("display", "none");
});

const alerts = (page: Page) => page.getByRole("complementary", { name: "Alerts" });
const alertsButton = (page: Page) => page.getByRole("button", { name: /^(Alerts:|No alerts)/ });
const alertOf = (page: Page, id: string) => alerts(page).locator(`[data-alert="${id}"]`);
const alertIds = (page: Page) =>
  alerts(page)
    .locator("[data-alert]")
    .evaluateAll((all) => all.map((row) => (row as HTMLElement).dataset.alert));
const news = (page: Page) => page.getByTestId("alert-news");
async function openAlerts(page: Page) {
  if ((await alertsButton(page).getAttribute("aria-expanded")) === "false") {
    await alertsButton(page).click();
  }
  await expect(alerts(page)).toBeVisible();
}
const ringOf = (page: Page) =>
  alertsButton(page).evaluate((button) => getComputedStyle(button, "::after").animationName);
const dismissed = (page: Page) =>
  page.evaluate(() => localStorage.getItem("kaiba:alerts:dismissed"));

const DISK: Hazard = {
  v: 1,
  hazard_id: "ad74758d-e9c2-5431-b3dd-28daa9d7a79d",
  epic_id: "example-app-42",
  ts: "2026-01-05T10:03:04.192Z",
  category: "disk-pressure",
  severity: "critical",
  status: "open",
  node: "issue:43",
  summary: "Temp disk is 91% full",
  evidence: {},
  mitigation: null,
};
const DISK_ID = `epic:example-app-42:${DISK.hazard_id}`;
const QUOTA_ID = "host:quota:example-large";
/** A /tmp of 100 GiB. Leases for temp databases may fill it up to 80 %. */
const tmpAt = (percent: number): NonNullable<WorldSnapshot["tmp"]> => ({
  total_bytes: 100 * 1024 ** 3,
  used_bytes: percent * 1024 ** 3,
  used_percent: percent,
  limit_bytes: 80 * 1024 ** 3,
  reserved_bytes: 0,
});
/**
 * The world of the fixture, a bit later each time, because an older snapshot is ignored. Nobody waits in it,
 * as a wait becomes an alert with time.
 */
async function worldAfter(page: Page, minutes: number, change: Partial<WorldSnapshot> = {}) {
  const base = (await (await page.request.get("/api/world")).json()) as WorldSnapshot;
  const ts = new Date(Date.parse(base.ts) + minutes * 60_000).toISOString();
  return { ...base, ts, waits: [], ...change };
}

test("open hazards and troubles of the host are alerts", async ({ page }, testInfo) => {
  const live = await serveLive(page, 16);
  live.setHazards([DISK]);
  await open(page);
  // Nothing opens by itself, and what was there at load is not read out.
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 2, highest critical");
  await expect(alerts(page)).toBeHidden();
  await expect(news(page)).toHaveText("");
  await expect.poll(() => ringOf(page)).toBe("alert-ring");
  await openAlerts(page);
  await expect.poll(() => ringOf(page)).toBe("none");
  expect(await alertIds(page)).toEqual([DISK_ID, QUOTA_ID]);
  const hazard = alertOf(page, DISK_ID);
  await expect(hazard).toContainText("Temp disk is 91% full");
  await expect(hazard).toContainText("Disk pressure");
  await expect(hazard).toContainText("Critical · Epic · 1 hour ago");
  const quota = alertOf(page, QUOTA_ID);
  await expect(quota).toContainText("example-large");
  await expect(quota).toContainText(/Back in 4h 1\dm · Usage limit reached/);
  await expect(quota).toContainText("Warning · Host · Now");
  await expectNoOverflow(page);
  await page.waitForTimeout(600);
  await shot(page, testInfo, "alerts");

  await hazard.getByRole("button", { name: "Show #43 Add a transactional note store" }).focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toHaveAttribute("data-about", "issue:43");
  await expect(inspector(page)).toBeFocused();
  await expect(alerts(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  if (isMobile(testInfo)) await expect(alerts(page)).toBeHidden();
  else await expect(alerts(page)).toBeVisible();
  await openAlerts(page);
  await alerts(page).getByRole("button", { name: "Close the alerts" }).focus();
  await page.keyboard.press("Escape");
  await expect(alerts(page)).toBeHidden();
  await expect(alertsButton(page)).toBeFocused();
});

test("a dismissed alert stays away until its trouble changes or comes back", async ({ page }) => {
  const live = await serveLive(page, 16);
  live.setHazards([DISK]);
  await open(page);
  await openAlerts(page);
  await alertOf(page, DISK_ID).getByRole("button", { name: /^Dismiss/ }).focus();
  await page.keyboard.press("Enter");
  await expect(alertOf(page, DISK_ID)).toHaveCount(0);
  await expect(alertOf(page, QUOTA_ID).getByRole("button", { name: /^Dismiss/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(alerts(page)).toContainText("No alerts");
  await expect(alerts(page)).toBeFocused();
  await expect(alertsButton(page)).toHaveAccessibleName("No alerts");
  await page.reload();
  await appears(page, "phase:charter");
  // The world arrived too, or the dismissal would only wait for it.
  await openAlerts(page);
  await live.world(await worldAfter(page, 1));
  await page.waitForTimeout(300);
  await expect(alertsButton(page)).toHaveAccessibleName("No alerts");

  // The same trouble in other words is another one.
  live.setHazards([{ ...DISK, summary: "Temp disk is 97% full" }]);
  await live.rewrite(16);
  await expect(alertOf(page, DISK_ID)).toContainText("97%");
  await expect(news(page)).toHaveText("New alert: Temp disk is 97% full");

  // An unknown host forgets nothing. A pool that is back does.
  const [quota, ...others] = (await worldAfter(page, 2)).quota;
  if (!quota) throw new Error("no quota in the fixture");
  await live.world(await worldAfter(page, 2, { tmp: null, postgres: "unknown" }));
  await page.waitForTimeout(200);
  await expect(alertOf(page, QUOTA_ID)).toHaveCount(0);
  const back = { ...quota, state: "recovered" as const };
  await live.world(await worldAfter(page, 3, { quota: [back, ...others] }));
  // Nothing is left, as the hazard in its first words is over too.
  await expect.poll(() => dismissed(page)).toBeNull();
  await live.world(await worldAfter(page, 4));
  await expect(alertOf(page, QUOTA_ID)).toHaveCount(1);
});

test("a dismissed alert about /tmp stays away after a reload just below the limit", async ({
  page,
}) => {
  const live = await serveLive(page, 36);
  await serveWorld(page, { tmp: tmpAt(81) });
  await open(page);
  await openAlerts(page);
  await alertOf(page, "host:tmp").getByRole("button", { name: /^Dismiss/ }).click();
  await expect(alertOf(page, "host:tmp")).toHaveCount(0);
  await serveWorld(page, { tmp: tmpAt(78) });
  await page.reload();
  await appears(page, "phase:charter");
  // The quota says that the world arrived.
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 1, warning");
  await live.world(await worldAfter(page, 1, { tmp: tmpAt(80), postgres: "rejecting" }));
  await expect(news(page)).toHaveText("New alert: Postgres rejects connections");
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 2, highest warning");
  // Enough space is the end of it, so the next time is a new one.
  await live.world(await worldAfter(page, 2, { tmp: tmpAt(60) }));
  await expect.poll(() => dismissed(page)).toBeNull();
  await live.world(await worldAfter(page, 3, { tmp: tmpAt(80) }));
  await expect(news(page)).toHaveText("New alert: Temp space is almost full");
});

test("a dismissed alert that changed and changed back shows again", async ({ page }) => {
  const live = await serveLive(page, 36);
  await serveWorld(page, { postgres: "no-response", quota: [] });
  await open(page);
  await openAlerts(page);
  await alertOf(page, "host:postgres").getByRole("button", { name: /^Dismiss/ }).click();
  await expect(alerts(page)).toContainText("No alerts");
  await live.world(await worldAfter(page, 1, { postgres: "rejecting", quota: [] }));
  await expect(alertOf(page, "host:postgres")).toContainText("Postgres rejects connections");
  await live.world(await worldAfter(page, 2, { postgres: "no-response", quota: [] }));
  await expect(alertOf(page, "host:postgres")).toContainText("Postgres is down");
  await expect(news(page)).toHaveText("New alert: Postgres is down");
});

test("a tab that is behind does not forget what another tab dismissed", async ({ page }) => {
  const live = await serveLive(page, 36);
  await serveWorld(page, { postgres: "no-response" });
  await open(page);
  await openAlerts(page);
  await expect(alertOf(page, "host:postgres")).toContainText("Postgres is down");
  // The other tab has the next snapshot already.
  await page.evaluate(() =>
    localStorage.setItem("kaiba:alerts:dismissed", '{"host:postgres":"rejecting"}'),
  );
  await alertOf(page, QUOTA_ID).getByRole("button", { name: /^Dismiss/ }).click();
  await expect.poll(() => dismissed(page)).toContain(QUOTA_ID);
  // The clock of the page ticks, which is no news about the host.
  await page.waitForTimeout(1_200);
  expect(await dismissed(page)).toContain('"host:postgres":"rejecting"');
  await live.world(await worldAfter(page, 1, { postgres: "rejecting" }));
  await expect(alertsButton(page)).toHaveAccessibleName("No alerts");
});

test("two alerts with the same words are both read out, and each only once", async ({ page }) => {
  const live = await serveLive(page, 16);
  live.setHazards([]);
  await open(page);
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 1, warning");
  // A screen reader reads what is added to the region.
  await news(page).evaluate((region) => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver((changes) => {
      if (changes.some(({ type, addedNodes }) => type !== "childList" || addedNodes.length > 0)) {
        said.push(region.textContent ?? "");
      }
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
  const said = () => page.evaluate(() => Reflect.get(window, "said") as string[]);
  const text = "New alert: Temp disk is 91% full";
  live.setHazards([DISK]);
  await live.rewrite(16);
  await expect.poll(said).toEqual([text]);
  live.setHazards([DISK, { ...DISK, hazard_id: "b", node: "phase:execution" }]);
  await live.rewrite(16);
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 3, highest critical");
  await expect.poll(said).toEqual([text, text]);
  // Nothing is said again when the clock of the page ticks.
  await page.waitForTimeout(1_200);
  expect(await said()).toEqual([text, text]);
});

test("a tab forgets only what it knew, and not what another tab just dismissed", async ({
  page,
}) => {
  const live = await serveLive(page, 36);
  const tmp = tmpAt(68);
  await serveWorld(page, { tmp });
  await open(page);
  await openAlerts(page);
  await alertOf(page, QUOTA_ID).getByRole("button", { name: /^Dismiss/ }).click();
  await expect.poll(() => dismissed(page)).toContain(QUOTA_ID);
  // The other tab was open at 71 %, so there the alert still stood.
  await page.evaluate(() => {
    const key = "kaiba:alerts:dismissed";
    const all = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...all, "host:tmp": "warning" }));
  });
  await live.world(await worldAfter(page, 1, { tmp, quota: [] }));
  await expect.poll(() => dismissed(page)).toBe('{"host:tmp":"warning"}');
  await live.world(await worldAfter(page, 2, { tmp: tmpAt(72), quota: [] }));
  await page.waitForTimeout(300);
  await expect(alertsButton(page)).toHaveAccessibleName("No alerts");
});

test("a replay shows the hazards of its moment, and the host as it is now", async ({
  page,
}, testInfo) => {
  await open(page);
  await scrub(page, 16);
  await openAlerts(page);
  expect(await alertIds(page)).toEqual([DISK_ID, QUOTA_ID]);
  await expect(alerts(page)).toContainText("Hazards of the epic as of event 16");
  await expect(alertOf(page, DISK_ID)).toContainText("Critical · Epic · Event 16");
  await expect(alertOf(page, QUOTA_ID)).toContainText("Host · Now");
  // The past is no news.
  await expect(news(page)).toHaveText("");
  await page.waitForTimeout(600);
  await shot(page, testInfo, "alerts-replay");
  await page.getByRole("button", { name: "Jump to live" }).click();
  await expect(alertOf(page, DISK_ID)).toHaveCount(0);
  await expect(alerts(page)).not.toContainText("as of event");
  await expect(news(page)).toHaveText("");
});

test("a new alert is read out and never takes the focus", async ({ page }, testInfo) => {
  const live = await serveLive(page, 36);
  await open(page);
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 1, warning");
  await card(page, "phase:charter").focus();
  await live.world(await worldAfter(page, 1, { postgres: "no-response" }));
  await expect(news(page)).toHaveText("New alert: Postgres is down");
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 2, highest critical");
  await expect(alerts(page)).toBeHidden();
  await expect(card(page, "phase:charter")).toBeFocused();
  // Nobody knows for a moment, which is no end and no new beginning.
  await live.world(await worldAfter(page, 2, { postgres: "unknown" }));
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 1, warning");
  await expect(news(page)).toHaveText("New alert: Postgres is down");
  await live.world(await worldAfter(page, 3));
  await expect(news(page)).toHaveText("");
  await live.world(await worldAfter(page, 4, { postgres: "no-response" }));
  await expect(news(page)).toHaveText("New alert: Postgres is down");
  // A dismiss button in use stays where it is.
  await openAlerts(page);
  const button = alertOf(page, QUOTA_ID).getByRole("button", { name: /^Dismiss/ });
  await button.focus();
  const element = await button.elementHandle();
  await live.world(
    await worldAfter(page, 5, {
      postgres: "no-response",
      tmp: tmpAt(96),
    }),
  );
  await expect(alertOf(page, "host:tmp")).toContainText("96% used");
  await expect(button).toBeFocused();
  expect(await element?.evaluate((node) => node.isConnected)).toBe(true);
  await page.waitForTimeout(300);
  await shot(page, testInfo, "alerts-three");
});

test("the ring of the alerts stays still without animations", async ({ page }) => {
  await open(page);
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 1, warning");
  await expect.poll(() => ringOf(page)).toBe("alert-ring");
  await openPanel(page);
  await page.getByRole("switch", { name: "Animations" }).click();
  await expect.poll(() => ringOf(page)).toBe("none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await appears(page, "phase:charter");
  await expect(alertsButton(page)).toHaveAccessibleName("Alerts: 1, warning");
  expect(await ringOf(page)).toBe("none");
});

test("the alerts take the place of the jobs, and a phone starts over", async ({ page }) => {
  await serveLive(page, 36);
  await open(page);
  await openJobs(page);
  await openAlerts(page);
  await expect(jobs(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(alerts(page)).toBeHidden();
  await expect(jobs(page)).toBeHidden();
  await openAlerts(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  await openAlerts(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(alerts(page)).toBeHidden();
  await expect(jobs(page)).toBeHidden();
});

test("the alerts of a phone fit, and can be hit with a thumb", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo), "a wide screen has a panel");
  const live = await serveLive(page, 16);
  live.setHazards([DISK, { ...DISK, hazard_id: "b", summary: "word ".repeat(60) + "x".repeat(90) }]);
  for (const [width, height] of [
    [390, 844],
    [390, 600],
    [320, 520],
  ] as const) {
    await page.setViewportSize({ width, height });
    await open(page);
    await openAlerts(page);
    await page.waitForTimeout(600);
    await expectNoOverflow(page);
    const [sheet, button] = [await box(alerts(page)), await box(alertsButton(page))];
    expect(sheet.x).toBeGreaterThanOrEqual(0);
    expect(sheet.x + sheet.width).toBeLessThanOrEqual(width);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(button.y);
    expect(await alerts(page).evaluate((all) => all.scrollWidth - all.clientWidth)).toBe(0);
    for (const control of await alerts(page).getByRole("button").all()) {
      expect((await box(control)).height).toBeGreaterThanOrEqual(43.5);
    }
    // The buttons at the bottom do not touch.
    const [last, zoom] = [button.x + button.width, await box(page.locator(".canvas-zoom"))];
    expect(last).toBeLessThan(zoom.x);
    await shot(page, testInfo, `alerts-${width}x${height}`);
  }
});

test("the buttons never cover the chosen card of a narrow window", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "a phone has them at the bottom");
  // Twelve views, each one at rest, take a busy machine a while.
  test.slow();
  for (const width of [768, 900, 1010]) {
    await page.setViewportSize({ width, height: 700 });
    await open(page);
    for (const seq of [undefined, 78]) {
      if (seq !== undefined) await scrub(page, seq);
      for (const id of ["phase:charter", "acceptance:app"]) {
        await choose(page, id);
        await page.waitForTimeout(600);
        await settled(page);
        const [node, tabs, toggle, side] = [
          await box(card(page, id)),
          await box(page.getByRole("group", { name: "Panels" })),
          await box(page.getByRole("navigation", { name: "View" })),
          await box(inspector(page)),
        ];
        const isApart = (a: typeof node, b: typeof node) =>
          a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
        for (const other of [tabs, toggle, side]) expect(isApart(node, other)).toBe(true);
        for (const other of [toggle, side]) expect(isApart(tabs, other)).toBe(true);
        if (seq !== undefined) {
          for (const other of [node, tabs, toggle, side]) expect(isApart(await box(chip(page)), other)).toBe(true);
        }
      }
    }
    await shot(page, testInfo, `canvas-buttons-${width}`);
    await page.keyboard.press("Escape");
  }
});

test.describe("without the stream", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });

  test("the alerts of the host say from when they are", async ({ page }) => {
    await page.route("**/api/stream", (route) => route.fulfill({ status: 502 }));
    await open(page);
    await openAlerts(page);
    await expect(alertOf(page, QUOTA_ID)).toContainText(/Host · As of \d\d:\d\d:\d\d/);
  });
});
