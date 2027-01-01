/**
 * The types of contracts/epic/v1/README.md, which is the source of truth and explains every field.
 * The page imports this file, so it takes only types from schemas.ts, which validates the documents.
 */

import type { EpicHealth } from "./health.ts";
import type { EpicEvent, EpicState, Handoff, Hazard, WorldSnapshot } from "./schemas.ts";
import type { EpicTruth } from "./truth.ts";
import type { NodeWait, WaitCounts, WaitMessage } from "./waits.ts";

export type {
  CouncilSeat,
  EpicEdge,
  EpicEvent,
  EpicInfo,
  EpicNode,
  EpicState,
  ExecutiveSummary,
  GpuChangeClaim,
  GpuClaim,
  GpuUseClaim,
  Handoff,
  HandoffPr,
  Hazard,
  LeaseFile,
  SummaryAsset,
  SummaryDelta,
  SummaryHealth,
  SummaryKpi,
  SummaryPr,
  SummaryShowcase,
  WaitFile,
  WaitResource,
  WorldAgents,
  WorldCpu,
  WorldCpuJob,
  WorldGpu,
  WorldGpuWorkload,
  WorldLease,
  WorldObserved,
  WorldObservedDevice,
  WorldProcess,
  WorldProcesses,
  WorldQuota,
  WorldSnapshot,
  WorldUsageWindow,
  WorldWait,
} from "./schemas.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export const EPIC_STATUSES = ["planned", "active", "blocked", "closed", "failed"] as const;
/** The standard phases in order. A state may name others. */
export const EPIC_PHASES = [
  "charter",
  "discovery",
  "blueprint",
  "execution",
  "release",
  "deploy",
  "acceptance",
  "closeout",
] as const;
export const RISK_TIERS = ["T1", "T2", "T3"] as const;
export const NODE_STATUSES = [
  "pending",
  "running",
  "waiting",
  "passed",
  "merged",
  "failed",
  "blocked",
  "skipped",
] as const;
export const NODE_TYPES = [
  "phase",
  "scout",
  "architect",
  "issue",
  "release",
  "deploy",
  "acceptance",
] as const;
export const EDGE_KINDS = ["depends_on", "feeds", "gates"] as const;
export const SEVERITIES = ["info", "warn", "error", "critical"] as const;
export const PROVENANCES = ["live", "backfill", "imported-github"] as const;
export const PR_STATES = ["open", "merged", "closed"] as const;
export const CI_STATES = ["pending", "passed", "failed", "none"] as const;
export const VERDICTS = ["PASS", "FAIL", "SKIPPED"] as const;
export const VOTES = ["PASS", "FAIL"] as const;
/** Every actor but `child:<issue-key>`. */
export const FIXED_ACTORS = [
  "user",
  "coordinator",
  "scout",
  "architect",
  "council",
  "ci",
  "github",
  "host",
] as const;
export const PAIRED_KINDS = [
  "scout",
  "architect",
  "wave",
  "council",
  "ci",
  "release",
  "deploy",
  "acceptance",
] as const;
export const SINGLE_KINDS = [
  "epic.started",
  "epic.phase",
  "epic.closed",
  "child.launched",
  "child.checkpoint",
  "child.stalled",
  "child.finished",
  "pr.opened",
  "pr.merged",
  "gate.passed",
  "gate.failed",
  "lease.acquired",
  "lease.released",
  "lease.reaped",
  "hazard.opened",
  "hazard.resolved",
  "handoff.written",
  "summary.published",
  "note",
] as const;

export type EpicStatus = (typeof EPIC_STATUSES)[number];
export type RiskTier = (typeof RISK_TIERS)[number];
export type NodeStatus = (typeof NODE_STATUSES)[number];
export type NodeType = (typeof NODE_TYPES)[number];
export type EdgeKind = (typeof EDGE_KINDS)[number];
export type Severity = (typeof SEVERITIES)[number];
export type Provenance = (typeof PROVENANCES)[number];
export type PrState = (typeof PR_STATES)[number];
export type CiState = (typeof CI_STATES)[number];
export type Verdict = (typeof VERDICTS)[number];
export type Vote = (typeof VOTES)[number];
export type Actor = (typeof FIXED_ACTORS)[number] | `child:${string}`;
export type PairedKind = (typeof PAIRED_KINDS)[number];
export type EventKind = `${PairedKind}.${"started" | "finished"}` | (typeof SINGLE_KINDS)[number];

export const EVENT_KINDS: readonly EventKind[] = [
  ...PAIRED_KINDS.flatMap((kind) => [`${kind}.started`, `${kind}.finished`] as const),
  ...SINGLE_KINDS,
];

export const TERMINAL_NODE_STATUSES: readonly NodeStatus[] = [
  "passed",
  "merged",
  "failed",
  "skipped",
];

