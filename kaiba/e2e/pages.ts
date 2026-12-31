import type { Page, TestInfo } from "@playwright/test";
import { expect } from "./problems.ts";

export const isMobile = (testInfo: TestInfo) => testInfo.project.name.startsWith("mobile");
export const isDark = (testInfo: TestInfo) => testInfo.project.name.endsWith("dark");

export async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
}

/** For a look at the result. Nothing compares these pictures. */
export async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({
    path: `.verify/screenshots/${name}-${testInfo.project.name}.png`,
    fullPage: true,
    animations: "disabled",
  });
}

/** Changes the JSON that the fixture server answers on `path`. */
export async function patchJson<T>(
  page: Page,
  path: string,
  change: (body: T) => unknown,
): Promise<void> {
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: change((await response.json()) as T) });
  });
}

/** The stream never answers, so the page only knows what it got over REST. */
export const muteStream = (page: Page) => page.route("**/api/stream", () => {});
