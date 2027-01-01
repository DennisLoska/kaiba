import { expectNoOverflow, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

// The page looks for a graphics processor for the speech models, and Chromium warns where there is none.
test.use({ allowedProblems: [/No available adapters/] });

/** Every test has settings of its own in the fixture server. */
let chatName = "";
test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  chatName = `${testId}-${repeatEachIndex}-${retry}`;
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": chatName });
});

test("the model of the chat can be changed and reset", async ({ page }, testInfo) => {
  await page.goto("/settings");
  await expect(page).toHaveTitle("Settings · Kaiba");
  const route = page.getByText("Active chat route").locator("xpath=../..");
  await expect(route).toContainText("anthropic / test-model");
  await expectNoOverflow(page);
  await shot(page, testInfo, "settings");

  await page.getByRole("option", { name: /openai/ }).or(page.getByRole("button", { name: /test-model.*openai/ })).first().click();
  await page.getByRole("button", { name: "Save Override" }).click();
  await expect(route).toContainText("openai / test-model");
  await page.reload();
  await expect(route).toContainText("openai / test-model");
  await page.getByRole("button", { name: "Reset to Defaults", exact: true }).click();
  await expect(route).toContainText("anthropic / test-model");
});

test("nobody can read or enter a key, and no speech model loads without a click", async ({ page }) => {
  const foreign: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).hostname !== "127.0.0.1") foreign.push(request.url());
  });
  await page.goto("/settings");
  await expect(page.getByText("Active chat route")).toBeVisible();
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(/api key|webgpu/i);
  const speech = page.getByRole("radiogroup", { name: "Who turns speech into text" });
  await expect(speech.getByRole("radio")).toHaveCount(4);
  // The button names the size of what it loads.
  await expect(page.getByRole("button", { name: /^Load Whisper Base, \d+ MB$/ })).toBeVisible();
  expect(foreign).toEqual([]);
});

test("the choice for voice stays in this browser", async ({ page }) => {
  await page.goto("/settings");
  const listen = page.getByRole("switch", { name: "Listen button on every page" });
  await expect(listen).not.toBeChecked();
  await listen.click();
  await page.getByText("This browser", { exact: true }).click();
  await page.reload();
  await expect(listen).toBeChecked();
  await expect(page.getByRole("radio", { name: /This browser/ })).toBeChecked();
});

test.describe("without access", () => {
  test.use({ allowedProblems: [/status of 403|No available adapters/] });

  test("the page says which key is missing", async ({ page }, testInfo) => {
    await page.setExtraHTTPHeaders({ "x-kaiba-fixture": `setup-${chatName}` });
    await page.goto("/settings");
    await expect(page.getByText("The chat needs a key")).toBeVisible();
    await expectNoOverflow(page);
    await shot(page, testInfo, "settings-setup");
  });

  test("somebody else sees no settings", async ({ page }) => {
    await page.setExtraHTTPHeaders({
      "x-kaiba-fixture": chatName,
      "x-forwarded-for": "100.64.0.1",
      "tailscale-user-login": "someone@example.com",
    });
    await page.goto("/settings");
    await expect(page.getByText("KAIBA_OPERATORS")).toBeVisible();
    await expect(page.getByText("Active chat route")).toHaveCount(0);
  });
});
