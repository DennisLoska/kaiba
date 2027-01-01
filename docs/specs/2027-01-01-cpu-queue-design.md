# CPU queue: design and the options that were tried

Issue #200. The contract is section 2.8 of [contracts/epic/v1](../../contracts/epic/v1/README.md). This file says
why it is built this way. Everything marked "measured" was tried on Linux 7.2 with systemd 262, 32 hardware
threads, as a normal user.

## Two problems

1. Agents start more work than the host has threads for. This needs somebody who says "not yet".
2. A job uses more than it said, or never asks. This needs the kernel.

## What was evaluated

| Option | Works without root | Result |
| --- | --- | --- |
| Queue in `epic-gate`, state in files, one lock | yes | **Used.** No daemon, so it works without Kaiba. Liveness is a `flock` that the kernel drops with the process |
| `systemd-run --user --scope` with `CPUQuota` | yes | **Used.** Measured: 4 busy loops with a grant of 1 use 1.04 CPUs, also after they reset their affinity |
| `TasksMax` of the scope | yes | **Used**, generously, against fork bombs only. One browser has hundreds of threads |
| `AllowedCPUs` of the scope | no | systemd accepts it and nothing happens. Measured: no `cpuset.cpus` in the scope, `nproc` says 32. systemd does not delegate the `cpuset` controller to user managers |
| CPU affinity (`sched_setaffinity`) | yes | **Used next to the quota.** A program can undo it, so it is no ceiling. But jobs then run on different CPUs instead of being throttled, and `nproc`, Node, Java, Go and Rust find the right number. Bun and `os.cpus()` of Node, which Playwright uses, do not |
| `CPUWeight` | yes | Not used. It shares and does not limit |
| `nice` | yes | Not used. Same reason |
| Slice drop-in with `CPUQuota` for the sessions of T3 Code | yes | **Used as the guard, off by default.** Measured in a separate user manager: `daemon-reload` applies it to a slice that already runs, and removing the file ends it |
| Hook of an agent host that looks at shell commands | yes | Not built, see below |

## Work that skips the queue

T3 Code starts each session, of any provider, in a scope below `app-t3code-agents-<server>.slice`. So one
drop-in holds everything that an agent starts there, whatever the command looks like: a script, a test
runner, a child of a child. The jobs of the queue are in `app-t3code-agents-kaibajobs.slice` beside it. The
limit that T3 Code has on the slice above both still counts for them. They leave the scope of their session, so
`epic-gate` gives each job the memory and swap limits of that session again. Each job has them for itself.

With the default reserve on 32 threads, jobs have 24 and everything else of all agents together has 8. A suite
that skips the queue still runs, slowly, and slows down the other sessions, but not the jobs and not the desktop.

A hook was the alternative. It would see only the text of a shell command: `make check`, a script of the
repo or an MCP tool that runs tests look like nothing. Each host has its own hook format, and some have
none. It could remind agents, but not enforce anything, and the skills do that already.

**Not covered:**

- A host in a plain terminal (Claude Code, Codex, OpenCode) is in the scope of that terminal, next to everything
  else of the user. Start it in the guarded slice, for example with an alias:
  `systemd-run --user --scope --quiet --collect --slice=kaiba-agents.slice claude`.
- On a host that uses both, or several T3 Code servers, each slice has the whole reserve for itself.
- Build daemons: a build that connects to one that runs elsewhere works there. Use the mode without a daemon.
- Containers and services that an agent asks another manager to start, such as `podman` with its own slice, a
  system service, or a database server.
- macOS, and Linux without systemd or cgroup v2: the queue works, the ceiling does not, and the guard refuses.
- The queue and the guard limit CPU time. They do not share out memory, disk or GPU.

## Decisions

- **No overtaking.** A small job could often use a gap, but then a large one waits for as long as small ones
  arrive. Jobs that take less than they want when less is free use most of the gaps instead.
- **Emulators get half at most.** They run for hours. If they could take all threads, tests would wait for
  them, and an agent that holds an emulator and waits for its tests would wait forever.
- **Threads come last in the order of resources**, and a job may not wait for a lease. Jobs then end without
  anybody else, so the line always moves.
- **A job ends with everything that it started.** Otherwise its threads would be given away while they are in
  use. #192 can build on the record: the scope of the job, and the PID of the runner with its start time.
