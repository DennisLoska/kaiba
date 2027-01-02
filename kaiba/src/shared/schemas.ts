import {
  type Actor,
  AGENT_PROVIDERS,
  ASSET_NAME_PATTERN,
  CI_STATES,
  EDGE_KINDS,
  EMULATOR_SERIAL_PATTERN,
  EPIC_ID_PATTERN,
  EPIC_STATUSES,
  EVENT_KINDS,
  FIXED_ACTORS,
  type JsonObject,
  LEASE_CLASSES,
  NODE_ID_PATTERN,
  NODE_STATUSES,
  NODE_TYPES,
  OBSERVED_CLASSES,
  PR_STATES,
  PROVENANCES,
  REPO_PATTERN,
  RISK_TIERS,
  SCOPED_LEASE_CLASSES,
  SEVERITIES,
  VERDICTS,
  VOTES,
} from "./contracts.ts";
import { DRAFT_ID_PATTERN, LAUNCH_STATES, PROJECT_ID_PATTERN } from "./launch.ts";

/** Throws a SchemaError when `value` is not a `T`. The optional field only carries the type. */
export interface Schema<T> {
  (value: unknown, path: string): void;
  type?: T;
}

/** `object` makes the key of such a field optional. `optional` only marks the type, like `type`. */
interface OptionalSchema<T> extends Schema<T> {
  optional?: true;
}

type Infer<S> = S extends Schema<infer T> ? T : never;
type Simplify<T> = { [K in keyof T]: T[K] };
type IsOptional<S> = "optional" extends keyof S ? true : false;
type InferFields<F> = Simplify<
  { [K in keyof F as IsOptional<F[K]> extends true ? never : K]: Infer<F[K]> } & {
    [K in keyof F as IsOptional<F[K]> extends true ? K : never]?: Infer<F[K]>;
  }
>;

export class SchemaError extends Error {
  override name = "SchemaError";
}

/** Returns `value` unchanged, unknown fields included, or throws a SchemaError. */
export function parse<T>(schema: Schema<T>, value: unknown): T {
  schema(value, "");
  return value as T;
}

