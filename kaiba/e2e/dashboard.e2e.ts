import type { Page } from "@playwright/test";
import type { EpicListItem, EpicListResponse, WorldSnapshot } from "../src/shared/contracts.ts";
import { expectNoOverflow, isMobile, muteStream, patchJson, shot } from "./pages.ts";
import { expect, test } from "./problems.ts";

const card = (page: Page, id: string) => page.locator(`[data-epic="${id}"]`);
const cards = (page: Page) => page.locator("[data-epic]");
const filter = (page: Page, name: RegExp) =>
  page.getByRole("group", { name: "Filter epics" }).getByRole("button", { name });
const world = (page: Page) => page.getByRole("region", { name: "World state" });

test("shows the epic and the world", async ({ page }, testInfo) => {
  await page.goto("/");
  const epic = card(page, "example-app-42");
  await expect(epic).toContainText("Closed");
  await expect(epic).toContainText("13 / 13 nodes done");
  await expect(epic).toContainText("1 skipped");
  await expect(epic).toContainText("4 / 4 PRs merged");
  await expect(epic.locator("time")).toHaveAttribute("datetime", "2026-01-05T13:23:00.960Z");
  await expect(epic).not.toContainText("hazard");

  // Beside each other on a wide screen, and below each other on a phone.
  const [list, panel] = await Promise.all([epic.boundingBox(), world(page).boundingBox()]);
  if (!list || !panel) throw new Error("The dashboard is incomplete");
  if (isMobile(testInfo)) expect(panel.y).toBeGreaterThan(list.y + list.height);
  else expect(panel.x).toBeGreaterThan(list.x + list.width);
  expect(panel.y).toBeLessThan(testInfo.project.use.viewport?.height ?? 0);

  const leases = world(page).locator("[data-lease]");
  await expect(leases).toHaveCount(4);
  await expect(page.locator('[data-lease="emulators"]').first()).toContainText("Stale");
  await expect(page.locator('[data-lease="emulators"]').nth(1)).toContainText("emu-pool");
  await expect(page.locator('[data-capacity="emulators"]')).toContainText("2 / 3 leased, 1 free");
  await expect(page.locator('[data-lease="emulators"]').first()).toContainText("emulator-5556");
  await expect(page.locator('[data-lease="emulators"]').nth(1)).toContainText("emulator-5554");
  await expect(page.locator('[data-lease="heavy-tmp-db"]')).toContainText("2.0 GiB");
  // Temp databases go by the free space, so there is nothing to count.
  await expect(page.locator('[data-capacity="heavy-tmp-db"]')).toHaveCount(0);

  const observed = page.locator('[data-observed="emulators"]');
  await expect(observed.locator("[data-emulator]")).toHaveCount(2);
  const held = observed.locator('[data-emulator="example-avd"]');
  await expect(held).toContainText(/emulator-5554 · held by example-mobile/);
  await expect(held).toContainText(/up (9|1\d)m \d\ds/);
  await expect(held).not.toHaveAttribute("data-unleased");
  await expect(held).not.toContainText("Nobody holds it");
  const expired = observed.locator('[data-emulator="example-old-avd"]');
  await expect(expired).toHaveAttribute("data-unheld", "expired");
  await expect(expired).toHaveAttribute("data-unleased", "");
  await expect(expired).toContainText("up 9d 2h");
  await expect(expired).toContainText("Nobody holds it");
  await expect(expired).toContainText("Its lease expired while it kept running.");
  await expect(observed.locator("[data-unleased]")).toHaveCount(1);
  await expect(page.locator('[data-capacity="repo-migration"]')).toContainText("No repo holds it");

  // GPU memory group shows the golden cards, workloads, claims, and changes.
  await expect(world(page).getByText("GPU memory")).toBeVisible();
  const dedicated = page.locator('[data-gpu="0000:01:00.0"]');
  await expect(dedicated).toContainText("Example Dedicated GPU");
  await expect(dedicated).toContainText("22.0 GiB of 32 GiB");
  await expect(dedicated).toContainText("8.0 GiB reserved");
  await expect(dedicated.getByRole("progressbar", { name: "Used memory of Example Dedicated GPU" })).toBeVisible();
  await expect(dedicated.locator('[data-workload="example-render"]')).toContainText("child:43 (example-app-42)");
  await expect(dedicated.locator('[data-workload="example-voice"] [data-changed="shrunk"]')).toContainText("Changed: shrunk");
  await expect(dedicated.locator('[data-workload="example-train"]')).toContainText("8.0 GiB reserved");

  const integrated = page.locator('[data-gpu="0000:02:00.0"]');
  await expect(integrated).toContainText("Example Integrated GPU");
  await expect(integrated.locator('[data-workload="Example-Chat-35B"] [data-change="pending"]')).toContainText(
    "Change requested by coordinator (example-app-42): other settings",
  );
  await expect(integrated.locator('[data-workload="example-browser"]')).toContainText("Loaded and idle");
  await expect(world(page).locator("[data-unclaimed]")).toHaveCount(0);
  await expect(integrated.locator('[data-workload="example-music"] [data-changed="gone"]')).toContainText("Changed: gone");

  await expect(page.locator('[data-gpu="0000:03:00.0"]')).toContainText("GPU 0000:03:00.0");
  await expect(world(page).getByTestId("tmp")).toContainText("75% used, 48.0 GiB of 64 GiB");
  // It can be another directory than /tmp, and the snapshot does not say which.
  await expect(world(page).getByTestId("tmp")).toContainText("Temp space");
  await expect(world(page).getByTestId("tmp")).not.toContainText("/tmp");
  await expect(world(page).getByTestId("tmp")).toContainText("2.0 GiB reserved");
  await expect(world(page).getByRole("progressbar", { name: "Used temp space" })).toHaveAttribute(
    "aria-valuetext",
    "75% used, 2.0 GiB reserved",
  );
  await expect(world(page).getByTestId("postgres")).toContainText("Accepting");
  await expect(page.locator('[data-quota="example-large"]')).toContainText(/Exhausted.*Back in 4h/s);
  await expect(page.locator('[data-quota="example-large"]')).toContainText("Usage not reported");
  await expect(page.locator('[data-quota="example-small"]')).toContainText("Recovered");
  const steady = page.locator('[data-quota="example-steady"]');
  await expect(steady).toContainText(/Available.*5h limit: 42% used.*7d limit: 64% used/s);
  await expect(steady).not.toContainText("Back");
  await expect(page.locator('[data-agent="claudeAgent"]')).toContainText(/Claude Code\s*2/);
  await expect(page.locator('[data-agent="codex"]')).toContainText("None");
  await expect(page.locator('[data-agent="opencode"]')).toContainText("Unknown");
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-full");
});

