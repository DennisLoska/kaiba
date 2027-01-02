import type { Page, TestInfo } from "@playwright/test";
import type { EpicListItem } from "../src/shared/contracts.ts";
import type { EpicHealthState } from "../src/shared/health.ts";
import { expect } from "./problems.ts";

export const isMobile = (testInfo: TestInfo) => testInfo.project.name.startsWith("mobile");
export const isDark = (testInfo: TestInfo) => testInfo.project.name.endsWith("dark");

/** The list of epics of the Kaiba page. */
export const epicNav = (page: Page) => page.getByRole("navigation", { name: "Epics" });

/** In a narrow window the list is a sheet. */
export async function openEpics(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "Epics", exact: true });
  await expect(page.locator(".view-bar")).toBeVisible();
  if (await button.isVisible()) await button.click();
  await expect(epicNav(page)).toBeVisible();
}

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

/** The health of an epic that is not over, for a list made from the golden one, which is done. */
export const healthOf = (state: EpicHealthState, change: Partial<EpicListItem["health"]> = {}) => ({
  state,
  done: 0,
  total: 0,
  running: 0,
  blockers: [],
  ...change,
});

/**
 * For a test about what fills the page: the list of epics at its left is only a button. Most of these tests
 * know the places of things in a window of 1280 pixels.
 */
export const hideEpics = (page: Page) =>
  page.addInitScript(() => {
    // The preview of some HTML is a frame without any storage.
    if (window.top === window) localStorage.setItem("kaiba:epics:collapsed", "true");
  });

/** The stream never answers, so the page only knows what it got over REST. */
export const muteStream = (page: Page) => page.route("**/api/stream", () => {});