/**
 * In the routes of a node, this stands for the agent that runs the whole epic. It is no node of the state, and
 * no node can have this ID.
 */
export const ORCHESTRATOR_NODE = "orchestrator";

export const EPIC_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const NODE_ID_PATTERN = new RegExp(`^(?:${NODE_TYPES.join("|")}):[a-z0-9][a-z0-9._-]{0,63}$`);
export const REPO_PATTERN = /^[a-z0-9_.-]{1,39}\/[a-z0-9_.-]{1,100}$/;
export const ASSET_NAME_PATTERN = /^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,99}\.(?:png|jpg|webp|svg)$/;

/** Their leases have the scope `<owner>/<repo>`. The other classes have none. */
export const SCOPED_LEASE_CLASSES = ["repo-release", "repo-migration"] as const;
export const LEASE_CLASSES = [
  "emulators",
  "heavy-tmp-db",
  ...SCOPED_LEASE_CLASSES,
] as const;
export type LeaseClass = (typeof LEASE_CLASSES)[number];
/** The classes that allow a number of leases. Temp databases go by the free space instead. */
export const COUNTED_LEASE_CLASSES: readonly LeaseClass[] = LEASE_CLASSES.filter(
  (leaseClass) => leaseClass !== "heavy-tmp-db",
);
/** The serial that `adb devices` shows for an emulator. */
export const EMULATOR_SERIAL_PATTERN = /^emulator-[0-9]{4,5}$/;

/** Lease classes whose live process usage is also probed directly on the host. */
export const OBSERVED_CLASSES = ["emulators"] as const;
export type ObservedClass = (typeof OBSERVED_CLASSES)[number];

/** Providers whose running agents are counted on the host, named as in `PROVIDERS.md`. */
export const AGENT_PROVIDERS = ["antigravity", "claudeAgent", "codex", "opencode"] as const;
export type AgentProvider = (typeof AGENT_PROVIDERS)[number];

export interface HealthResponse {
  ok: boolean;
  service: "kaiba";
  version: string;
  db: "ok" | "error";
}

export interface EpicListItem {
  epic_id: string;
  repo: string;
  title: string;
  status: EpicStatus;
  phase: string;
  provenance: Provenance;
  started_at: string | null;
  updated_at: string;
  closed_at: string | null;
  last_seq: number;
  /** By the observed status, as in `EpicTruth`. So are `status`, `closed_at` and `prs`. */
  nodes: Record<NodeStatus, number>;
  /** Nodes by the state of their latest PR. */
  prs: Record<PrState, number>;
  open_hazards: number;
  has_summary: boolean;
  waits: WaitCounts;
  health: EpicHealth;
  /** The `t3-thread://` link of the agent that runs the epic: as the epic records it, else as it was found. */
  orchestrator_url: string | null;
  /** The logo of the repo, or null when its checkout has none. */
  icon_url: string | null;
}

export interface EpicListResponse {
  epics: EpicListItem[];
}

/** `POST /api/refresh`, after everything was read again. */
export interface RefreshResponse {
  ok: true;
  refreshed_at: string;
}

export interface EpicDetail {
  state: EpicState;
  /** The latest line of each hazard, in the order they were opened. */
  hazards: Hazard[];
  handoffs: Handoff[];
  has_summary: boolean;
  /** In the order of their nodes. */
  waits: NodeWait[];
  /** The latest one of each node. */
  wait_messages: WaitMessage[];
  /**
   * False from the start of the server until it has read all about every node that can wait, or has tried
   * that for some minutes. Until then, `level` can be too low, and a wait can be missing.
   */
  waits_ready: boolean;
  /** What the agents and GitHub say. `state` is what the event log says. */
  truth: EpicTruth;
  health: EpicHealth;
}

export interface EventPage {
  events: EpicEvent[];
  /** The last `seq` of the whole epic, not of this page. */
  last_seq: number;
  has_more: boolean;
}

/** Whether the one who asks may write. It never names a login. */
export interface AccessResponse {
  can_write: boolean;
  /** From this machine, or over Tailscale. */
  via: "local" | "tailnet";
  /** Why not, or null. */
  reason: string | null;
}

export interface ErrorResponse {
  error: string;
}

export const MAX_EVENT_PAGE = 1000;
/** Milliseconds between two comment lines on `/api/stream`, at most. */
export const STREAM_HEARTBEAT_MS = 15_000;

/** The `event:` names of `/api/stream` and their data. */
export interface StreamEvents {
  "epic.event": EpicEvent;
  "epic.changed": { epic_id: string; last_seq: number };
  /** The waits, the truth or the health are others. That comes without an event of the epic. */
  "waits.changed": { epic_id: string };
  world: WorldSnapshot;
}