test("a lease counts down on the clock of the server", async ({ page }) => {
  await page.goto("/");
  const left = page.locator('[data-lease="heavy-tmp-db"] time');
  // The fixture is from January, so the clock of this browser would call every lease stale.
  await expect(left).toHaveText(/^(17m 00s|16m \d\ds)$/);
  const first = await left.textContent();
  await expect(left).not.toHaveText(first ?? "");
  await expect(page.locator("[data-lease][data-stale]")).toHaveCount(1);
});

test("a lease keeps its time while another view is open", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  const lease = page.locator('[data-lease="heavy-tmp-db"]');
  await expect(lease.locator("time")).toHaveText(/^(17m 00s|16m \d\ds)$/);
  await page.getByRole("link", { name: "Canvas of example-app-42" }).click();
  await expect(page.locator('[data-node="issue:43"]')).toBeVisible();
  await page.clock.fastForward("20:00");
  await page.goBack();
  // The server only ever sends its first snapshot again, which is 20 minutes old by now.
  await expect(lease).toContainText("Stale");
});

test("the links of a card and of a lease lead to the epic", async ({ page }) => {
  await page.goto("/");
  for (const view of ["Canvas", "Sequence", "Summary"]) {
    await page.getByRole("link", { name: `${view} of example-app-42` }).click();
    await expect(page).toHaveURL(`/epics/example-app-42/${view.toLowerCase()}`);
    await page.goBack();
  }
  // The card is one big link to the canvas.
  await card(page, "example-app-42").click({ position: { x: 12, y: 60 } });
  await expect(page).toHaveURL("/epics/example-app-42/canvas");
  await page.goBack();
  await page.locator('[data-lease="repo-release"]').getByRole("link").click();
  await expect(page).toHaveURL("/epics/example-app-42/canvas");
});

