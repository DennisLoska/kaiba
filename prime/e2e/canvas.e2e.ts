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

const orientation = (page: Page, name: "Horizontal" | "Vertical") =>
  page
    .getByRole("group", { name: "Orientation" })
    .getByRole("button", { name, exact: true });

test("the lanes run to the right or down, in both layouts", async ({ page }, testInfo) => {
  await open(page);
  const lanes = () =>
    page.locator("[data-lane]").evaluateAll((all) =>
      all.map((element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { left, top, right, bottom };
      }),
    );
  const expectRows = async () => {
    const all = await lanes();
    expect(all).toHaveLength(9);
    for (const [index, lane] of all.slice(1).entries()) {
      expect(lane.top).toBeGreaterThan(all[index]?.bottom ?? 0);
      expect(lane.left).toBeCloseTo(all[index]?.left ?? 0, 0);
    }
  };
  const expectColumns = async () => {
    const all = await lanes();
    for (const [index, lane] of all.slice(1).entries()) {
      expect(lane.left).toBeGreaterThan(all[index]?.right ?? 0);
      expect(lane.top).toBeCloseTo(all[index]?.top ?? 0, 0);
    }
  };
  const start = isMobile(testInfo) ? "Vertical" : "Horizontal";
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(orientation(page, start)).toHaveAttribute("aria-pressed", "true");
  await orientation(page, "Vertical").click();
  await expect(orientation(page, "Vertical")).toHaveAttribute("aria-pressed", "true");
  await expect(orientation(page, "Horizontal")).toHaveAttribute("aria-pressed", "false");
  await shot(page, testInfo, "canvas-vertical-settings");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.waitForTimeout(400);
  await settled(page);
  await expectRows();

  // It is remembered, and everything still fits on the screen.
  await page.reload();
  await expect(card(page, "phase:charter")).toBeVisible();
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
  expect(last.y + last.height).toBeLessThanOrEqual((await box(dock(page))).y);
  await shot(page, testInfo, "canvas-vertical-fit");

  // An edge starts below the middle of its card and ends above the middle of the next one.
  await scrubber(page).fill("36");
  const edge = page.locator('[data-edge="issue:43->issue:44"]');
  await expect(edge.locator(".edge-pulse")).toHaveCSS("animation-name", "canvas-flow");
  const ends = await edge.locator(".edge-line").evaluate((path: SVGPathElement) => {
    const matrix = path.getScreenCTM();
    const at = (length: number) => path.getPointAtLength(length).matrixTransform(matrix ?? undefined);
    const [a, b] = [at(0), at(path.getTotalLength())];
    return { from: { x: a.x, y: a.y }, to: { x: b.x, y: b.y } };
  });
  const [from, to] = [await box(card(page, "issue:43")), await box(card(page, "issue:44"))];
  expect(ends.from.x).toBeCloseTo(from.x + from.width / 2, 0);
  expect(ends.from.y).toBeCloseTo(from.y + from.height, 0);
  expect(ends.to.x).toBeCloseTo(to.x + to.width / 2, 0);
  expect(ends.to.y).toBeCloseTo(to.y, 0);
  await page.getByRole("button", { name: "Jump to live" }).click();

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Compact" }).click();
  await expect(card(page, "issue:43")).toHaveCSS("height", "76px");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.waitForTimeout(400);
  await settled(page);
  await shot(page, testInfo, "canvas-vertical-compact");
  if (!isMobile(testInfo)) {
    // Every phase and wave is below the one before. A phone has two columns in reading order.
    const steps = ["phase:charter", "phase:discovery", "issue:43", "issue:44", "acceptance:app"];
    const tops = await Promise.all(steps.map(async (id) => (await box(card(page, id))).y));
    expect(tops).toEqual([...new Set(tops)].sort((a, b) => a - b));
  }

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Phase / wave" }).click();
  await orientation(page, "Horizontal").click();
  await page.waitForTimeout(700);
  await settled(page);
  await expectColumns();
});

