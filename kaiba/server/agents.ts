import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_PROVIDERS, type AgentProvider, type WorldAgents } from "../src/shared/contracts.ts";
import { cachedFor } from "./fs-util.ts";
import { listProcPids } from "./observed.ts";

const AGENTS_CACHE_TTL_MS = 5_000;

/** The kernel cuts a process name after 15 characters. */
const PROVIDER_BY_PROCESS_NAME: Readonly<Record<string, AgentProvider>> = {
  agy: "antigravity",
  claude: "claudeAgent",
  codex: "codex",
  opencode: "opencode",
  "opencode.exe": "opencode",
};

export interface ReadAgentsOptions {
  readonly procDir?: string;
  readonly now?: () => number;
}

/**
 * The provider and parent of an agent process, or null for any other process and for a dead one that
 * its parent has not collected. `stat` holds the name, the state and the parent, but no argument.
 */
async function readAgentProcess(
  procDir: string,
  pid: string,
): Promise<{ provider: AgentProvider; parent: string } | null> {
  const stat = await readFile(join(procDir, pid, "stat"), "utf8").catch(() => "");
  // The name can itself contain spaces and parentheses.
  const nameEnd = stat.lastIndexOf(")");
  const name = stat.slice(stat.indexOf("(") + 1, nameEnd);
  const [state, parent] = stat.slice(nameEnd + 1).trim().split(" ");
  if (!Object.hasOwn(PROVIDER_BY_PROCESS_NAME, name) || !parent) return null;
  if (state === "Z" || state === "X") return null;
  return { provider: PROVIDER_BY_PROCESS_NAME[name] as AgentProvider, parent };
}

export async function probeRunningAgents(procDir = "/proc"): Promise<WorldAgents[]> {
  const pids = await listProcPids(procDir);
  if (pids === null) return AGENT_PROVIDERS.map((provider) => ({ provider, running: null }));

  const agents = new Map<string, { provider: AgentProvider; parent: string }>();
  await Promise.all(
    pids.map(async (pid) => {
      const agent = await readAgentProcess(procDir, pid);
      if (agent) agents.set(pid, agent);
    }),
  );
  // An agent that forks a helper of the same name is still one agent.
  const roots = [...agents.values()].filter(
    ({ provider, parent }) => agents.get(parent)?.provider !== provider,
  );
  return AGENT_PROVIDERS.map((provider) => ({
    provider,
    running: roots.filter((agent) => agent.provider === provider).length,
  }));
}

const cachedAgents = cachedFor(AGENTS_CACHE_TTL_MS, probeRunningAgents);

export function readRunningAgents(options: ReadAgentsOptions = {}): Promise<WorldAgents[]> {
  return cachedAgents(options.procDir ?? "/proc", (options.now ?? Date.now)());
}