const NONE = {
  pending: 0,
  running: 0,
  waiting: 0,
  passed: 0,
  merged: 0,
  failed: 0,
  blocked: 0,
  skipped: 0,
};

/** Synthetic epics in every state, next to the golden one. */
async function severalEpics(page: Page): Promise<void> {
  await patchJson<EpicListResponse>(page, "/api/epics", ({ epics: [golden] }) => {
    const epic = (id: number, change: Partial<EpicListItem>): EpicListItem => ({
      ...(golden as EpicListItem),
      epic_id: `example-app-${id}`,
      has_summary: false,
      closed_at: null,
      ...change,
    });
    return {
      epics: [
        epic(60, {
          title: "Share notes with a link",
          status: "active",
          phase: "execution",
          updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
          open_hazards: 2,
          nodes: { ...NONE, passed: 4, merged: 1, running: 2, waiting: 1, pending: 6 },
          prs: { open: 2, merged: 1, closed: 0 },
        }),
        epic(61, {
          title: "Move the search index",
          status: "blocked",
          phase: "blueprint",
          open_hazards: 1,
          nodes: { ...NONE, passed: 2, blocked: 1, failed: 1, pending: 3 },
          prs: { open: 0, merged: 0, closed: 0 },
        }),
        epic(62, {
          title: "An epic that has only begun",
          status: "planned",
          phase: "charter",
          nodes: NONE,
          prs: { open: 0, merged: 0, closed: 0 },
        }),
        golden,
        epic(12, {
          title: "The first public release",
          status: "closed",
          provenance: "imported-github",
          has_summary: true,
        }),
        epic(13, { title: "A rewrite nobody needed", status: "failed" }),
      ],
    };
  });
}

test("filters and the search narrow the list, and it stays so after a visit", async ({
  page,
}, testInfo) => {
  await severalEpics(page);
  await page.goto("/");
  await expect(cards(page)).toHaveCount(6);
  const live = card(page, "example-app-60");
  for (const text of ["Active", "2 open hazards", "5 / 14 nodes done", "2 running", "1 / 3 PRs"]) {
    await expect(live).toContainText(text);
  }
  await expect(live).toContainText("Updated 5 minutes ago");
  await expect(card(page, "example-app-61")).toContainText("1 open hazard");
  await expect(card(page, "example-app-62")).toContainText("No nodes yet");
  await expect(card(page, "example-app-12")).toContainText("Reconstructed from GitHub");
  await expect(cards(page).getByText("Reconstructed from GitHub")).toHaveCount(1);
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-many");

  await filter(page, /^Active 3$/).click();
  await expect(filter(page, /^Active/)).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page)).toHaveCount(3);
  await filter(page, /^Imported 1$/).click();
  await expect(cards(page)).toHaveCount(1);
  await filter(page, /^Closed 3$/).click();
  await expect(cards(page)).toHaveCount(3);

  const search = page.getByRole("searchbox", { name: "Search epics" });
  await search.fill("OFFLINE app");
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole("link", { name: "Sequence of example-app-42" }).click();
  await page.goBack();
  await expect(search).toHaveValue("OFFLINE app");
  await expect(cards(page)).toHaveCount(1);

  await search.fill("nothing like this");
  await expect(page.getByText("No epic matches")).toBeVisible();
  await page.getByRole("button", { name: "Show all epics" }).click();
  await expect(cards(page)).toHaveCount(6);
});

