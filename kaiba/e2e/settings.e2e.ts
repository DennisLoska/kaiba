import type { AiSettingsSnapshot } from "@pelen/kit/chat";
import type { AutopilotView } from "../src/shared/autopilot.ts";
import type { EpicListResponse } from "../src/shared/contracts.ts";
import { expectNoOverflow, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

/** Every test has settings of its own in the fixture server. */
let chatName = "";
test.beforeEach(async ({ page }, { testId, repeatEachIndex, retry }) => {
  chatName = `${testId}-${repeatEachIndex}-${retry}`;
  await page.setExtraHTTPHeaders({ "x-kaiba-fixture": chatName });
});

test("the model of the chat can be changed and reset", async ({ page }, testInfo) => {
  await page.goto("/settings");
  await expect(page).toHaveTitle("Settings · Kaiba");
  const text = page.locator('[data-capability="chat"]');
  await expect(text.first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Speech to text" })).toBeVisible();
  await expectNoOverflow(page);
  await shot(page, testInfo, "settings");

  await page.getByRole("button", { name: /^Text model test-model/ }).click();
  await page.getByRole("group", { name: "openai" }).getByRole("option", { name: "test-model" }).click();
  await expect(page.getByRole("button", { name: "Text model test-model openai", exact: true })).toBeVisible();
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/ai/settings"));
  await page.reload();
  const chat = ((await (await saved).json()) as AiSettingsSnapshot).capabilities.chat;
  expect(chat?.ladder?.saved?.[0]?.provider).toBe("openai");
});

test("nobody can read or enter a key, and no speech model loads without a click", async ({ page }) => {
  const foreign: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).hostname !== "127.0.0.1") foreign.push(request.url());
  });
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Speech to text" })).toBeVisible();
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(/api key/i);
  const speech = page.getByRole("radiogroup", { name: "Who turns speech into text" });
  await expect(speech.getByRole("radio")).toHaveCount(4);
  // Without a graphics adapter, the device gets the smaller models.
  await expect(page.getByRole("listitem").filter({ hasText: "Whisper Base" })).toContainText("INT8");
  await expect(page.getByRole("button", { name: "Download", exact: true }).first()).toBeVisible();
  expect(foreign).toEqual([]);
});

test("the choice for voice stays in this browser", async ({ page }) => {
  await page.goto("/settings");
  const listen = page.getByRole("switch", { name: "Floating VAD button" });
  await expect(listen).not.toBeChecked();
  await listen.click();
  await page.getByText("This browser", { exact: true }).click();
  const onDevice = page.getByRole("switch", { name: "On-device only" });
  await onDevice.click();
  await expect(onDevice).toBeChecked();
  await page.reload();
  await expect(onDevice).toBeChecked();
  await expect(listen).toBeChecked();
  await expect(page.getByRole("radio", { name: /This browser/ })).toBeChecked();
});

