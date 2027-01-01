import type { WorldSnapshot } from "../../src/shared/contracts.ts";
import { BUSY } from "./cpu-queue.ts";
import { aLease, emulator, gateWait, GIB, graphicsCard, heldLease, minutesAgo, workload } from "./gate.ts";
import { SWEPT } from "./processes.ts";

const EPIC = "example-app-42";
const ours = (owner: string) => ({ owner, epic_id: EPIC });
const LAUNCH = `mcp:launch:${"0123456789abcdef".repeat(4)}`;
const held = (owner: string) => ({ ...ours(owner), changed: null });
const device = (name: string, serial: string, unheld: "expired" | null = null) => ({
  ...{ name, serial, started_at: minutesAgo(40), unheld },
  holder: unheld ? null : { ...ours("child:44"), source: "agent-world" as const },
});

/** A host on a busy evening: most parts of the world have something to show. */
export const BUSY_WORLD: Partial<WorldSnapshot> = {
  waits: [
    gateWait("first", emulator(), [], {
      ...ours("child:43"),
      blocked_by: [ours("child:44"), { owner: "example-mobile", epic_id: null }],
      since: minutesAgo(12),
    }),
    gateWait("second", aLease(), [], { ...ours("child:45"), blocked_by: [ours("coordinator")], since: minutesAgo(4) }),
  ],
  leases: [
    heldLease("child:44", { ...ours("child:44"), class: "emulators", scope: null, device: "emulator-5554" }),
    heldLease("example-mobile", { class: "emulators", scope: null, slot: 1, device: "emulator-5556" }),
    heldLease("coordinator", ours("coordinator")),
    heldLease("child:46", { ...ours("child:46"), class: "heavy-tmp-db", scope: null, need_bytes: 2 * GIB }),
  ],
  capacity: [
    { class: "emulators", used: 2, total: 2 },
    { class: "repo-release:example/app", used: 1, total: 1 },
  ],
  observed: [
    {
      class: "emulators",
      devices: [device("example-avd", "emulator-5554"), device("example-old-avd", "emulator-5556", "expired")],
    },
  ],
  gpus: [
    graphicsCard([
      { ...workload("example-render"), uses: [{ owner: LAUNCH, epic_id: null, changed: null }] },
      { ...workload("example-server"), activity: "active" },
      { ...workload("example-embedding"), bytes: 0, reserved_bytes: 9 * GIB, uses: [held("coordinator")] },
    ]),
    {
      ...graphicsCard([
        { ...workload("Example-Chat-35B-Q4_K_M"), uses: [{ owner: LAUNCH, epic_id: null, changed: null }] },
        { ...workload("Example-Vision-30B-Q4_K_M"), uses: [held("child:44")] },
        ...["example-browser", "example-desktop", "example-shell"].map((name) => ({ ...workload(name), activity: "idle" as const })),
      ]),
      ...{ id: "0000:02:00.0", name: "Example Integrated GPU" },
    },
  ],
  cpu: BUSY,
  processes: SWEPT,
};