test("an unavailable reading says so, and is never a zero", async ({ page }, testInfo) => {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({
    ...body,
    leases: [],
    capacity: [],
    gpus: null,
    tmp: null,
    postgres: "unknown",
    quota: [],
    observed: [{ class: "emulators", devices: null }],
    agents: body.agents.map(({ provider }) => ({ provider, running: null })),
  }));
  await page.goto("/");
  await expect(world(page).getByTestId("tmp")).toContainText("Unavailable");
  await expect(world(page).getByTestId("postgres")).toContainText("Unknown");
  await expect(world(page).getByText("GPU memory")).toBeVisible();
  await expect(world(page).getByText("Unavailable").nth(1)).toBeVisible();
  await expect(page.locator('[data-capacity="emulators"]')).toContainText("Unknown");
  await expect(page.locator('[data-observed="emulators"]')).toContainText("Use unknown");
  await expect(world(page)).toContainText("Nobody holds a lease.");
  await expect(world(page)).toContainText("No pool is known.");
  await expect(page.locator('[data-agent="codex"]')).toContainText("Unknown");
  await expect(world(page)).not.toContainText(/\b0\b/);
  await expect(world(page).getByRole("progressbar")).toHaveCount(0);
  await shot(page, testInfo, "dashboard-unknown");
});

test("empty GPU list and unknown GPU memory values never show 0", async ({ page }) => {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({
    ...body,
    gpus: [],
  }));
  await page.goto("/");
  await expect(world(page).getByText("No GPU found.")).toBeVisible();

  await page.unroute("**/api/world");
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({
    ...body,
    gpus: [
      {
        id: "0000:01:00.0",
        name: "Example Unknown GPU",
        total_bytes: null,
        used_bytes: null,
        reserved_bytes: 0,
        measured: false,
        workloads: [
          {
            name: "example-mystery",
            bytes: null,
            reserved_bytes: 0,
            activity: null,
            uses: [{ owner: "child:1", epic_id: null, changed: null }],
            change: null,
          },
        ],
      },
    ],
  }));
  await page.reload();
  const gpuCard = page.locator('[data-gpu="0000:01:00.0"]');
  await expect(gpuCard).toContainText("Unknown");
  await expect(gpuCard.locator('[data-workload="example-mystery"]')).toContainText("Unknown");
  await expect(gpuCard).not.toContainText(/\b0\b/);
});

test("long observed and GPU names wrap inside the world panel without horizontal overflow", async ({
  page,
}) => {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({
    ...body,
    observed: [
      {
        class: "emulators",
        devices: [
          {
            name: "example_emulator_with_a_very_long_name_that_has_no_spaces_and_goes_on_and_on",
            serial: "emulator-5554",
            started_at: "2025-12-27T09:00:00.000Z",
            holder: null,
            unheld: "no-lease",
          },
          {
            name: "example_emulator_2",
            serial: "emulator-5556",
            started_at: "2025-12-27T09:00:00.000Z",
            holder: {
              owner: "child-with-a-very-long-owner-identifier-example-1234567890-1234567890",
              epic_id: "example-epic-with-a-long-id-that-goes-on-and-on",
              source: "agent-world",
            },
            unheld: null,
          },
        ],
      },
    ],
    gpus: [
      {
        id: "0000:01:00.0",
        name: "Example Very Long Graphics Card Name That Wraps Cleanly On Narrow Phones",
        total_bytes: 32 * 1024 ** 3,
        used_bytes: 16 * 1024 ** 3,
        reserved_bytes: 0,
        measured: true,
        workloads: [
          {
            name: "example-extremely-long-quantized-model-name-that-has-no-spaces",
            bytes: 16 * 1024 ** 3,
            reserved_bytes: 0,
            activity: "active",
            uses: [
              {
                owner: "child-with-a-very-long-owner-identifier-example-1234567890",
                epic_id: "example-epic-with-a-long-id",
                changed: null,
              },
            ],
            change: {
              owner: "coordinator-with-a-long-owner-name",
              epic_id: "example-epic-with-a-long-id",
              state: "held",
              reason: "wedged",
              note: "A very long note explaining why this workload is being restarted on the host right now.",
            },
          },
        ],
      },
    ],
  }));
  await page.goto("/");

  const emuObserved = page.locator('[data-observed="emulators"]');
  await expect(emuObserved.locator("[data-unleased]")).toHaveCount(1);
  await expect(emuObserved.locator('[data-unheld="no-lease"]')).toContainText("Nobody holds it");
  await expect(emuObserved).toContainText("child-with-a-very-long-owner-identifier");
  await expect(page.locator('[data-gpu="0000:01:00.0"] [data-change="held"]')).toContainText(
    "Being changed by coordinator-with-a-long-owner-name",
  );
  await expectNoOverflow(page);

  const [panelBox, emuBox, gpuBox] = await Promise.all([
    world(page).boundingBox(),
    emuObserved.boundingBox(),
    page.locator('[data-gpu="0000:01:00.0"]').boundingBox(),
  ]);
  if (!panelBox || !emuBox || !gpuBox) throw new Error("Observed or GPU row missing");
  expect(emuBox.x + emuBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
  expect(gpuBox.x + gpuBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);

  const clipped = await emuObserved.evaluate((el) =>
    [el, ...el.querySelectorAll("li, div, p")]
      .filter((part) => part.scrollWidth > part.clientWidth)
      .map((part) => part.textContent),
  );
  expect(clipped).toEqual([]);

  // Bottom-nav on mobile (and top-nav on desktop) must stay clickable without <main> intercepting.
  await page.getByRole("navigation").getByRole("link", { name: "Resources", exact: true }).click();
  await expect(page).toHaveURL("/resources");
});

