import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { SendSupport } from "../../src/shared/sessions.ts";
import { NotReadyError, SendError, type SessionRecord } from "./adapter.ts";
import type { TranscriptFile, TranscriptHead } from "./files.ts";
import { type CliCall, type Env, findCommand, type RunCli } from "./processes.ts";

export interface AdapterOptions {
  readonly env: Env;
  readonly procDir: string;
  /** Tests replace it, so they never start an agent. */
  readonly run?: RunCli;
}

export const unsupported = (sendReason: string): SendSupport => ({
  sendMode: "unsupported",
  sendReason,
});

export const UNREADABLE = "Kaiba cannot read this session";

/**
 * Two processes with one session mix up its turns: Antigravity and Claude Code accept a second one, and
 * Codex ends with an error. So a session is only resumed when it is certain that none has it.
 *
 * `cwd` is undefined when the session could not be read, and null when it has no folder.
 */
export function checkResume(
  command: string,
  env: Env,
  cwd: string | null | undefined,
  held: boolean | null,
): SendSupport {
  if (!findCommand(command, env)) return unsupported(`\`${command}\` is not on the PATH of Kaiba`);
  if (cwd === undefined) return unsupported(UNREADABLE);
  if (!isFolder(cwd)) return unsupported("The folder of this session no longer exists");
  if (held === null) return unsupported("Kaiba cannot tell whether a process holds this session");
  return {
    sendMode: "when-idle",
    sendReason: held
      ? "A process holds this session, so Kaiba sends when that process ends or is idle"
      : "Kaiba resumes the session with this message",
  };
}

/** Starts the CLI in the folder of the session, with the absolute path that `checkResume` found. */
export async function resume(
  run: RunCli,
  call: Omit<CliCall, "cwd"> & { readonly cwd: string | null | undefined },
): Promise<void> {
  const { cwd } = call;
  const command = findCommand(call.command, call.env);
  if (!command) throw new SendError(`\`${call.command}\` is not on the PATH of Kaiba`);
  if (cwd === undefined) throw new NotReadyError(UNREADABLE);
  if (!isFolder(cwd)) throw new SendError("The folder of this session no longer exists");
  await run({ ...call, command, cwd });
}

function isFolder(path: string | null | undefined): path is string {
  if (!path || !isAbsolute(path)) return false;
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

export function toRecord(file: TranscriptFile & TranscriptHead): SessionRecord {
  const { id, cwd, branch, title, prompt, updatedMs } = file;
  return { nativeId: id, cwd, branch, title, prompt, updatedMs };
}