function check<T>(expected: string, accepts: (value: unknown) => boolean): Schema<T> {
  return (value, path) => {
    if (!accepts(value)) throw new SchemaError(`${path || "document"}: expected ${expected}`);
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const at = (path: string, key: string) => (path ? `${path}.${key}` : key);

const string = check<string>("a string", (value) => typeof value === "string");
const boolean = check<boolean>("true or false", (value) => typeof value === "boolean");
const number = check<number>("a number", Number.isFinite);
const count = check<number>("an integer from 0", (value) => Number.isInteger(value) && Number(value) >= 0);
const positive = check<number>("an integer from 1", (value) => Number.isInteger(value) && Number(value) >= 1);
const integer = check<number>("an integer", Number.isInteger);
const jsonObject = check<JsonObject>("an object", isObject);
const version = check<1>("1", (value) => value === 1);

function matching<T extends string = string>(expected: string, pattern: RegExp): Schema<T> {
  return check<T>(expected, (value) => typeof value === "string" && pattern.test(value));
}

/** Date.parse turns February 30 into March 2, which Python rejects. */
function isRealTime(text: string): boolean {
  const ms = Date.parse(text);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === text;
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const time = check<string>(
  "a time like 2026-01-02T03:04:05.678Z",
  (value) => typeof value === "string" && TIME.test(value) && isRealTime(value),
);
const uuid = matching("a UUID", /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const sha = matching("a 40-digit SHA", /^[0-9a-f]{40}$/);
const slug = matching("a slug", EPIC_ID_PATTERN);
const repo = matching("a repo like example/app", REPO_PATTERN);
const nodeId = matching("a node ID like issue:43", NODE_ID_PATTERN);
const assetName = matching("an asset name like chart.png", ASSET_NAME_PATTERN);
const actor = check<Actor>("an actor", (value) => {
  if (typeof value !== "string") return false;
  if (value.startsWith("child:")) return EPIC_ID_PATTERN.test(value.slice("child:".length));
  return (FIXED_ACTORS as readonly string[]).includes(value);
});

function oneOf<const T extends string>(values: readonly T[]): Schema<T> {
  return check<T>(`one of ${values.join(", ")}`, (value) => values.includes(value as T));
}

function nullable<T>(schema: Schema<T>): Schema<T | null> {
  return (value, path) => {
    if (value !== null) schema(value, path);
  };
}

function optional<T>(schema: Schema<T>): OptionalSchema<T> {
  return (value, path) => {
    if (value !== undefined) schema(value, path);
  };
}

function array<T>(schema: Schema<T>, max = Number.POSITIVE_INFINITY): Schema<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) throw new SchemaError(`${path}: expected an array`);
    if (value.length > max) throw new SchemaError(`${path}: expected at most ${max} entries`);
    for (const [index, item] of value.entries()) schema(item, `${path}[${index}]`);
  };
}

function record<T>(key: Schema<string>, schema: Schema<T>): Schema<Record<string, T>> {
  return (value, path) => {
    jsonObject(value, path);
    for (const [name, item] of Object.entries(value as object)) {
      key(name, at(path, name));
      schema(item, at(path, name));
    }
  };
}

/** The exported types are inferred from these fields, so types and schemas cannot drift apart. */
function object<F extends Record<string, Schema<unknown>>>(fields: F): Schema<InferFields<F>> {
  const entries = Object.entries(fields);
  return (value, path) => {
    jsonObject(value, path);
    for (const [name, schema] of entries) {
      schema((value as Record<string, unknown>)[name], at(path, name));
    }
  };
}

const edgeId = check<string>("an edge ID like issue:42->issue:43", (value) => {
  const ends = String(value).split("->");
  return ends.length === 2 && ends.every((end) => NODE_ID_PATTERN.test(end));
});

// Null deletes, so any part of a patch may be null. epicStateSchema checks what the fold makes of it.
const patchFields: Record<string, Schema<unknown>> = {
  epic: jsonObject,
  nodes: record(nodeId, nullable(jsonObject)),
  edges: record(edgeId, nullable(jsonObject)),
};
const patch: Schema<JsonObject> = (value, path) => {
  jsonObject(value, path);
  for (const [name, part] of Object.entries(value as object)) {
    const schema = Object.hasOwn(patchFields, name) ? patchFields[name] : undefined;
    if (!schema) throw new SchemaError(`${at(path, name)}: expected only epic, nodes and edges`);
    schema(part, at(path, name));
  }
  noNullInArrays(value, path, false);
};

/** A merge patch would carry such a null into the state, which never contains one. */
function noNullInArrays(value: unknown, path: string, inArray: boolean): void {
  if (value === null && inArray) throw new SchemaError(`${path}: expected no null inside an array`);
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) noNullInArrays(item, `${path}[${index}]`, true);
  } else if (isObject(value)) {
    for (const [name, item] of Object.entries(value)) noNullInArrays(item, at(path, name), inArray);
  }
}

export type EpicEvent = Infer<typeof epicEventSchema>;
export const epicEventSchema = object({
  v: version,
  id: uuid,
  epic_id: slug,
  seq: positive,
  ts: time,
  kind: oneOf(EVENT_KINDS),
  actor,
  target: optional(actor),
  node: optional(nodeId),
  severity: oneOf(SEVERITIES),
  summary: string,
  provenance: oneOf(PROVENANCES),
  /** An RFC 7386 merge patch with the top-level keys `epic`, `nodes` and `edges`. */
  patch,
  data: jsonObject,
});

export type EpicInfo = Infer<typeof epicInfo>;
const epicInfo = object({
  title: string,
  repo,
  issue: positive,
  url: string,
  status: oneOf(EPIC_STATUSES),
  phase: slug,
  risk_tier: optional(oneOf(RISK_TIERS)),
  default_branch: optional(string),
  safety_tag: optional(string),
  final_sha: optional(sha),
  started_at: optional(time),
  closed_at: optional(time),
  provenance: oneOf(PROVENANCES),
  /** The thread of the agent that runs the epic. */
  orchestrator_url: optional(string),
  charter: optional(jsonObject),
  baselines: optional(jsonObject),
});

export type CouncilSeat = Infer<typeof councilSeat>;
const councilSeat = object({ seat: string, model: string, vote: optional(oneOf(VOTES)) });