test("an emulator without a holder says why, and only warns when it is sure", async ({
  page,
}, testInfo) => {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => {
    const device = (name: string, unheld: string | null, more = {}) => ({
      name,
      serial: "emulator-5554",
      started_at: "2026-01-05T09:00:00.000Z",
      holder: unheld ? null : { owner: "child:43", epic_id: "example-app-42", source: "agent-world" },
      unheld,
      ...more,
    });
    const devices = [
      device("held", null),
      device("late", "expired"),
      device("left", "holder-gone"),
      device("outside", "no-lease"),
      device("maybe", "unclear", { serial: null, started_at: null }),
    ];
    return { ...body, observed: [{ class: "emulators", devices }] };
  });
  await page.goto("/");
  const row = (name: string) => page.locator(`[data-emulator="${name}"]`);
  await expect(row("held")).toContainText("held by child:43 (example-app-42)");
  await expect(row("held")).toContainText(/up 2h 15m/);
  for (const [name, reason, text] of [
    ["late", "expired", "Its lease expired while it kept running."],
    ["left", "holder-gone", "Left behind: the process that held it is gone."],
    ["outside", "no-lease", "No lease names it. It was started outside the gate"],
  ] as const) {
    await expect(row(name)).toHaveAttribute("data-unheld", reason);
    await expect(row(name)).toContainText("Nobody holds it");
    await expect(row(name)).toContainText(text);
    // A color alone would not tell everybody.
    await expect(row(name).locator("svg")).toHaveCount(1);
  }
  await expect(row("maybe")).toContainText("serial unknown");
  await expect(row("maybe")).toContainText("age unknown");
  await expect(row("maybe")).toContainText(
    "Holder unclear. A lease is held that does not say for which device.",
  );
  await expect(row("maybe").locator("svg")).toHaveCount(0);
  await expect(page.locator("[data-unleased]")).toHaveCount(3);
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-emulators");
});

test("a workload without a claim is a warning only while it works", async ({ page }, testInfo) => {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => {
    const workload = (name: string, activity: string | null, more = {}) => ({
      name,
      bytes: 4 * 1024 ** 3,
      reserved_bytes: 0,
      activity,
      uses: [],
      change: null,
      ...more,
    });
    const uses = [{ owner: "child:43", epic_id: null, changed: null }];
    const workloads = [
      workload("works", "active"),
      workload("rests", "idle"),
      workload("unknown", null),
      workload("claimed", "active", { uses }),
    ];
    return { ...body, gpus: body.gpus?.slice(0, 1).map((gpu) => ({ ...gpu, workloads })) };
  });
  await page.goto("/");
  const row = (name: string) => page.locator(`[data-workload="${name}"]`);
  await expect(row("works").locator('[data-unclaimed="active"]')).toHaveText("In use without a claim");
  await expect(row("works").locator("svg")).toHaveCount(1);
  await expect(row("rests")).toContainText("Loaded and idle");
  await expect(row("unknown")).toContainText("No claim");
  await expect(row("claimed")).toContainText("child:43");
  await expect(page.locator("[data-unclaimed]")).toHaveCount(1);
  await expect(page.locator("[data-workload] svg")).toHaveCount(1);
  await expectNoOverflow(page);
  await shot(page, testInfo, "dashboard-gpu-activity");
});

