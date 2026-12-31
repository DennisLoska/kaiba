/**
 * The types of contracts/epic/v1/README.md, which is the source of truth and explains every field.
 * This file has no dependencies, so the page can import it. Validation lives in schemas.ts.
 */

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

export const EPIC_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const NODE_ID_PATTERN = new RegExp(`^(?:${NODE_TYPES.join("|")}):[a-z0-9][a-z0-9._-]{0,63}$`);
export const REPO_PATTERN = /^[a-z0-9_.-]{1,39}\/[a-z0-9_.-]{1,100}$/;
export const ASSET_NAME_PATTERN = /^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,99}\.(?:png|jpg|webp|svg)$/;

export interface EpicEvent {
  v: 1;
  id: string;
  epic_id: string;
  seq: number;
  ts: string;
  kind: EventKind;
  actor: Actor;
  target?: Actor;
  node?: string;
  severity: Severity;
  summary: string;
  provenance: Provenance;
  /** An RFC 7386 merge patch with the top-level keys `epic`, `nodes` and `edges`. */
  patch: JsonObject;
  data: JsonObject;
}

export interface EpicInfo {
  title: string;
  repo: string;
  issue: number;
  url: string;
  status: EpicStatus;
  phase: string;
  risk_tier?: RiskTier;
  default_branch?: string;
  safety_tag?: string;
  final_sha?: string;
  started_at?: string;
  closed_at?: string;
  provenance: Provenance;
  charter?: JsonObject;
  baselines?: JsonObject;
}

export interface CouncilSeat {
  seat: string;
  model: string;
  vote?: Vote;
}

export interface EpicNode {
  type: NodeType;
  label: string;
  status: NodeStatus;
  wave?: number;
  repo?: string;
  url?: string;
  role?: string;
  model?: string;
  owned_paths?: string[];
  started_at?: string;
  ended_at?: string;
  activity?: string;
  thread?: { url: string; status: string };
  /** The latest PR of the node. Its handoff lists all of them. */
  pr?: { number: number; url: string; head_sha: string; merge_sha?: string; state: PrState };
  council?: {
    round: number;
    cap?: number;
    verdict?: Verdict;
    head_sha?: string;
    seats?: CouncilSeat[];
  };
  ci?: { state: CiState; url?: string; head_sha?: string };
}

export interface EpicEdge {
  kind: EdgeKind;
}

/** `fold(events)`. It never contains null: an absent field is unknown. */
export interface EpicState {
  v: 1;
  epic_id: string;
  seq: number;
  updated_at: string;
  epic: EpicInfo;
  nodes: Record<string, EpicNode>;
  /** Keyed by `<node ID>-><node ID>`. */
  edges: Record<string, EpicEdge>;
}

export interface Hazard {
  v: 1;
  hazard_id: string;
  epic_id: string;
  ts: string;
  category: string;
  severity: Severity;
  status: "open" | "resolved";
  node: string | null;
  summary: string;
  evidence: JsonObject;
  mitigation: string | null;
}

export interface HandoffPr {
  number: number;
  url: string;
  head_sha: string;
  verification: { cmd: string; exit_code: number; summary: string }[];
  council: { round: number; verdict: Verdict; head_sha: string } | null;
  ci: { state: CiState; url: string | null };
  backlog: string[];
}

export interface Handoff {
  v: 1;
  epic_id: string;
  /** The issue key, also for a number. */
  issue: string;
  repo: string;
  status: "ready" | "blocked" | "interrupted";
  thread_url: string | null;
  /** At most 2. */
  prs: HandoffPr[];
  blockers: string[];
  resources_released: boolean;
  notes: string;
  ts: string;
}

export interface SummaryKpi {
  label: string;
  value: string | number;
  unit: string | null;
  tone: "neutral" | "good" | "warn" | "bad";
}

export interface SummaryDelta {
  metric: string;
  before: number;
  after: number;
  unit: string | null;
  better: "lower" | "higher" | "neutral";
}

export interface SummaryPr {
  issue: string | null;
  repo: string;
  number: number;
  url: string;
  title: string;
  merge_sha: string | null;
  council_rounds: number | null;
  ci: CiState;
  backlog: string[];
}

export interface SummaryHealth {
  service: string;
  url: string | null;
  status: "ok" | "down" | "unknown";
  checked_at: string | null;
}

export interface SummaryShowcase {
  /** The name of an entry in `assets`. */
  asset: string;
  caption: string;
  alt: string;
  theme: "light" | "dark" | "any";
}

export interface SummaryAsset {
  name: string;
  sha256: string;
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  bytes: number;
  width: number | null;
  height: number | null;
}

export interface ExecutiveSummary {
  v: 1;
  epic_id: string;
  title: string;
  status: "shipped" | "partial" | "aborted";
  provenance: Provenance;
  pitch: string;
  repos: string[];
  safety_tag: string | null;
  final_sha: string | null;
  closed_at: string | null;
  kpis: SummaryKpi[];
  deltas: SummaryDelta[];
  merged_prs: SummaryPr[];
  breakthroughs: { title: string; body: string }[];
  health: SummaryHealth[];
  showcase: SummaryShowcase[];
  assets: SummaryAsset[];
  owner_notes: string[];
}

export const LEASE_CLASSES = [
  "emulators",
  "heavy-tmp-db",
  "gpu-lmstudio",
  "repo-release",
  "repo-migration",
] as const;
export type LeaseClass = (typeof LEASE_CLASSES)[number];

/** `lease.json` in a directory below `agent-world/leases/`. */
export interface LeaseFile {
  v: 1;
  class: LeaseClass;
  /** `<owner>/<repo>` for the two repo classes, otherwise null. */
  scope: string | null;
  slot: number;
  owner: string;
  epic_id: string | null;
  pid: number | null;
  acquired_at: string;
  renewed_at: string;
  expires_at: string;
}

export interface WorldLease {
  class: LeaseClass;
  scope: string | null;
  slot: number;
  owner: string;
  epic_id: string | null;
  acquired_at: string;
  expires_at: string;
  stale: boolean;
  source: "agent-world" | "emu-pool";
}

export interface WorldQuota {
  pool: string;
  provider: string;
  exhausted_at: string;
  retry_after: string;
  note: string;
  state: "exhausted" | "recovered";
}

/** Unavailable readings are `null` or `unknown`, never zero. */
export interface WorldSnapshot {
  ts: string;
  leases: WorldLease[];
  /** `class` is `<class>:<scope>` for a lease class with a scope. */
  capacity: { class: string; used: number; total: number }[];
  tmp: { total_bytes: number; used_bytes: number; used_percent: number } | null;
  postgres: "accepting" | "rejecting" | "no-response" | "unknown";
  quota: WorldQuota[];
}

export interface HealthResponse {
  ok: boolean;
  service: "prime";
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
  nodes: Record<NodeStatus, number>;
  /** Nodes by the state of their latest PR. */
  prs: Record<PrState, number>;
  open_hazards: number;
  has_summary: boolean;
}

export interface EpicListResponse {
  epics: EpicListItem[];
}

export interface EpicDetail {
  state: EpicState;
  /** The latest line of each hazard, in the order they were opened. */
  hazards: Hazard[];
  handoffs: Handoff[];
  has_summary: boolean;
}

export interface EventPage {
  events: EpicEvent[];
  /** The last `seq` of the whole epic, not of this page. */
  last_seq: number;
  has_more: boolean;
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
  world: WorldSnapshot;
}