export type EpicNode = Infer<typeof epicNode>;
const epicNode = object({
  type: oneOf(NODE_TYPES),
  label: string,
  status: oneOf(NODE_STATUSES),
  wave: optional(count),
  repo: optional(repo),
  url: optional(string),
  role: optional(string),
  model: optional(string),
  owned_paths: optional(array(string)),
  started_at: optional(time),
  ended_at: optional(time),
  activity: optional(string),
  thread: optional(object({ url: string, status: string })),
  /** The latest PR of the node. Its handoff lists all of them. */
  pr: optional(
    object({
      number: positive,
      url: string,
      head_sha: sha,
      merge_sha: optional(sha),
      state: oneOf(PR_STATES),
    }),
  ),
  council: optional(
    object({
      round: positive,
      cap: optional(positive),
      verdict: optional(oneOf(VERDICTS)),
      head_sha: optional(sha),
      seats: optional(array(councilSeat)),
    }),
  ),
  ci: optional(object({ state: oneOf(CI_STATES), url: optional(string), head_sha: optional(sha) })),
});

export type EpicEdge = Infer<typeof epicEdge>;
const epicEdge = object({ kind: oneOf(EDGE_KINDS) });

/** `fold(events)`. It never contains null: an absent field is unknown. */
export type EpicState = Infer<typeof epicStateSchema>;
export const epicStateSchema = object({
  v: version,
  epic_id: slug,
  seq: positive,
  updated_at: time,
  epic: epicInfo,
  nodes: record(nodeId, epicNode),
  /** Keyed by `<node ID>-><node ID>`. */
  edges: record(edgeId, epicEdge),
});

export type Hazard = Infer<typeof hazardSchema>;
export const hazardSchema = object({
  v: version,
  hazard_id: uuid,
  epic_id: slug,
  ts: time,
  category: slug,
  severity: oneOf(SEVERITIES),
  status: oneOf(["open", "resolved"]),
  node: nullable(nodeId),
  summary: string,
  evidence: jsonObject,
  mitigation: nullable(string),
});

export type HandoffPr = Infer<typeof handoffPr>;
const handoffPr = object({
  number: positive,
  url: string,
  head_sha: sha,
  verification: array(object({ cmd: string, exit_code: integer, summary: string })),
  council: nullable(object({ round: positive, verdict: oneOf(VERDICTS), head_sha: sha })),
  ci: object({ state: oneOf(CI_STATES), url: nullable(string) }),
  backlog: array(string),
});

export type Handoff = Infer<typeof handoffSchema>;
export const handoffSchema = object({
  v: version,
  epic_id: slug,
  /** The issue key, also for a number. */
  issue: slug,
  repo,
  status: oneOf(["ready", "blocked", "interrupted"]),
  thread_url: nullable(string),
  prs: array(handoffPr, 2),
  blockers: array(string),
  resources_released: boolean,
  notes: string,
  ts: time,
});

export type SummaryKpi = Infer<typeof summaryKpi>;
const summaryKpi = object({
  label: string,
  value: check<string | number>(
    "a string or a number",
    (value) => typeof value === "string" || Number.isFinite(value),
  ),
  unit: nullable(string),
  tone: oneOf(["neutral", "good", "warn", "bad"]),
});

export type SummaryDelta = Infer<typeof summaryDelta>;
const summaryDelta = object({
  metric: string,
  before: number,
  after: number,
  unit: nullable(string),
  better: oneOf(["lower", "higher", "neutral"]),
});

export type SummaryPr = Infer<typeof summaryPr>;
const summaryPr = object({
  issue: nullable(slug),
  repo,
  number: positive,
  url: string,
  title: string,
  merge_sha: nullable(sha),
  council_rounds: nullable(count),
  ci: oneOf(CI_STATES),
  backlog: array(string),
});

export type SummaryHealth = Infer<typeof summaryHealth>;
const summaryHealth = object({
  service: string,
  url: nullable(string),
  status: oneOf(["ok", "down", "unknown"]),
  checked_at: nullable(time),
});

export type SummaryShowcase = Infer<typeof summaryShowcase>;
const summaryShowcase = object({
  /** The name of an entry in `assets`. */
  asset: assetName,
  caption: string,
  alt: string,
  theme: oneOf(["light", "dark", "any"]),
});

