import type { Page } from "@playwright/test";
import { lowContrast } from "./contrast.ts";
import { expectNoOverflow, isMobile } from "./pages.ts";
import { expect, test } from "./problems.ts";

const EPIC = "/epics/example-app-42";
/** Each overview page, and what is there once its data is. */
const PAGES = [
  ["/epics", "[data-epic]"],
  ["/world", "[data-lease]"],
  [`${EPIC}/sequence`, "[data-seq]"],
  [`${EPIC}/summary`, ".summary-hero"],
] as const;

async function open(page: Page, path: string, ready: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator(ready).first()).toBeVisible();
  await expect(page.getByRole("banner").getByText("Live", { exact: true })).toBeVisible();
  // Whatever fades in has arrived.
  await page.waitForTimeout(600);
}

for (const [path, ready] of PAGES) {
  test(`every text on ${path} can be read`, async ({ page }) => {
    await open(page, path, ready);
    expect(await lowContrast(page.locator("body"))).toEqual([]);
  });

  test(`${path} fits the smallest phone`, async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo));
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, path, ready);
    await expectNoOverflow(page);
  });
}

test.describe("nothing moves when the data arrives", () => {
  /** The first place on the page that the data fills, before and after. */
  const CASES = [
    ["/epics", "**/api/{epics,stream}", '[aria-label="Loading the epics"] > :first-child', "[data-epic]"],
    [`${EPIC}/sequence`, "**/api/epics/*/events*", ".sequence-bar", ".sequence-bar"],
    [`${EPIC}/sequence`, "**/api/epics/*/events*", ".phase-band", ".phase-band"],
  ] as const;
  for (const [path, held, placeholder, filled] of CASES) {
    test(`on ${path}, ${filled}`, async ({ page }) => {
      const answer = Promise.withResolvers<void>();
      await page.route(held, async (route) => {
        await answer.promise;
        await route.continue();
      });
      await page.goto(path);
      await expect(page.locator("[aria-busy=true]")).toBeVisible();
      const sizeOf = async (selector: string) => {
        const box = await page.locator(selector).first().boundingBox();
        return box && [box.x, box.y, box.height].map(Math.round);
      };
      const before = await sizeOf(placeholder);
      answer.resolve();
      await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
      await page.waitForTimeout(600);
      expect(await sizeOf(filled)).toEqual(before);
    });
  }
});

test("a button on a card moves alone when it is pressed", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo));
  await open(page, "/epics", "[data-epic]");
  const scaleOf = (selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).scale);
  await page.getByRole("link", { name: "Graph of example-app-42" }).hover();
  await page.mouse.down();
  await expect.poll(() => scaleOf('[aria-label="Graph of example-app-42"]')).toBe("0.97");
  expect(await scaleOf("[data-epic]")).toBe("none");
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await page.locator("[data-epic] h2").hover();
  await page.mouse.down();
  await expect.poll(() => scaleOf("[data-epic]")).toBe("0.99");
  await page.mouse.move(0, 0);
  await page.mouse.up();
});