test("each orientation remembers its own places", async ({ page }) => {
  await open(page);
  const readPlace = () =>
    card(page, "phase:charter").evaluate((element) => element.style.transform);
  const choose = async (name: "Horizontal" | "Vertical") => {
    await page.getByRole("button", { name: "Settings" }).click();
    await orientation(page, name).click();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.waitForTimeout(900);
    await settled(page);
  };
  await choose("Horizontal");
  const home = await readPlace();
  await choose("Vertical");
  const start = await readPlace();
  await card(page, "phase:charter").focus();
  await settled(page);
  // The keyboard goes down the rows.
  await page.keyboard.press("ArrowDown");
  await expect(card(page, "phase:discovery")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(card(page, "phase:charter")).toBeFocused();
  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(readPlace).not.toBe(start);
  await page.waitForTimeout(700);
  const moved = await readPlace();
  await choose("Horizontal");
  expect(await readPlace()).toBe(home);
  await choose("Vertical");
  expect(await readPlace()).toBe(moved);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Reset positions" }).click();
  await expect.poll(readPlace).toBe(start);
});

/** Changes events on their way to the page. */
async function patchEvents(page: Page, change: (event: EpicEvent) => Partial<EpicEvent>) {
  await page.route("**/api/epics/example-app-42/events?**", async (route) => {
    const body = await (await route.fetch()).json();
    const events = body.events.map((event: EpicEvent) => ({ ...event, ...change(event) }));
    await route.fulfill({ json: { ...body, events } });
  });
}

test("a long summary never widens the dock, which keeps its three rows", async ({
  page,
}, testInfo) => {
  const long = "A summary that goes on and on. ".repeat(10) + "x".repeat(60);
  await patchEvents(page, () => ({ summary: long }));
  await open(page);
  const expectInside = async (width: number) => {
    const bar = await box(dock(page));
    expect(bar.x).toBeGreaterThanOrEqual(0);
    expect(bar.x + bar.width).toBeLessThanOrEqual(width);
    expect(bar.y + bar.height).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
    expect(
      await dock(page).evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);
    for (const control of await dock(page).locator("button, input, time").all()) {
      const at = await box(control);
      expect(at.x).toBeGreaterThanOrEqual(bar.x);
      expect(at.x + at.width).toBeLessThanOrEqual(bar.x + bar.width);
    }
    // The buttons are in the middle, below the slider, which has a row of its own.
    const play = await box(dock(page).getByRole("button", { name: "Play" }));
    const track = await box(scrubber(page));
    const moment = await box(dock(page).locator(".replay-moment"));
    const speeds = await box(dock(page).getByRole("group", { name: "Speed" }));
    expect(Math.abs(play.x + play.width / 2 - (bar.x + bar.width / 2))).toBeLessThan(1);
    expect(track.width).toBeGreaterThan(bar.width - 30);
    expect(play.y).toBeGreaterThanOrEqual(track.y + track.height);
    expect(moment.x).toBeCloseTo(track.x, 0);
    expect(speeds.x + speeds.width).toBeCloseTo(track.x + track.width, 0);
    expect(moment.x + moment.width).toBeLessThanOrEqual(speeds.x);
    // Both sides share the row of the buttons. Only a window below 358 px needs one more.
    const middle = play.y + play.height / 2;
    for (const side of [moment, speeds]) {
      if (width < 358) expect(side.y).toBeGreaterThanOrEqual(play.y + play.height);
      else expect(Math.abs(side.y + side.height / 2 - middle)).toBeLessThan(2);
    }
    // Every speed can be hit with a finger, and its text fits.
    for (const speed of await dock(page).getByRole("group", { name: "Speed" }).locator("button").all()) {
      expect((await box(speed)).width).toBeGreaterThanOrEqual(24);
      expect(await speed.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    }
  };
  const widths = isMobile(testInfo) ? [320, 344, 360, 375, 385, 390] : [768, 1024, 1280];
  await scrubber(page).fill("36");
  await expect(page.getByTestId("caption")).toHaveAttribute("title", long);
  await expect(page.getByTestId("caption")).toHaveCSS("text-overflow", "ellipsis");
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(500);
    await expectInside(width);
    await shot(page, testInfo, `dock-long-${width}`);
  }
  await page.getByRole("button", { name: "Jump to live" }).click();
  await expectInside(widths.at(-1) ?? 0);
  if (isMobile(testInfo)) return;
  // The narrowest place: between the edge of a small window and the inspector.
  await page.setViewportSize({ width: 768, height: 800 });
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toBeVisible();
  await page.waitForTimeout(600);
  await expectInside(768);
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
    const [sheet, bar] = [await box(drawer), await box(dock(page))];
    const stage = await box(page.getByTestId("stage"));
    expect(sheet.y).toBeGreaterThanOrEqual(stage.y);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(bar.y);
    expect((await box(drawer.locator('[data-panel="overview"]'))).height).toBeGreaterThan(least);
    // Every chip fits, and the whole title can be read.
    const strip = drawer.getByTestId("chips");
    expect(await strip.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    await expect(
      drawer.locator('[data-panel="overview"]').getByText("Add a transactional note store"),
    ).toBeVisible();
    await drawer.getByRole("tab", { name: /^Events/ }).click();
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
  await expect(drawer).not.toContainText("Title then");
  await scrubber(page).fill("22");
  await expect(drawer).toContainText("Wave 1");
  await expect(drawer).toContainText("Title then");
  await expect(drawer.locator("dl").first()).toContainText("Add a transactional note store");
  await expect(drawer.getByRole("heading", { level: 2 })).toHaveText("A new title");
});

/** Where an event of the drawer is, and how far its list has scrolled. */
const placeOf = (row: Locator) =>
  row.evaluate((element) => ({
    top: element.getBoundingClientRect().top,
    scrolled: element.closest("[data-panel]")?.scrollTop,
  }));

test("a click on an event never moves it", async ({ page }, testInfo) => {
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const drawer = inspector(page);
  await drawer.getByRole("tab", { name: /^Events/ }).click();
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
    const after = await placeOf(row);
    expect(after.top).toBeCloseTo(before.top, 0);
    expect(after.scrolled).toBe(before.scrolled);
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
  await expect(dock(page)).toContainText(`${seqs[0]}/80`);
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

  // The overview keeps its own place, and another card starts at the top of its overview.
  await drawer.getByRole("tab", { name: "Overview" }).click();
  await expect(drawer.getByRole("heading", { name: "Work" })).toBeVisible();
  await page.getByRole("button", { name: "Jump to live" }).click();
  await card(page, "issue:44").focus();
  await page.keyboard.press("Enter");
  await expect(drawer.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(drawer.getByTestId("event-details")).toHaveCount(0);
  expect(
    await drawer.locator("[data-panel]").evaluateAll((all) => all.map((panel) => panel.scrollTop)),
  ).toEqual([0, 0]);
});

test("the Tab key goes from the tabs straight to the events", async ({ page }) => {
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const drawer = inspector(page);
  await drawer.getByRole("tab", { name: "Overview" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(drawer.getByRole("tab", { name: /^Events/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(drawer.locator("[data-event] button").first()).toBeFocused();
});

test("later events stay readable behind a line that says why", async ({ page }, testInfo) => {
  await open(page);
  await card(page, "issue:43").focus();
  await page.keyboard.press("Enter");
  const drawer = inspector(page);
  await drawer.getByRole("tab", { name: /^Events/ }).click();
  const line = drawer.getByText(/^After replay point/);
  await expect(line).toHaveCount(0);
  await scrubber(page).fill("22");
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
  await expect(drawer.getByRole("heading", { name: "Work" })).toBeVisible();
  await page.waitForTimeout(600);
  await expectNarrow();
  await drawer.getByRole("tab", { name: /^Events/ }).click();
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
  await drawer.getByRole("tab", { name: "Events (20)" }).click();
  await expect(drawer.getByRole("heading", { name: "Work" })).toBeHidden();
  await drawer.getByRole("button", { name: /No progress for 10 minutes/ }).click();
  await expect(drawer).toContainText("Blocked");
  await expect(drawer.getByTestId("event-details")).toBeVisible();
  await drawer.getByRole("tab", { name: "Overview" }).click();
  await expect(drawer.getByRole("heading", { name: "Work" })).toBeVisible();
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
