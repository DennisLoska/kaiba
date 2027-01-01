# Process cleanup: design and the options that were tried

Issue #192. The contract is section 2.9 of [contracts/epic/v1](../../contracts/epic/v1/README.md). This file says
why it is built this way.

## The problem

A script of an agent opened a headless browser and was killed. Its `finally` never ran, and the browser used a
CPU core for 20 hours. Nobody knew whose it was, so nobody could safely end it.

Two questions need an answer that holds for code that ends processes: **does anybody still want this**, and
**is this process really a part of it**.

## Does anybody still want it

A tree lives while its command and its session both live.

- **The command** covers the case above: the script is dead, and its browser is nobody's.
- **The session** covers a server whose agent was killed, cancelled or restarted.

| Sign that was considered | Result |
| --- | --- |
| The process of the session, by PID, start time, boot and PID namespace | **Used.** It is a fact of the kernel and cannot be stale |
| The node of the epic is finished | Used only by `tmp cleanup --issue`, which somebody runs on purpose. A finished node can get a second PR while its agent still works |
| A heartbeat or a lease that runs out | Not used. An agent that thinks for an hour would lose its server |
| Age, CPU use, no open connection | Not used. A guess |

The session is found from the processes above the command. A wrong guess must only ever be one that lives
longer: the shell of a single tool call would end a server right away, so it is never chosen. For an agent in
T3 Code the result is exact. In a terminal with an agent host of another name it can be the terminal.

## Is this process a part of it

| Proof | Result |
| --- | --- |
| A systemd scope with a random ID in its name | **Used.** A process cannot leave it by detaching, and the kernel lists and kills it as a whole. But it can ask systemd for another scope, and Chromium does: measured, its main process is in `app-org.chromium.Chromium-<pid>.scope` a moment after its start |
| The random ID as a resource limit | **Used as well.** The kernel copies the limits at each fork and exec, and shows those of every process |
| A random ID in the environment | Only a hint. Chromium overwrites its environment with the title of its process, so the ID is gone. And a service or an editor that already runs can get it without being a child |
| Being a child of a process that belongs to it | Not used. It is over as soon as the parent is, and that is the case that matters |
| The process group or the session ID of the terminal | Not used as proof. `setsid` leaves them, and the number can belong to somebody else later |
| PID and start time of every process | Not enough. A snapshot misses what is started a moment later |
| Name or command line | Never |

The limit is `RLIMIT_LOCKS`. Linux has not used it since 2.4, and its default is "unlimited". Only the soft limit is
set, so a command in a command can set its own. Measured with three builds of Chromium that were started with a debugging
port and whose script got SIGKILL: all 8 to 15 processes went on, no browser process had the ID in its environment,
and all had it in the limit, also those in another scope. Reading it for about 400 processes takes some 20 ms. A program
could take it away from itself. Then its scope is still there, and without one it is reported.

Every signal goes through a `pidfd`: open the handle, look again whether the process is the one, signal the
handle. So there is no moment in which its PID could go to another process.

## Who ends it

1. **A watcher** next to each command. It sleeps in `poll` on the handles of the command and the session, and uses
   no CPU. It is Python, and takes about 12 MB. So this also works on a host without Kaiba.
2. **The sweep,** for when the watcher was killed, too. Kaiba runs `epic-gate procs sweep` at its start and then once
   a minute. The rules are only in `epic-gate`, and the records are on disk, so a restart of Kaiba forgets nothing.

A sweep writes down what it is about to kill before it does. One that is cut off in between is taken up by the
next one.

## Decisions

- **The command keeps its PID, input and output.** `start --foreground` moves itself into the scope and then becomes
  the command. So Kaiba starts its turns through it, and its own stop works as before.
- **A scope beside that of the session.** systemd allows none below it. The end of a T3 Code session
  therefore does not take the server along by itself, and the watcher does.
- **Inside of a job, `start` makes no scope.** It would take the command out of the limits of the job.
- **The guard of #200 counts it as work outside of the queue.** With the guard on, all commands of `start` share one
  more slice that is held to the reserve.
- **Jobs of the queue keep their own machinery.** They only got the session, and a sweep stops their runner, which
  ends the job as it always did. With `nohup`, a job has no session, as it is meant to outlive everybody.
- **The limit for browser tests is a part of the queue** and not a lock of its own, so there is one line. It is off
  by default, as the class `e2e` already has a size.

## Not covered

- What nobody started through `epic-gate`. It is not listed either, as nothing says whose it is.
- A service that another manager runs for the command, such as a container.
- macOS: `start` exits with 6.
- Kaiba does not follow its own short probes (`gh`, `nvidia-smi`, the reader of T3 Code), which have a time limit, nor
  OpenCode and T3 Code, because these can start a service that others share.