test("a lease of an epic that Kaiba does not know has no link", async ({ page }) => {
  await muteStream(page);
  await patchJson<WorldSnapshot>(page, "/api/world", (body) => ({
    ...body,
    leases: body.leases.map((lease) => ({ ...lease, epic_id: "example-gone-1" })),
  }));
  await page.goto("/");
  await expect(world(page).getByText("example-gone-1").first()).toBeVisible();
  await expect(world(page).getByRole("link")).toHaveCount(0);
});

test("without an epic the list says what will happen", async ({ page }) => {
  await page.route("**/api/epics", (route) => route.fulfill({ json: { epics: [] } }));
  await page.goto("/");
  await expect(page.getByText("No epics yet")).toBeVisible();
});

test("placeholders stand in until the first answer", async ({ page }) => {
  const answer = Promise.withResolvers<void>();
  await page.route("**/api/{epics,world,system/stream,stream}", async (route) => {
    await answer.promise;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByLabel("Loading the epics")).toBeVisible();
  await expect(page.getByLabel("Loading the world state")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  answer.resolve();
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByLabel("Loading the epics")).toHaveCount(0);
});

test("reduced motion stops every animation of the page", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await severalEpics(page);
  await page.goto("/");
  await expect(cards(page)).toHaveCount(6);
  const moving = await page
    .getByRole("main")
    .evaluate((main) =>
      main.getAnimations({ subtree: true }).map((item) => (item as CSSAnimation).animationName),
    );
  expect(moving.filter((name) => name?.startsWith("kaiba-"))).toEqual([]);
});

test("on a phone everything to tap is large enough", async ({ page }, testInfo) => {
  test.skip(!isMobile(testInfo));
  await page.goto("/");
  await expect(cards(page)).toHaveCount(1);
  const targets = page.getByRole("main").locator("button, input, article a:not(.epic-title)");
  for (const target of await targets.all()) {
    const box = await target.boundingBox();
    expect(
      Math.round((box?.height ?? 0) * 100) / 100,
      await target.innerText(),
    ).toBeGreaterThanOrEqual(44);
  }
});

test.describe("without the server", () => {
  test.use({ allowedProblems: [/Failed to load resource/] });

  test("the page keeps what it knows and says since when", async ({ page }, testInfo) => {
    let down = false;
    await page.goto("/");
    await expect(page.locator("[data-lease]")).toHaveCount(4);
    // A new page load that gets its answers over REST, and then no stream.
    await page.route("**/api/stream", (route) =>
      down ? route.fulfill({ status: 502 }) : route.continue(),
    );
    down = true;
    await page.reload();
    const banner = page.getByText(/^No connection since \d\d:\d\d:\d\d\.$/);
    await expect(banner).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    await expect(page.locator("[data-lease]")).toHaveCount(4);
    await expect(world(page)).toContainText(/As of \d\d:\d\d:\d\d/);
    await shot(page, testInfo, "dashboard-lost");
    // Another view tells the same time, however long the visitor waited.
    const since = await banner.textContent();
    await page.waitForTimeout(1_100);
    await page.getByRole("link", { name: "Summary of example-app-42" }).click();
    await expect(page.locator(".summary-hero")).toBeVisible();
    await expect(banner).toHaveText(since ?? "");
    await page.goBack();
    down = false;
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
  });

  test("a list that cannot be loaded can be tried again", async ({ page }) => {
    let broken = true;
    await page.route("**/api/epics", (route) =>
      broken
        ? route.fulfill({ status: 500, json: { error: "Internal server error" } })
        : route.continue(),
    );
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("Internal server error");
    broken = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(cards(page)).toHaveCount(1);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});