export type SummaryAsset = Infer<typeof summaryAsset>;
const summaryAsset = object({
  name: assetName,
  sha256: matching("a SHA-256 hash", /^[0-9a-f]{64}$/),
  mime: oneOf(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]),
  bytes: count,
  width: nullable(count),
  height: nullable(count),
});

export type ExecutiveSummary = Infer<typeof summaryFields>;
const summaryFields = object({
  v: version,
  epic_id: slug,
  title: string,
  status: oneOf(["shipped", "partial", "aborted"]),
  provenance: oneOf(PROVENANCES),
  pitch: string,
  repos: array(repo),
  safety_tag: nullable(string),
  final_sha: nullable(sha),
  closed_at: nullable(time),
  kpis: array(summaryKpi),
  deltas: array(summaryDelta),
  merged_prs: array(summaryPr),
  breakthroughs: array(object({ title: string, body: string })),
  health: array(summaryHealth),
  showcase: array(summaryShowcase),
  assets: array(summaryAsset),
  owner_notes: array(string),
});

const MIME_TYPES: Record<string, SummaryAsset["mime"]> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
};

export const executiveSummarySchema: Schema<ExecutiveSummary> = (value, path) => {
  summaryFields(value, path);
  const { assets, showcase } = value as ExecutiveSummary;
  const names = new Set<string>();
  for (const [index, { name, mime }] of assets.entries()) {
    const asset = at(path, `assets[${index}]`);
    if (names.has(name)) throw new SchemaError(`${asset}.name: expected a unique name`);
    names.add(name);
    const expected = MIME_TYPES[name.slice(name.lastIndexOf(".") + 1)];
    if (mime !== expected) throw new SchemaError(`${asset}.mime: expected ${expected}`);
  }
  for (const [index, { asset }] of showcase.entries()) {
    if (names.has(asset)) continue;
    throw new SchemaError(`${at(path, `showcase[${index}]`)}.asset: expected the name of an asset`);
  }
};

/** Characters, not UTF-16 units, because epic-gate counts them in Python. */
const shortText = check<string>(
  "a string of 1 to 100 characters",
  (value) => typeof value === "string" && value.length >= 1 && [...value].length <= 100,
);
const emulatorSerial = matching("a serial like emulator-5554", EMULATOR_SERIAL_PATTERN);
const leaseSource = oneOf(["agent-world", "emu-pool"]);
const baseLeaseFields = {
  class: oneOf(LEASE_CLASSES),
  /** `<owner>/<repo>` for the two repo classes, otherwise null. */
  scope: nullable(string),
  slot: count,
  owner: shortText,
  epic_id: nullable(slug),
};

/** The scoped classes need a scope, and the others have none. */
function withLeaseScope<T extends Pick<WorldLease, "class" | "scope">>(
  schema: Schema<T>,
): Schema<T> {
  return (value, path) => {
    schema(value, path);
    const { class: name, scope } = value as T;
    const scoped = (SCOPED_LEASE_CLASSES as readonly string[]).includes(name);
    if (scoped) repo(scope, at(path, "scope"));
    else if (scope !== null) throw new SchemaError(`${at(path, "scope")}: expected null`);
  };
}

const leaseFields = object({
  v: version,
  ...baseLeaseFields,
  pid: nullable(positive),
  acquired_at: time,
  renewed_at: time,
  expires_at: time,
  /** Only for `emulators`. Files of older versions have neither this nor the next one. */
  device: optional(nullable(emulatorSerial)),
  /** Only for `heavy-tmp-db`. */
  need_bytes: optional(nullable(positive)),
});
/** `lease.json` in a directory below `agent-world/leases/`. */
export type LeaseFile = Infer<typeof leaseFields>;
export const leaseFileSchema = withLeaseScope(leaseFields);

