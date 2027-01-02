import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import type { SystemSnapshot } from "@pelen/kit/system";

// Takes the pictures of Kaiba for the README, of nothing but the synthetic epic of the contract.
// Usage: bun run build:e2e && bun scripts/showcase.ts

/** A free one, so a server that is left over from somewhere cannot answer. */
const PORT = freePort();
const URL = `http://127.0.0.1:${PORT}`;
const EPIC = `${URL}/epics/example-app-42`;
const TARGET = join(import.meta.dirname, "../../docs/assets");
/** Shortly after the end of the epic, so its age reads like it would have on that day. */
const HAZARD_SEQ = "51";
const NOW = new Date("2026-01-05T13:35:00.000Z");

const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));
const browser = await chromium.launch({ executablePath });
const server = Bun.spawn(["bun", "e2e/fixture-server.ts", String(PORT)], {
  cwd: join(import.meta.dirname, ".."),
  stdout: "ignore",
});

try {
  await ready();
  const reading = (await (await fetch(`${URL}/api/system`)).json()) as SystemSnapshot;
  const history = Array.from({ length: 48 }, (_, step) => at(reading, step));

  async function take(
    name: string,
    colorScheme: "light" | "dark",
    size: { width: number; height: number },
    path: string,
    ready: (page: Page) => Promise<void>,
  ): Promise<void> {
    const context = await browser.newContext({
      colorScheme,
      viewport: size,
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
      timezoneId: "UTC",
      locale: "en-GB",
    });
    // Everything is local, so an element that takes longer than this is not there.
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    await page.clock.install({ time: NOW });
    await page.addInitScript(playHistory, history);
    await page.goto(path);
    await page.getByRole("banner").getByText("Live", { exact: true }).waitFor();
    await ready(page);
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(TARGET, `kaiba-${name}.png`), animations: "disabled" });
    await context.close();
    console.log(`kaiba-${name}.png`);
  }

  const strip = (page: Page) =>
    page.getByRole("banner").getByRole("link", { name: /^World, with the resources of the host.*CPU/s }).waitFor();
  /** The moment when the council found that edits could be lost, with the history in the settings. */
  const graph = async (page: Page) => {
    await page.locator('[data-node="issue:43"]').waitFor();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByLabel("Position in the history").fill(HAZARD_SEQ);
    await page.locator(".node-hazards").waitFor();
    await page.getByRole("button", { name: "Fit to screen" }).click();
    await page.mouse.move(0, 0);
    await strip(page);
  };
  const wide = { width: 1600, height: 640 };
  await take("graph-light", "light", wide, `${EPIC}/canvas`, graph);
  await take("graph-dark", "dark", wide, `${EPIC}/canvas`, graph);
  await take("epics", "light", { width: 1360, height: 560 }, `${URL}/epics`, async (page) => {
    await page.locator("[data-epic]").getByRole("button", { expanded: false }).click();
    await page.getByRole("link", { name: "Graph of example-app-42" }).waitFor();
    await strip(page);
  });
  await take("chat", "dark", { width: 1360, height: 800 }, `${EPIC}/chat/issue:43`, async (page) => {
    await page.getByRole("region", { name: "Session log" }).getByText("The store keeps its token").waitFor();
    await strip(page);
  });
  await take("world", "dark", { width: 1600, height: 1000 }, `${URL}/world`, async (page) => {
    await page.locator("[data-lease]").first().waitFor();
    await page.getByRole("region", { name: "Host" }).getByText("Example integrated GPU").waitFor();
    await strip(page);
  });
  await take("sequence", "light", { width: 1360, height: 802 }, `${EPIC}/sequence`, (page) =>
    page.getByRole("main").getByText("Discovery started").first().waitFor(),
  );
  await take("summary", "dark", { width: 1360, height: 968 }, `${EPIC}/summary`, (page) =>
    page.locator("[data-delta]").first().waitFor(),
  );
} finally {
  server.kill();
  await Promise.allSettled([server.exited, browser.close()]);
}

function freePort(): number {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = probe;
  probe.stop(true);
  if (port === undefined) throw new Error("There is no free port");
  return port;
}

async function ready(): Promise<void> {
  for (let attempt = 0; attempt < 50 && server.exitCode === null; attempt += 1) {
    const health = await fetch(`${URL}/api/health`).catch(() => undefined);
    if (health?.ok) return;
    await Bun.sleep(100);
  }
  throw new Error("The fixture server did not start");
}

/** The same calm curves every time, that end near the reading of the fixture. */
function at(reading: SystemSnapshot, step: number): SystemSnapshot {
  const wave = (base: number, swing: number, speed: number) =>
    base + swing * Math.sin(step / speed) + (swing / 3) * Math.sin(step * 1.7);
  return {
    ...reading,
    cpu: { ...reading.cpu, usagePercent: wave(37, 16, 5) },
    memory: { ...reading.memory, usedBytes: reading.memory.totalBytes * (wave(62, 5, 9) / 100) },
    gpus: reading.gpus.map((gpu, index) => ({
      ...gpu,
      utilizationPercent: wave(gpu.utilizationPercent, 18, 4 + index * 3),
    })),
  };
}

/** Runs in the page: a stream that has already sent a few minutes of readings, and stays open. */
function playHistory(readings: SystemSnapshot[]): void {
  const original = window.fetch.bind(window);
  window.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (!String(input).endsWith("/api/system/stream")) return original(input, init);
      const text = readings
        .map((reading) => `event: snapshot\ndata: ${JSON.stringify(reading)}\n\n`)
        .join("");
      const body = new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode(text)),
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
    original,
  );
}
