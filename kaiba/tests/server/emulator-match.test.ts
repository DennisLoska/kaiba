import { describe, expect, test } from "bun:test";
import type { RunningEmulator } from "../../server/observed.ts";
import { matchEmulators } from "../../server/world.ts";
import type { WorldLease } from "../../src/shared/contracts.ts";

const NOW = "2026-01-05T11:15:00.000Z";
const STARTED = "2026-01-05T10:00:00.000Z";

const emulator = (change: Partial<RunningEmulator> = {}): RunningEmulator => ({
  name: "example-avd",
  serial: "emulator-5554",
  started_at: STARTED,
  ...change,
});
const live = (owner: string, device: string | null, change: Partial<WorldLease> = {}): WorldLease => ({
  class: "emulators",
  scope: null,
  slot: 0,
  owner,
  epic_id: null,
  acquired_at: "2026-01-05T09:59:00.000Z",
  expires_at: "2026-01-05T11:45:00.000Z",
  stale: false,
  source: "agent-world",
  device,
  need_bytes: null,
  ...change,
});
const expired = (device: string, expiresAt = "2026-01-05T10:30:00.000Z") =>
  live("late", device, { stale: true, expires_at: expiresAt });
/** Its time is not over, so it can only be stale because its process is gone. */
const abandoned = (device: string) => live("gone", device, { stale: true, source: "emu-pool" });

/** The owner that holds each device, or the reason why nobody does. */
const match = (emulators: RunningEmulator[], leases: WorldLease[]) =>
  matchEmulators(emulators, leases, NOW).map(({ holder, unheld }) => holder?.owner ?? unheld);

describe("matchEmulators", () => {
  test("a live lease that names the serial is the holder", () => {
    const lease = live("child:43", "emulator-5554", { epic_id: "example-app-42" });
    expect(matchEmulators([emulator()], [lease], NOW)).toEqual([
      {
        ...emulator(),
        holder: { owner: "child:43", epic_id: "example-app-42", source: "agent-world" },
        unheld: null,
      },
    ]);
  });

  test("a live lease wins over a stale one and over one without a device", () => {
    const leases = [expired("emulator-5554"), live("nameless", null), live("holder", "emulator-5554")];
    expect(match([emulator()], leases)).toEqual(["holder"]);
  });

  test("two leases and two devices: each has its own holder", () => {
    const devices = [emulator(), emulator({ serial: "emulator-5556" })];
    const leases = [live("b", "emulator-5556"), live("a", "emulator-5554")];
    expect(match(devices, leases)).toEqual(["a", "b"]);
  });

  test("two leases and three devices: the one that no lease names has none", () => {
    const devices = ["5554", "5556", "5558"].map((port) => emulator({ serial: `emulator-${port}` }));
    const leases = [live("a", "emulator-5556"), live("b", "emulator-5558")];
    expect(match(devices, leases)).toEqual(["no-lease", "a", "b"]);
  });

  test("two live leases for one device: the first of the snapshot, on every tick", () => {
    const leases = [live("a", "emulator-5554"), live("b", "emulator-5554", { source: "emu-pool" })];
    expect(match([emulator()], leases)).toEqual(["a"]);
  });

  test("a stale lease says whether its time or its process ended", () => {
    expect(match([emulator()], [expired("emulator-5554")])).toEqual(["expired"]);
    expect(match([emulator()], [abandoned("emulator-5554")])).toEqual(["holder-gone"]);
    // It ends at this very moment.
    expect(match([emulator()], [expired("emulator-5554", NOW)])).toEqual(["expired"]);
    // A stale lease names it, so another one without a device is not needed to explain it.
    expect(match([emulator()], [expired("emulator-5554"), live("nameless", null)])).toEqual(["expired"]);
  });

  test("the stale lease that ends last counts", () => {
    const leases = [expired("emulator-5554"), abandoned("emulator-5554")];
    expect(match([emulator()], leases)).toEqual(["holder-gone"]);
    expect(match([emulator()], leases.toReversed())).toEqual(["holder-gone"]);
  });

  test("a lease that ended before the emulator started was for another one", () => {
    const device = "emulator-5554";
    expect(match([emulator()], [expired(device, "2026-01-05T09:59:59.999Z")])).toEqual(["no-lease"]);
    expect(match([emulator()], [expired(device, STARTED)])).toEqual(["expired"]);
    // Without a start, the lease that names it is still the best answer.
    expect(match([emulator({ started_at: null })], [expired(device)])).toEqual(["expired"]);
  });

  test("a live lease without a device leaves every other device unclear", () => {
    const devices = [emulator(), emulator({ serial: "emulator-5556" }), emulator({ serial: null })];
    const leases = [live("a", "emulator-5554"), live("nameless", null)];
    expect(match(devices, leases)).toEqual(["a", "unclear", "unclear"]);
  });

  test("a device without a serial is unclear only while a live lease names one that does not run", () => {
    const devices = [emulator({ serial: null }), emulator({ serial: "emulator-5556" })];
    expect(match(devices, [live("a", "emulator-5554")])).toEqual(["unclear", "no-lease"]);
    expect(match(devices, [live("a", "emulator-5556")])).toEqual(["no-lease", "a"]);
    expect(match(devices, [expired("emulator-5554")])).toEqual(["no-lease", "no-lease"]);
  });

  test("a lease of another class or a stale one without a device explains nothing", () => {
    const leases = [live("db", null, { class: "heavy-tmp-db" }), live("x", null, { stale: true })];
    expect(match([emulator()], leases)).toEqual(["no-lease"]);
    expect(match([], leases)).toEqual([]);
  });
});