test.describe("the autopilot", () => {
  test("is off at first, and its settings are kept", async ({ page }, testInfo) => {
    // The one of the fixture is over.
    await patchJson<EpicListResponse>(page, "/api/epics", ({ epics }) => ({
      epics: epics.map((epic) => ({ ...epic, status: "active" })),
    }));
    await page.goto("/settings");
    const card = page.getByRole("region", { name: "Autopilot" });
    const state = card.getByTestId("autopilot-state");
    await expect(state).toHaveText("Off");
    await expect(card.getByRole("button", { name: "Pause now" })).toHaveCount(0);
    await card.getByRole("switch", { name: "Dry run" }).click();
    await expect(card.getByRole("switch", { name: "Dry run" })).toBeChecked();
    await card.getByRole("switch", { name: "Turn the autopilot on" }).click();
    await expect(state).toHaveText("Dry run");
    await card.getByRole("switch", { name: "A model may decide" }).click();
    await expect(card.getByRole("switch", { name: "A model may decide" })).not.toBeChecked();

    const limit = card.getByLabel("Minutes until it acts");
    await limit.fill("9");
    await expect(card.getByText("A whole number from 10 to 1440")).toBeVisible();
    await limit.fill("90");
    await limit.press("Tab");
    await card.getByRole("switch", { name: /Offline mode/ }).click();
    await expect(card.getByRole("switch", { name: /Offline mode/ })).not.toBeChecked();

    await page.reload();
    await expect(state).toHaveText("Dry run");
    await expect(limit).toHaveValue("90");
    await expect(card.getByRole("switch", { name: "A model may decide" })).not.toBeChecked();
    await expect(card.getByRole("switch", { name: /Offline mode/ })).not.toBeChecked();
    await expectNoOverflow(page);
    await shot(page, testInfo, "settings-autopilot");
    await card.getByRole("button", { name: "Pause now" }).click();
    await expect(state).toHaveText("Off");
  });

  test("has a list of models for an agent without quota", async ({ page }) => {
    await page.goto("/settings");
    const list = page.getByRole("region", { name: "Models for an agent without quota" });
    const add = list.getByRole("button", { name: "Add" });
    await expect(add).toBeDisabled();
    for (const [provider, model] of [["codex", "first"], ["claudeAgent", "second"]] as const) {
      await list.getByLabel("Provider").fill(provider);
      await list.getByLabel("Model", { exact: true }).fill(model);
      await add.click();
      await expect(list.getByRole("listitem").filter({ hasText: model })).toBeVisible();
      await expect(list.getByLabel("Provider")).toHaveValue("");
    }
    await list.getByLabel("Provider").fill("--help");
    await list.getByLabel("Model", { exact: true }).fill("x");
    await expect(add).toBeDisabled();
    await list.getByRole("button", { name: "Remove codex / first" }).click();
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await page.reload();
    await expect(list.getByRole("listitem")).toHaveText(/claudeAgent \/ second/);
  });

  test("shows what it did, with the whole text", async ({ page }) => {
    await page.goto("/settings");
    const log = page.getByRole("region", { name: "What it did in the last 30 days" });
    await expect(log.locator("details")).toHaveCount(10);
    await expect(log.locator("details").first()).toContainText("Needs you: issue:44");
    await log.getByText("Message 1 about issue:43").click();
    await expect(log.getByText("Kaiba: issue 42 has merged, so you can go on.")).toBeVisible();
    await expect(log.getByText("t3-thread://v2/example/43")).toBeVisible();
    await log.getByRole("button", { name: "Show all 13" }).click();
    await expect(log.locator("details")).toHaveCount(13);
    await log.locator("details").last().locator("summary").click();
    await expect(log.locator("details").last().getByText("The server of T3 Code is not running")).toBeVisible();
    await expectNoOverflow(page);
  });

  test("says why it stopped itself", async ({ page }) => {
    const paused_reason = "3 messages in a row could not be sent.";
    await patchJson<AutopilotView>(page, "/api/autopilot", (view) => ({ ...view, paused_reason }));
    await page.goto("/settings");
    const card = page.getByRole("region", { name: "Autopilot" });
    await expect(card.getByTestId("autopilot-state")).toHaveText("Stopped");
    await expect(card.getByText(paused_reason)).toBeVisible();
  });

  test("does not turn on again what was turned off elsewhere", async ({ page, request }) => {
    await page.goto("/settings");
    const card = page.getByRole("region", { name: "Autopilot" });
    await card.getByRole("switch", { name: "Turn the autopilot on" }).click();
    await expect(card.getByTestId("autopilot-state")).toHaveText("On");
    const headers = { "x-kaiba-fixture": chatName, origin: new URL(page.url()).origin };
    const { settings } = (await (await request.get("/api/autopilot", { headers })).json()) as AutopilotView;
    await request.put("/api/autopilot/settings", { headers, data: { ...settings, enabled: false } });
    await card.getByRole("switch", { name: "A model may decide" }).click();
    await expect(card.getByTestId("autopilot-state")).toHaveText("Off");
  });
});

test.describe("without access", () => {
  test.use({ allowedProblems: [/status of 403/] });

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
    await expect(page.locator("[data-capability]")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Autopilot" })).toHaveCount(0);
  });
});