const pciAddress = matching(
  "a PCI address like 0000:03:00.0",
  /^(?:[0-9a-f]{4}|[1-9a-f][0-9a-f]{4,7}):[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/,
);
/** Who has or wants something: the owner and the epic together. */
const holderFields = { owner: shortText, epic_id: nullable(slug) };
const gpuChangeFields = {
  ...holderFields,
  state: oneOf(["pending", "held"]),
  reason: oneOf(["no-room", "reconfigure", "wedged"]),
  note: matching("a string that is not blank", /\S/),
};
const baseGpuClaimFields = {
  v: version,
  pool: pciAddress,
  /** The name of a workload. */
  target: shortText,
  acquired_at: time,
  renewed_at: time,
  expires_at: time,
};

export type GpuUseClaim = Infer<typeof gpuUseClaim>;
const gpuUseClaim = object({
  ...baseGpuClaimFields,
  ...holderFields,
  type: oneOf(["use"]),
  need_bytes: nullable(count),
  measured_bytes: nullable(count),
});
export type GpuChangeClaim = Infer<typeof gpuChangeClaim>;
const gpuChangeClaim = object({
  ...baseGpuClaimFields,
  ...gpuChangeFields,
  type: oneOf(["change"]),
});
const gpuClaimType = object({ type: oneOf(["use", "change"]) });
/** A file in `agent-world/gpu/`. */
export type GpuClaim = GpuUseClaim | GpuChangeClaim;
export const gpuClaimSchema: Schema<GpuClaim> = (value, path) => {
  gpuClaimType(value, path);
  const { type } = value as GpuClaim;
  (type === "use" ? gpuUseClaim : gpuChangeClaim)(value, path);
};

const leaseResource = withLeaseScope(
  object({
    kind: oneOf(["lease"]),
    class: oneOf(LEASE_CLASSES),
    scope: nullable(string),
    device: nullable(emulatorSerial),
    need_bytes: nullable(positive),
  }),
);
const gpuResource = object({
  kind: oneOf(["gpu"]),
  type: oneOf(["use", "change"]),
  pool: pciAddress,
  target: shortText,
  need_bytes: nullable(count),
});
const resourceKind = object({ kind: oneOf(["lease", "gpu"]) });
/** What an agent asks `epic-gate` for, or what it holds. */
export type WaitResource = Infer<typeof leaseResource> | Infer<typeof gpuResource>;
const waitResource: Schema<WaitResource> = (value, path) => {
  resourceKind(value, path);
  const { kind } = value as WaitResource;
  (kind === "lease" ? leaseResource : gpuResource)(value, path);
};
const waitFields = {
  ...holderFields,
  resource: waitResource,
  reason: oneOf(["device", "full", "space", "change", "loading", "no-room", "in-use", "turn"]),
  blocked_by: array(object(holderFields)),
  deadlock: nullable(
    object({
      /** Each agent waits for its `resource`, which the next one holds. */
      cycle: array(object({ ...holderFields, resource: waitResource })),
      /** What the first agent has to release. */
      release: array(waitResource),
    }),
  ),
  since: time,
  asked_at: time,
  expires_at: time,
};
/** A file in `agent-world/waits/`. */
export type WaitFile = Infer<typeof waitFileSchema>;
export const waitFileSchema = object({ v: version, ...waitFields, state: oneOf(["waiting", "deadlock"]) });

export type WorldWait = Infer<typeof worldWait>;
const worldWait = object({ id: matching("32 hex digits", /^[0-9a-f]{32}$/), ...waitFields });

export type WorldLease = Infer<typeof worldLeaseFields>;
const worldLeaseFields = object({
  ...baseLeaseFields,
  acquired_at: time,
  expires_at: time,
  stale: boolean,
  source: leaseSource,
  /** The emulator that the lease is for, or null when it does not say. */
  device: nullable(emulatorSerial),
  /** The size of a temp database, and null for every other class. */
  need_bytes: nullable(positive),
});

export type WorldUsageWindow = Infer<typeof worldUsageWindow>;
const worldUsageWindow = object({
  used_percent: number,
  window_minutes: positive,
  resets_at: time,
});

export type WorldQuota = Infer<typeof worldQuota>;
const worldQuota = object({
  pool: string,
  provider: string,
  /** Both times are null for a pool that is `available`. */
  exhausted_at: nullable(time),
  retry_after: nullable(time),
  note: string,
  state: oneOf(["available", "exhausted", "recovered"]),
  /** Left out when the provider does not report its limits. */
  usage: optional(array(worldUsageWindow)),
});

export type WorldAgents = Infer<typeof worldAgents>;
const worldAgents = object({
  provider: oneOf(AGENT_PROVIDERS),
  running: nullable(count),
});

export type WorldObservedDevice = Infer<typeof observedDeviceFields>;
const observedDeviceFields = object({
  /** The AVD. */
  name: shortText,
  serial: nullable(emulatorSerial),
  started_at: nullable(time),
  holder: nullable(object({ owner: shortText, epic_id: nullable(slug), source: leaseSource })),
  /** Why nobody holds it: null exactly when there is a holder. */
  unheld: nullable(oneOf(["no-lease", "expired", "holder-gone", "unclear"])),
});
const observedDevice: Schema<WorldObservedDevice> = (value, path) => {
  observedDeviceFields(value, path);
  const { holder, unheld } = value as WorldObservedDevice;
  if ((holder === null) === (unheld === null)) {
    const expected = holder === null ? "a reason without a holder" : "null with a holder";
    throw new SchemaError(`${at(path, "unheld")}: expected ${expected}`);
  }
};

export type WorldObserved = Infer<typeof worldObserved>;
const worldObserved = object({
  class: oneOf(OBSERVED_CLASSES),
  /** `null` when the processes cannot be read, and empty when none runs. */
  devices: nullable(array(observedDevice, 20)),
});

export type WorldGpuWorkload = Infer<typeof worldGpuWorkload>;
const worldGpuWorkload = object({
  name: shortText,
  /** `null` when not measured, and 0 when not loaded. */
  bytes: nullable(count),
  reserved_bytes: count,
  /** Whether it used the card in the last 60 seconds, or null when that is unknown. */
  activity: nullable(oneOf(["active", "idle"])),
  uses: array(object({ ...holderFields, changed: nullable(oneOf(["gone", "shrunk"])) })),
  change: nullable(object(gpuChangeFields)),
});

export type WorldGpu = Infer<typeof worldGpu>;
const worldGpu = object({
  id: pciAddress,
  name: string,
  total_bytes: nullable(count),
  used_bytes: nullable(count),
  reserved_bytes: count,
  /** False when the memory of single programs is unknown. */
  measured: boolean,
  workloads: array(worldGpuWorkload),
});

const cpuJobFields = {
  id: matching("12 hex digits", /^[0-9a-f]{12}$/),
  class: oneOf(["unit", "e2e", "build", "emulator"]),
  /** The program and one plain word of its arguments, or what the agent called it. */
  name: shortText,
  /** The name of the checkout. */
  folder: shortText,
  owner: nullable(shortText),
  epic_id: nullable(slug),
  device: nullable(emulatorSerial),
  /** What it has, or null while it waits. */
  threads: nullable(positive),
  want: positive,
  /** So many have to be free for it to start. */
  least: positive,
  /** What holds it to its threads. Only `cgroup` cannot be undone by the job. */
  ceiling: nullable(oneOf(["cgroup", "affinity", "none"])),
  since: time,
  started_at: nullable(time),
};
/** A file in `agent-world/cpu/jobs/`. */
export type CpuJobFile = Infer<typeof cpuJobFileSchema>;
export const cpuJobFileSchema = object({
  v: version,
  ...cpuJobFields,
  /** `left` is only a place in the line that is kept. */
  state: oneOf(["waiting", "running", "left"]),
  ticket: positive,
  pid: positive,
  /** In clock ticks since boot, or null where that is unknown. */
  pid_start: nullable(count),
});
/** `agent-world/cpu/queue.json`. */
export const cpuQueueFileSchema = object({
  v: version,
  threads: positive,
  capacity: positive,
  /** The part of the capacity that emulators can have together. */
  services: positive,
  per_emulator: positive,
});

export type WorldCpuJob = Infer<typeof worldCpuJob>;
const worldCpuJob = object({ ...cpuJobFields, state: oneOf(["running", "waiting"]) });
/** The queue of `epic-gate run`. */
export type WorldCpu = Infer<typeof worldCpu>;
const worldCpu = object({
  /** Hardware threads of the host, and how many of them jobs can have. */
  threads: positive,
  capacity: positive,
  used: count,
  /** What emulators with a lease take from it that were started without the queue. */
  outside: count,
  jobs: array(worldCpuJob),
});

export type WorldProcess = Infer<typeof worldProcess>;
const worldProcess = object({
  id: matching("12 hex digits", /^[0-9a-f]{12}$/),
  /** What was started with `epic-gate start`, or a job of `epic-gate run`. */
  kind: oneOf(["proc", "job"]),
  name: shortText,
  folder: shortText,
  owner: nullable(shortText),
  epic_id: nullable(slug),
  /** Null when its record cannot be read. So is `started_at`. */
  pid: nullable(positive),
  started_at: nullable(time),
  ended_at: nullable(time),
  /** What was over, so that it had to end: its session, its command, its time or its node. */
  reason: nullable(oneOf(["session", "command", "time", "cleanup", "stopped"])),
  /** The names of the processes that were ended. */
  processes: array(shortText),
  /** Whether it had to be killed. */
  forced: boolean,
  /** Why it is left alone, for what is only reported. */
  problem: nullable(string),
});
/** What `epic-gate procs sweep` prints as `data`. */
export const sweepSchema = object({
  dry_run: boolean,
  running: array(worldProcess),
  ended: array(worldProcess),
  reported: array(worldProcess),
  recent: array(worldProcess),
});
export type WorldProcesses = Infer<typeof worldProcesses>;
const worldProcesses = object({
  dry_run: boolean,
  running: array(worldProcess),
  /** What a sweep would end now. Always empty without the dry run. */
  orphans: array(worldProcess),
  /** Of the last 24 hours, the last one first. */
  ended: array(worldProcess),
  /** What may be left over, and nobody can prove it. */
  reported: array(worldProcess),
});

/** Unavailable readings are `null` or `unknown`, never zero. */
export type WorldSnapshot = Infer<typeof worldSnapshotSchema>;
export const worldSnapshotSchema = object({
  ts: time,
  leases: array(withLeaseScope(worldLeaseFields)),
  /** Who waits at `epic-gate`, oldest first. */
  waits: array(worldWait),
  /** `class` is `<class>:<scope>` for a lease class with a scope. */
  capacity: array(object({ class: string, used: count, total: count })),
  /** `null` when this host cannot be read, and empty without a card. */
  gpus: nullable(array(worldGpu)),
  tmp: nullable(
    object({
      total_bytes: count,
      used_bytes: count,
      used_percent: number,
      /** Up to here, leases for temp databases are given. */
      limit_bytes: count,
      reserved_bytes: count,
    }),
  ),
  postgres: oneOf(["accepting", "rejecting", "no-response", "unknown"]),
  quota: array(worldQuota),
  observed: array(worldObserved),
  agents: array(worldAgents),
  /** Left out on a host where no job was ever started through the queue. */
  cpu: optional(worldCpu),
  /** Left out until the first sweep, and on a host where processes cannot be followed. */
  processes: optional(worldProcesses),
});

const projectId = matching("a project ID", PROJECT_ID_PATTERN);
const draftId = matching("a draft ID", DRAFT_ID_PATTERN);

export type Project = Infer<typeof projectSchema>;
export const projectSchema = object({
  id: projectId,
  title: string,
  /** The folder of its workspace. */
  folder: string,
  /** As `owner/name`, when its `origin` is on GitHub. */
  repo: nullable(repo),
  /** Null without a logo. */
  icon_url: nullable(string),
});

export type EpicLaunchRequest = Infer<typeof epicLaunchRequestSchema>;
export const epicLaunchRequestSchema = object({
  draft_id: draftId,
  project_id: projectId,
  /** One line of 1 to `MAX_EPIC_NAME_CHARS` characters. */
  name: string,
  /** 1 to `MAX_INSTRUCTIONS_CHARS` characters. */
  instructions: string,
  /** True when the card of `propose_epic` sends it, so the agent reads that the assistant wrote it. */
  drafted_by_assistant: optional(boolean),
});

export type EpicLaunch = Infer<typeof epicLaunchSchema>;
export const epicLaunchSchema = object({
  draft_id: draftId,
  project_id: projectId,
  name: string,
  state: oneOf(LAUNCH_STATES),
  /** Null until T3 Code has answered. */
  thread_id: nullable(string),
  /** The `t3-thread://` link of that thread. */
  thread_url: nullable(string),
  /** Set once it is `created`. */
  epic_id: nullable(slug),
  created_at: time,
  /** Why it failed, without secrets. */
  error: nullable(string),
  /** Whether the same draft may start again. False when T3 Code may have started a thread. */
  retryable: boolean,
});
