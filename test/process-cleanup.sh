#!/usr/bin/env bash
# test/process-cleanup.sh - `start` and `procs` of bin/epic-gate, with real process trees that only sleep.
# Arguments are parts of names, to run only those tests. Every test has a state directory of its own, and
# nothing outside of it is ever signalled.
set -euo pipefail
export LC_ALL=C PYTHONDONTWRITEBYTECODE=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ "$(uname -s)" != Linux ]; then
  echo "process-cleanup.sh: SKIP (needs the /proc of Linux)"
  exit 0
fi
# Not below TMPDIR: `tmp init` refuses long paths.
WORK="$(mktemp -d /tmp/pc-t.XXXXXX)"
trap 'find "$WORK" -depth -delete 2>/dev/null || true' EXIT

python3 - "$ROOT/bin/epic-gate" "$WORK" "$@" <<'PY'
import importlib.machinery, importlib.util, json, os, shutil, signal, subprocess, sys, time, traceback

gate, work = sys.argv[1:3]
loader = importlib.machinery.SourceFileLoader("epic_gate", gate)
mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("epic_gate", loader))
loader.exec_module(mod)

# What this host runs, and the job or process that these tests may be in, must not get in.
for name in ("KAIBA_JOB", "KAIBA_PROC", "AGENT_WORLD_EMU_POOL_DIR", "TMPDIR"):
    os.environ.pop(name, None)
mod.mark_setter(None)()
FULL_PATH = os.environ["PATH"]
tests, state, started, seen = [], "", [], set()

# A host without systemd: every program but busctl and systemd-run.
bare = os.path.join(work, "bare-bin")
os.makedirs(bare)
for name in ("sh", "setsid", "sleep", "env", "python3", "git", "cat", "flock"):
    os.symlink(shutil.which(name), os.path.join(bare, name))


def test(function):
    tests.append((function, FULL_PATH, ""))
    return function


def everywhere(function):
    """Also on a host where only the mark that they inherit tells what belongs to a command."""
    tests.append((function, FULL_PATH, " in a scope"))
    tests.append((function, bare, " by its mark"))
    return function


def call(*words, code=0, env=None, **more):
    got = subprocess.run([gate, *words], capture_output=True, text=True, timeout=60,
                         env={**os.environ, **(env or {})}, **more)
    assert code is None or got.returncode == code, (words, got.returncode, got.stdout, got.stderr)
    return got


def data(*words, **more):
    return json.loads(call(*words, **more).stdout)["data"]


def spawn(*words, **more):
    child = subprocess.Popen(words, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             stdin=subprocess.DEVNULL, start_new_session=True, **more)
    started.append(child)
    return child


def an_agent():
    """Stands for the process of an agent session."""
    return spawn("sleep", "300")


def claude(body, *words):
    """An agent host by its name, without the real one that may run these tests above it. Returns its PID."""
    name, pid = os.path.join(state, "claude"), os.path.join(state, f"claude-{time.monotonic_ns()}")
    if not os.path.lexists(name):
        os.symlink(shutil.which("python3"), name)
    note = "import os, subprocess, sys, time; open(sys.argv.pop(1), 'w').write(str(os.getpid())); "
    subprocess.run(["setsid", "-f", name, "-c", note + body, pid, *words], check=True, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    found = until(lambda: os.path.exists(pid) and open(pid).read())
    seen.add(int(found))
    return int(found)


def kill(pid):
    os.kill(pid, signal.SIGKILL)
    until(lambda: not is_alive(pid))


def end(child):
    child.kill()
    child.wait()


def until(what, seconds=20):
    limit = time.monotonic() + seconds
    while not (got := what()):
        assert time.monotonic() < limit, "timed out"
        time.sleep(0.03)
    return got


def is_alive(pid):
    fields = mod.process_fields(pid)
    return bool(fields) and fields[0] not in "ZX"


def record(proc_id):
    return json.load(open(mod.proc_path(proc_id)))


def records():
    folder = mod.procs_root()
    return sorted(name for name in (os.listdir(folder) if os.path.isdir(folder) else []) if name.endswith(".json"))


# A command with a child, and a grandchild that is detached twice: in a session of its own, and without a parent.
TREE = """
echo $$ >>"$0"
sh -c 'echo $$ >>"$0"; exec sleep 301' "$0" &
sh -c 'setsid sh -c "echo \\$\\$ >>\\"\\$0\\"; exec sleep 302" "$0" &' "$0"
wait
"""


def tree(*options, body=TREE, size=3):
    pids = os.path.join(state, f"pids-{len(started)}-{time.monotonic_ns()}")
    made = data("start", *options, "--", "sh", "-c", body, pids)
    found = until(lambda: os.path.exists(pids) and len(open(pids).read().split()) == size
                  and [int(pid) for pid in open(pids).read().split()])
    seen.update(found)
    return made, found


def without_watcher(made):
    watcher = until(lambda: record(made["id"])["watcher"])
    os.kill(watcher["pid"], signal.SIGKILL)
    until(lambda: not is_alive(watcher["pid"]))


def expect_way(made):
    """The tests by the mark would prove nothing in a scope, and the other way round."""
    if os.environ["PATH"] == bare:
        assert made["tracked_by"] == "mark", made
    elif HAS_SCOPES:
        assert made["tracked_by"] == "cgroup", made


@everywhere
def a_killed_session():
    """A tree whose parent got SIGKILL is gone after one sweep, also a detached grandchild."""
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    expect_way(made)
    without_watcher(made)
    end(agent)
    assert all(map(is_alive, pids)), "nothing but the sweep may end it here"
    swept = data("procs", "sweep")
    assert not any(map(is_alive, pids)), pids
    assert [(one["id"], one["reason"], one["forced"]) for one in swept["ended"]] == [(made["id"], "session", False)]
    assert swept["ended"][0]["processes"] == ["sh", "sleep"], swept
    assert data("procs", "sweep")["ended"] == [], "once"
    assert [one["id"] for one in data("procs", "list")["recent"]] == [made["id"]], "what was ended stays listed"


@everywhere
def a_killed_command():
    """The script that would have closed its browser is dead, and the agent goes on."""
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    without_watcher(made)
    os.kill(made["pid"], signal.SIGKILL)
    until(lambda: not is_alive(made["pid"]))
    assert all(map(is_alive, pids[1:]))
    assert [one["reason"] for one in data("procs", "sweep")["ended"]] == ["command"]
    assert not any(map(is_alive, pids)) and is_alive(agent.pid)


@everywhere
def without_any_sweep():
    """The watcher ends the tree by itself, whichever of the two is gone."""
    agent = an_agent()
    _, first = tree("--session-pid", str(agent.pid))
    made, second = tree("--session-pid", str(agent.pid))
    os.kill(made["pid"], signal.SIGKILL)
    until(lambda: not any(map(is_alive, second)))
    assert all(map(is_alive, first))
    end(agent)
    until(lambda: not any(map(is_alive, first)))
    until(lambda: {one["reason"] for one in data("procs", "list")["recent"]} == {"command", "session"})


@everywhere
def a_living_owner():
    """Nothing happens to it, however often somebody sweeps, and no record gets lost."""
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    other, others = tree("--no-session")
    for _ in range(3):
        swept = data("procs", "sweep", "--grace", "0")
        assert swept["ended"] == swept["reported"] == [], swept
        assert {one["id"] for one in swept["running"]} == {made["id"], other["id"]}
    assert all(map(is_alive, pids + others))
    for one in (made, other):
        assert [stopped["reason"] for stopped in data("procs", "stop", one["id"])["ended"]] == ["stopped"]
    assert not any(map(is_alive, pids + others)) and is_alive(agent.pid)


@everywhere
def one_that_ignores_sigterm():
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid), size=1,
                      body="trap '' TERM; echo $$ >>\"$0\"; while :; do sleep 1; done")
    without_watcher(made)
    end(agent)
    began = time.monotonic()
    swept = data("procs", "sweep", "--grace", "1")
    assert time.monotonic() - began >= 1, "it was not given any time"
    assert [one["forced"] for one in swept["ended"]] == [True] and not is_alive(pids[0])


@everywhere
def it_can_clean_up_when_asked():
    log = os.path.join(state, "log")
    body = f"trap 'echo closed >{log}; exit 0' TERM; echo $$ >>\"$0\"; while :; do sleep 0.1; done"
    made, _ = tree("--no-session", size=1, body=body)
    data("procs", "stop", made["id"])
    assert open(log).read() == "closed\n"


@everywhere
def a_dry_run():
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    without_watcher(made)
    end(agent)
    before = record(made["id"])
    swept = data("procs", "sweep", "--dry-run")
    assert [(one["id"], one["reason"], one["processes"]) for one in swept["ended"]] == [
        (made["id"], "session", ["sh", "sleep"])]
    assert all(map(is_alive, pids)) and record(made["id"]) == before and swept["recent"] == []
    assert [one["id"] for one in data("procs", "list")["orphans"]] == [made["id"]]
    assert all(map(is_alive, pids))


def write_record(**change):
    """A record as `start` writes it, of a command that is long gone."""
    proc_id = os.urandom(6).hex()
    gone = {"pid": 2 ** 22 - 7, "pid_start": 1, "pid_ns": mod.pid_namespace()}
    one = {"v": 1, "kind": "proc", "id": proc_id, "state": "running", "name": "x", "folder": "x", "owner": None,
           "epic_id": None, **gone, "boot_id": mod.boot_id(), "session": gone, "watcher": None, "cgroup": None,
           "started_at": mod.now_iso(), "expires_at": None, "ended_at": None, "reason": None, "processes": [],
           "forced": False, **change}
    assert mod.passes(mod.PROC_RULE, one)
    mod.write_proc(one)
    return one


@everywhere
def a_reused_pid():
    """The PID of a command, a session or a watcher now belongs to somebody else."""
    agent, stranger = an_agent(), an_agent()
    later = {"pid": stranger.pid, "pid_start": mod.process_start(stranger.pid) - 1, "pid_ns": mod.pid_namespace()}
    write_record(**later, session=mod.as_session(agent.pid))
    write_record(**later, session=later)
    write_record(session=later, watcher={"pid": stranger.pid, "pid_start": later["pid_start"]})
    swept = data("procs", "sweep", "--grace", "0")
    assert swept["ended"] == swept["reported"] == swept["running"] == [], swept
    assert is_alive(stranger.pid) and is_alive(agent.pid) and records() == []
    # Of a job, too: the runner is somebody else by now.
    job = {**write_record(**later, session=later), "kind": "job"}
    mod.drop_record(job)
    with mod.ProcsLock():
        mod.end_trees([(job, "session")], 0)
    assert is_alive(stranger.pid)


@everywhere
def not_by_its_looks():
    """The same command line, user, directory, age and session number, and no record: nobody touches it."""
    agent = an_agent()
    lonely = spawn("sleep", "302", cwd=state)
    made, pids = tree("--session-pid", str(agent.pid))
    without_watcher(made)
    end(agent)
    data("procs", "sweep")
    assert not any(map(is_alive, pids)) and is_alive(lonely.pid)


@test
def a_scope_of_somebody_else():
    """A record cannot point at a cgroup that does not have its ID."""
    stranger = an_agent()
    own = mod.own_cgroup()
    for path in (own, "/", f"{own}/kaiba-proc-{'b' * 12}.scope", "/../x"):
        write_record(cgroup=path)
    swept = data("procs", "sweep", "--grace", "0")
    assert swept["ended"] == swept["reported"] == [] and is_alive(stranger.pid) and records() == []


UNMARKED = """
import os, resource, sys
resource.setrlimit(10, (resource.getrlimit(10)[1],) * 2)
open(sys.argv[1], "w").write(str(os.getpid()))
os.execv(sys.argv[2] if len(sys.argv) > 2 else "/bin/sleep", ["sleep", "303"])
"""


@test
def nobody_can_prove_it():
    """Without a scope, a process that took its mark away and lost its parent is reported and not ended."""
    os.environ["PATH"] = bare
    agent = an_agent()
    pids = os.path.join(state, "pids")
    made = data("start", "--session-pid", str(agent.pid), "--", "sh", "-c",
                'sh -c "env -i python3 -c \\"\\$1\\" \\"\\$0\\" &" "$0" "$1"; sleep 304', pids, UNMARKED)
    hidden = until(lambda: os.path.exists(pids) and open(pids).read().split() and int(open(pids).read()))
    seen.add(hidden)
    without_watcher(made)
    end(agent)
    swept = data("procs", "sweep")
    assert [one["id"] for one in swept["ended"]] == [made["id"]] and not is_alive(made["pid"])
    assert is_alive(hidden), "it has no mark"
    os.unlink(mod.proc_path(made["id"]))
    write_record(pid=made["pid"], name="left")
    for _ in range(2):
        swept = data("procs", "sweep")
        assert [one["name"] for one in swept["reported"]] == ["left"] and swept["ended"] == [], swept
        assert str(hidden) in swept["reported"][0]["problem"] and is_alive(hidden)
    os.kill(hidden, signal.SIGKILL)
    until(lambda: not is_alive(hidden))
    assert data("procs", "sweep")["reported"] == [] and records() == []


@test
def another_namespace_or_boot():
    stranger = an_agent()
    who = {"pid": stranger.pid, "pid_start": mod.process_start(stranger.pid)}
    there = write_record(**who, pid_ns="pid:[1]", session={**who, "pid_ns": "pid:[1]"})
    write_record(**who, boot_id="of-yesterday")
    swept = data("procs", "sweep", "--grace", "0")
    assert [one["id"] for one in swept["reported"]] == [there["id"]] and swept["ended"] == [], swept
    assert "another PID namespace" in swept["reported"][0]["problem"]
    refused = json.loads(call("procs", "stop", there["id"], code=1).stdout)
    assert refused["data"]["still_running"][0]["id"] == there["id"]
    assert is_alive(stranger.pid) and records() == [f"{there['id']}.json"]


@everywhere
def a_host_that_shows_nothing():
    """What cannot be read is no proof that somebody is gone, and no reason to forget a record."""
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    one, now = record(made["id"]), mod.utc_now()
    assert mod.judge(one, now).action == "keep"
    real = mod.boot_id, mod.sees_scopes

    def refuse(path, *rest, **more):
        if str(path).startswith("/proc/"):
            raise PermissionError(13, "no")
        return open(path, *rest, **more)

    try:
        mod.open = refuse
        assert mod.boot_id() is None and mod.judge(one, now).action == "report"
        mod.boot_id = lambda: one["boot_id"]
        assert mod.judge(one, now).action == "keep"
        del mod.open
        mod.sees_scopes = lambda: False
        without_watcher(made)
        end(agent)
        assert mod.judge(one, now).action == ("report" if one["cgroup"] else "end")
    finally:
        mod.boot_id, mod.sees_scopes = real
        vars(mod).pop("open", None)
    assert all(map(is_alive, pids)) and mod.judge(one, now) == ("end", "session")


# As Chromium does it: it asks systemd for a scope of its own, and then the script that started it is killed.
MOVER = """
import os, subprocess, sys, time
scope = f"app-kaiba-test-{os.getpid()}.scope"
subprocess.run(["busctl", "--user", "--quiet", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
                "org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))", scope, "fail", "1",
                "PIDs", "au", "1", str(os.getpid()), "0"], check=True)
while scope not in open("/proc/self/cgroup").read():
    time.sleep(0.02)
if os.fork() == 0:
    os.execve("/bin/sleep", ["sleep", "315"], {})
open(sys.argv[1], "w").write(str(os.getpid()))
os.execve("/bin/sleep", ["sleep", "316"], {})  # it overwrites its environment for the title of its process
"""


def moved(pids):
    """The process that moved itself, and its child."""
    first = int(until(lambda: os.path.exists(pids) and open(pids).read()))
    found = [first, *(pid for pid in mod.own_pids() if mod.process_fields(pid)[1:2] == [str(first)])]
    assert len(found) == 2 and "app-kaiba-test" in mod.first_line(f"/proc/{first}/cgroup"), found
    seen.update(found)
    return found


@test
def one_that_leaves_its_scope():
    """It is ended as well, by the watcher and by a sweep."""
    if not HAS_SCOPES:
        return
    for has_watcher in (True, False):
        pids = os.path.join(state, f"pids-{has_watcher}")
        made = data("start", "--no-session", "--", "sh", "-c", 'setsid python3 -c "$0" "$1" & wait', MOVER, pids)
        found = moved(pids)
        if not has_watcher:
            without_watcher(made)
        os.kill(made["pid"], signal.SIGKILL)
        if not has_watcher:
            until(lambda: not is_alive(made["pid"]))
            assert all(map(is_alive, found))
            assert [one["id"] for one in data("procs", "sweep")["ended"]] == [made["id"]]
        until(lambda: not any(map(is_alive, found)), 10)


@test
def one_that_leaves_the_scope_of_its_job():
    """At the end of the job, and when its runner is killed, whose watchdog only knows the scope."""
    if not HAS_SCOPES:
        return
    data("cpu", "set", "--threads", "2", "--reserve", "0")
    for is_killed in (False, True):
        pids, go = (os.path.join(state, f"{name}-{is_killed}") for name in ("pids", "go"))
        runner = spawn(gate, "run", "--class", "unit", "--", "sh", "-c",
                       'setsid python3 -c "$0" "$1" & until [ -e "$2" ]; do sleep 0.05; done', MOVER, pids, go)
        found = moved(pids)
        if is_killed:
            end(runner)
            data("procs", "sweep")
        else:
            open(go, "w").close()
            assert runner.wait(20) == 0
        until(lambda: not any(map(is_alive, found)), 10)
        assert data("cpu", "status")["jobs"] == []


@everywhere
def one_that_only_has_the_environment():
    """A service, or the shell of an editor that already ran, can get the environment of a command from it."""
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    service = spawn("sleep", "317", env={**os.environ, "KAIBA_PROC": made["id"]})
    # What it starts itself is tied to its own session, and not to that command.
    other = data("start", "--", "sleep", "320", env={"KAIBA_PROC": made["id"]})
    seen.add(other["pid"])
    assert other["session_pid"] != made["pid"]
    without_watcher(made)
    end(agent)
    assert [one["id"] for one in data("procs", "sweep")["ended"]] == [made["id"]]
    assert not any(map(is_alive, pids)) and is_alive(service.pid)
    swept = data("procs", "sweep")
    assert swept["ended"] == [] and str(service.pid) in swept["reported"][0]["problem"], swept
    assert is_alive(service.pid) and is_alive(other["pid"])


@everywhere
def an_orphan_that_ignores_sigterm():
    """Its parent ends at once, and it has no environment. It is killed, and that is written down."""
    agent = an_agent()
    pids = os.path.join(state, "pids")
    made = data("start", "--session-pid", str(agent.pid), "--", "sh", "-c",
                'setsid env -i sh -c \'trap "" TERM; echo $$ >"$0"; while :; do sleep 0.2; done\' "$0" & wait', pids)
    orphan = int(until(lambda: os.path.exists(pids) and open(pids).read()))
    seen.add(orphan)
    without_watcher(made)
    end(agent)
    ended = data("procs", "sweep", "--grace", "0.5")["ended"]
    assert [(one["id"], one["forced"]) for one in ended] == [(made["id"], True)] and not is_alive(orphan), ended


@everywhere
def one_of_its_own_in_another():
    """It has no session and no environment, and so it does not end with the command that started it."""
    pids = os.path.join(state, "pids")
    outer = data("start", "--no-session", "--", "sh", "-c",
                 f"'{gate}' start --no-session -- env -i sh -c 'echo $$ >\"$0\"; exec sleep 321' \"$0\"; exec sleep 322", pids)
    inner = int(until(lambda: os.path.exists(pids) and open(pids).read()))
    seen.update((outer["pid"], inner))
    until(lambda: mod.process_fields(outer["pid"]) and "sleep" == mod.first_line(f"/proc/{outer['pid']}/comm"))
    assert [one["id"] for one in data("procs", "stop", outer["id"])["ended"]] == [outer["id"]]
    assert is_alive(inner) and len(data("procs", "list")["running"]) == 1


NO_PROC = """
import builtins, importlib.machinery, importlib.util, os, sys
loader = importlib.machinery.SourceFileLoader("epic_gate", sys.argv[1])
mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("epic_gate", loader))
loader.exec_module(mod)
sys.platform = "darwin"
def without_proc(real):
    def call(path=".", *words, **more):
        if str(path).startswith("/proc"):
            raise FileNotFoundError(2, "No such file", path)
        return real(path, *words, **more)
    return call
builtins.open, os.listdir = without_proc(open), without_proc(os.listdir)
sys.argv = sys.argv[1:]
mod.main()
"""


@test
def a_job_without_proc():
    """On macOS, a job ends with the status of its command and leaves the queue."""
    os.environ["PATH"] = bare
    data("cpu", "set", "--threads", "2", "--reserve", "0")
    for words, code in (("run", "--class", "unit", "--", "sh", "-c", "echo out; exit 3"), 3), (("procs", "list"), 0):
        got = subprocess.run([sys.executable, "-c", NO_PROC, gate, *words], capture_output=True, text=True, timeout=30)
        assert got.returncode == code, got
        assert words[0] != "run" or got.stdout == "out\n", got
    assert data("cpu", "status")["jobs"] == [] and os.listdir(os.path.join(mod.cpu_root(), "jobs")) == []


@test
def a_job_whose_rest_cannot_be_signalled():
    """Where Python or the kernel has no handles, its threads still go back to the queue."""
    os.environ["PATH"] = bare
    data("cpu", "set", "--threads", "2", "--reserve", "0")
    pids = os.path.join(state, "pids")
    runner = spawn(gate, "run", "--class", "unit", "--", "sh", "-c",
                   'setsid sh -c \'echo $$ >"$0"; exec sleep 323\' "$0" & wait', pids)
    left = int(until(lambda: os.path.exists(pids) and open(pids).read()))
    seen.add(left)
    end(runner)
    job = json.load(open(next(path for path in mod.glob.glob(os.path.join(mod.cpu_root(), "jobs", "*.json")))))
    assert list(mod.strays(job)) == [left]
    real, mod.os.pidfd_open = mod.os.pidfd_open, None
    del mod.os.pidfd_open
    try:
        assert mod.settle_dead_job(job, mod.utc_now()) is None and is_alive(left)
    finally:
        mod.os.pidfd_open = real
    mod.write_job(job)
    assert mod.settle_dead_job(job, mod.utc_now()) == job
    until(lambda: not is_alive(left))


@test
def limits_of_the_scope():
    """One process without memory does not end the others, and a job stays within its own limits."""
    if not HAS_SCOPES:
        return
    made = data("start", "--no-session", "--", "sleep", "318")
    unit = os.path.basename(record(made["id"])["cgroup"])
    shown = subprocess.run(["systemctl", "--user", "show", "-P", "OOMPolicy", unit], capture_output=True, text=True)
    assert shown.stdout.strip() == "continue", shown
    data("cpu", "set", "--threads", "2", "--reserve", "0")
    got = call("run", "--class", "unit", "--", "sh", "-c",
               f"'{gate}' start -- sleep 319; exec cat /proc/self/cgroup")
    answer, own = got.stdout.splitlines()
    inner = json.loads(answer)["data"]
    assert inner["tracked_by"] == "mark" and "/kaiba-job-" in own and not is_alive(inner["pid"]), got


@everywhere
def a_sweep_from_the_inside():
    """It does not signal itself in the middle of its work. The next one from the outside ends the tree."""
    agent = an_agent()
    out, go = os.path.join(state, "out"), os.path.join(state, "go")
    made = data("start", "--session-pid", str(agent.pid), "--", "sh", "-c",
                f"until [ -e '{go}' ]; do sleep 0.05; done; '{gate}' procs sweep >'{out}'; exec sleep 314")
    seen.add(made["pid"])
    without_watcher(made)
    end(agent)
    open(go, "w").close()
    got = until(lambda: os.path.exists(out) and os.path.getsize(out) and json.load(open(out)))["data"]
    assert got["ended"] == [] and "runs inside of it" in got["reported"][0]["problem"], got
    assert is_alive(made["pid"]) and len(data("procs", "sweep")["ended"]) == 1 and not is_alive(made["pid"])


@test
def an_unreadable_record():
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    without_watcher(made)
    end(agent)
    good = open(mod.proc_path(made["id"])).read()
    open(mod.proc_path(made["id"]), "w").write(good[:40])
    swept = data("procs", "sweep")
    assert [one["id"] for one in swept["reported"]] == [made["id"]] and swept["ended"] == []
    assert all(map(is_alive, pids)) and os.path.exists(mod.proc_path(made["id"]))
    open(mod.proc_path(made["id"]), "w").write(good)
    assert len(data("procs", "sweep")["ended"]) == 1 and not any(map(is_alive, pids))


@everywhere
def a_sweep_that_was_cut_off():
    """It wrote down what it was about to kill, and did not get to it."""
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid))
    without_watcher(made)
    end(agent)
    mod.write_proc({**record(made["id"]), "state": "ended", "ended_at": mod.now_iso(), "reason": "session"})
    assert [one["id"] for one in data("procs", "sweep")["ended"]] == [made["id"]]
    assert not any(map(is_alive, pids)) and data("procs", "sweep")["ended"] == []


@everywhere
def a_time_limit():
    made, pids = tree("--no-session", "--max-min", "1")
    without_watcher(made)
    assert data("procs", "sweep")["ended"] == []
    one = record(made["id"])
    one["expires_at"] = one["started_at"]
    mod.write_proc(one)
    assert [ended["reason"] for ended in data("procs", "sweep")["ended"]] == ["time"]
    assert not any(map(is_alive, pids))


@everywhere
def in_the_foreground():
    """It becomes the command: the same PID, stdin, stdout and exit code."""
    got = call("start", "--foreground", "--no-session", "--", "sh", "-c", "cat; exit 7", code=7, input="from stdin")
    assert got.stdout == "from stdin", got
    call("start", "--foreground", "--no-session", "--", "nothing-with-this-name", code=127)
    got = call("start", "--foreground", "--no-session", "--", "sh", "-c", 'echo "$$ ${HOME} %h a b"')
    assert got.stdout.endswith(" %h a b\n") and "$" not in got.stdout
    child = spawn(gate, "start", "--foreground", "--no-session", "--", "sleep", "305")
    until(lambda: mod.first_line(f"/proc/{child.pid}/comm") == "sleep")
    assert [one["pid"] for one in data("procs", "list")["running"]] == [child.pid]
    child.terminate()
    assert child.wait(10) == -signal.SIGTERM
    until(lambda: records() == [] or data("procs", "sweep")["running"] == [])


@everywhere
def what_start_says():
    made = data("start", "--no-session", "--label", "dev server", "--", "sh", "-c", "echo up; echo no >&2; exec sleep 306")
    seen.add(made["pid"])
    until(lambda: open(made["log"]).read() == "up\nno\n" or "scope" in open(made["log"]).read())
    assert os.stat(made["log"]).st_mode & 0o077 == os.stat(mod.proc_path(made["id"])).st_mode & 0o077 == 0
    assert data("procs", "list")["running"][0]["name"] == "dev server"
    fds = os.listdir(f"/proc/{made['pid']}/fd")
    assert sorted(fds) == ["0", "1", "2"], fds
    data("procs", "stop", made["id"])
    assert "cannot run" in json.loads(call("start", "--no-session", "--", "/no/such", code=1).stdout)["errors"][0]
    assert data("procs", "list")["running"] == []
    for words in (["--max-min", "0", "--", "true"], [], ["--session-pid", "1", "--no-session", "--", "true"],
                  ["--session-pid", str(2 ** 22 - 7), "--", "true"], ["--owner", "", "--", "true"]):
        call("start", *words, code=2)
    call("procs", "stop", code=2)
    call("procs", "stop", "ffffffffffff", code=1)


@test
def which_session():
    """The agent above the shell, and not the shell, which is gone as soon as this one command is over."""
    made = os.path.join(state, "made")
    agent = claude("subprocess.run(['setsid', '-w', 'sh', '-c', sys.argv[1]]); time.sleep(300)",
                   f"'{gate}' start -- sleep 307 >'{made}'; exit 0")
    answer = until(lambda: os.path.exists(made) and os.path.getsize(made) and json.load(open(made)))["data"]
    seen.add(answer["pid"])
    assert answer["session_pid"] == agent, answer
    assert data("procs", "sweep")["ended"] == [] and is_alive(answer["pid"])
    kill(agent)
    until(lambda: not is_alive(answer["pid"]))


@everywhere
def one_in_another():
    """What a tracked command starts through `start` ends with that command, and in no case later."""
    inner = os.path.join(state, "inner")
    outer = data("start", "--no-session", "--", "sh", "-c", f"'{gate}' start -- sleep 308 >'{inner}'; exec sleep 309")
    child = until(lambda: os.path.exists(inner) and os.path.getsize(inner) and json.load(open(inner)))["data"]
    seen.update((outer["pid"], child["pid"]))
    assert child["session_pid"] == outer["pid"]
    os.kill(outer["pid"], signal.SIGKILL)
    until(lambda: not is_alive(child["pid"]))


@test
def a_job_of_a_dead_session():
    """The queue alone would let it run on, as its runner lives."""
    data("cpu", "set", "--threads", "2", "--reserve", "0")
    body = "subprocess.run(['setsid', '-w', *sys.argv[1:]])"
    run = [gate, "run", "--class", "unit", "--threads", "2", "--min", "1"]
    agent = claude(body, *run, "--", "sleep", "310")
    until(lambda: data("cpu", "status")["used"] == 2)
    waiting = claude(body, *run, "--", "sleep", "311")
    nohup = spawn("sh", "-c", 'trap "" HUP; exec "$@"', "sh", *run, "--", "sleep", "312")
    jobs = until(lambda: len(found := data("cpu", "status")["jobs"]) == 3 and found)
    runners = {job["pid"] for job in jobs}
    seen.update(runners)
    assert data("procs", "sweep")["ended"] == [] and all(map(is_alive, runners))
    kill(agent)
    kill(waiting)
    swept = data("procs", "sweep")
    assert {(one["kind"], one["reason"], one["name"]) for one in swept["ended"]} == {("job", "session", "sleep")}
    assert len(swept["ended"]) == 2, swept
    until(lambda: [job["pid"] for job in data("cpu", "status")["jobs"]] == [nohup.pid])
    assert is_alive(nohup.pid), "with nohup, it is meant to outlive everybody"
    nohup.terminate()
    nohup.wait(15)


@test
def with_another_version():
    """The queue of the version before this one and that of this one read each other's records."""
    job = {"id": "a" * 12, "state": "running", "class": "unit", "threads": 1}
    rule = {key: value for key, value in json.load(open(make_job(job))).items() if key != "session"}
    assert mod.passes(mod.JOB_RULE, rule) and mod.job_as_tree(rule) is None


def make_job(job):
    path = os.path.join(state, "job.json")
    full = {"v": 1, "name": "x", "folder": "x", "owner": None, "epic_id": None, "device": None, "key": "a" * 64,
            "ticket": 1, "want": 1, "least": 1, "cpus": [], "ceiling": "none", "cgroup": None, "pid": os.getpid(),
            "pid_start": mod.process_start(os.getpid()), "boot_id": mod.boot_id(), "since": mod.now_iso(),
            "session": mod.as_session(os.getpid()), "started_at": mod.now_iso(), "left_at": None, **job}
    assert mod.passes(mod.JOB_RULE, full) and mod.job_as_tree(full)
    json.dump(full, open(path, "w"))
    return path


def cleanup(*words, code=0):
    return data("tmp", "cleanup", "--epic", "example-app-42", *words, code=code)


@everywhere
def the_end_of_a_node_with_one_in_another():
    home = data("tmp", "init", "--epic", "example-app-42", "--issue", "43")["path"]
    pids = os.path.join(state, "pids")
    os.environ["TMPDIR"] = home
    try:
        outer = data("start", "--", "sh", "-c", f"'{gate}' start -- sh -c 'echo $$ >\"$0\"; exec sleep 320' '{pids}'; "
                                                f"'{gate}' run --class unit -- sleep 321")
    finally:
        del os.environ["TMPDIR"]
    inner = int(until(lambda: os.path.exists(pids) and open(pids).read()))
    job = until(lambda: data("cpu", "status")["jobs"])[0]
    seen.update((outer["pid"], inner, job["pid"]))
    got = cleanup("--issue", "43")
    assert len(got["ended"]) >= 2 and got["still_running"] == [] and got["removed"] == [home], got
    assert not any(map(is_alive, (outer["pid"], inner, job["pid"])))


@test
def a_finished_node_whose_agent_works():
    """It can be at its second PR. Only who names the issue ends it."""
    repo = os.path.join(state, "repo")
    subprocess.run(["git", "init", "-q", repo], check=True)
    patch = {"epic": {"title": "x", "repo": "example/app", "issue": 42, "url": "https://github.com/example/app/issues/42",
                      "status": "active", "phase": "execution", "risk_tier": "T2", "default_branch": "main",
                      "provenance": "live"},
             "nodes": {"issue:43": {"type": "issue", "label": "x", "status": "merged"}}}
    data("event", "emit", "--epic", "example-app-42", "--kind", "epic.started", "--actor", "coordinator", "--summary",
         "x", "--repo-dir", repo, "--patch", json.dumps(patch))
    agent = an_agent()
    made, pids = tree("--session-pid", str(agent.pid), "--owner", "child:43", "--epic", "example-app-42")
    got = cleanup()
    assert got["ended"] == [] and [one["id"] for one in got["still_running"]] == [made["id"]]
    assert all(map(is_alive, pids))
    assert len(cleanup("--issue", "43")["ended"]) == 1 and not any(map(is_alive, pids))


@everywhere
def the_end_of_a_node():
    """`tmp cleanup` ends what still runs under it, and leaves what others are working with."""
    agent = an_agent()
    homes = {key: data("tmp", "init", "--epic", "example-app-42", "--issue", key)["path"] for key in ("43", "44")}
    ours, pids = tree_of(homes["43"])
    theirs, others = tree_of(homes["44"], "--session-pid", str(agent.pid))
    assert (record(ours["id"])["owner"], record(ours["id"])["epic_id"]) == ("child:43", "example-app-42")
    # The same session as the one that cleans up, but not named.
    got = cleanup(code=1)
    assert got["ended"] == [] and {one["id"] for one in got["still_running"]} == {ours["id"], theirs["id"]}
    assert got["removed"] == [] and all(map(is_alive, pids + others)) and all(map(os.path.isdir, homes.values()))
    # Somebody else who still works.
    got = cleanup("--issue", "44", code=1)
    assert [one["id"] for one in got["still_running"]] == [theirs["id"]] and "still runs" in got["kept"][0]["reason"]
    assert all(map(is_alive, others)) and os.path.isdir(homes["44"])
    got = cleanup("--issue", "43", "--dry-run", code=None)
    assert [one["id"] for one in got["ended"]] == [ours["id"]] and all(map(is_alive, pids))
    got = cleanup("--issue", "43")
    assert [(one["id"], one["reason"]) for one in got["ended"]] == [(ours["id"], "cleanup")]
    assert not any(map(is_alive, pids)) and got["removed"] == [homes["43"]]
    end(agent)
    assert cleanup()["removed"] == [homes["44"]] and not any(map(is_alive, others))


def tree_of(home, *options):
    """Without --session-pid, its session is the one that `tmp cleanup` finds for itself, too."""
    os.environ["TMPDIR"] = home
    try:
        return tree(*options)
    finally:
        del os.environ["TMPDIR"]


@test
def from_the_inside():
    """A command does not end the tree that it is in."""
    out = os.path.join(state, "out")
    made = data("start", "--no-session", "--owner", "child:43", "--epic", "example-app-42", "--", "sh", "-c",
                f"'{gate}' tmp cleanup --epic example-app-42 --issue 43 >'{out}'; "
                f"'{gate}' procs stop --owner child:43 --epic example-app-42 >>'{out}'; exec sleep 313")
    seen.add(made["pid"])
    lines = until(lambda: os.path.exists(out) and len(got := open(out).read().splitlines()) == 2 and got)
    assert "runs inside of it" in lines[0] and "runs inside of what it would stop" in lines[1], lines
    assert is_alive(made["pid"])
    data("procs", "stop", "--owner", "child:43", "--epic", "example-app-42")
    assert not is_alive(made["pid"])


@test
def what_is_kept_and_for_how_long():
    old = mod.format_iso(mod.utc_now() - mod.dt.timedelta(hours=25))
    for when in (old, mod.now_iso()):
        write_record(state="ended", ended_at=when, reason="session")
    logs = [mod.proc_path(name, "log") for name in ("a" * 12, "b" * 12)]
    for path in logs:
        open(path, "w").close()
    os.utime(logs[0], (time.time() - 90_000,) * 2)
    data("procs", "sweep", "--dry-run")
    assert len(records()) == 2 and os.path.exists(logs[0])
    assert len(data("procs", "sweep")["recent"]) == 1
    assert len(records()) == 1 and [os.path.exists(path) for path in logs] == [False, True]


@test
def a_limit_for_browsers():
    """An optional one for all browser tests of the host together. Other jobs pass those that wait for it."""
    data("cpu", "set", "--threads", "16", "--reserve", "0", "--browser-workers", "3")
    limits = mod.cpu_limits(mod.cpu_settings())
    assert limits.browsers == 6 and data("cpu", "status")["browsers"] == 6

    def job(number, kind="e2e", want=8, least=4, threads=None):
        return {"id": f"{number:012x}", "state": "running" if threads else "waiting", "class": kind, "pid": os.getpid(),
                "ticket": number, "want": want, "least": least, "threads": threads, "device": None, "cpus": []}

    def admit(*jobs):
        return {int(key, 16): got for key, got in mod.admissions(mod.CpuQueue(limits, list(jobs), 0)).items()}

    assert admit(job(1), job(2), job(3, "unit", 4, 2)) == {1: 6, 3: 4}
    assert admit(job(1, threads=4), job(2), job(3, least=2)) == {3: 2}
    assert admit(job(1, want=12, least=12)) == {1: 6}, "more than the limit gets the limit"
    got = call("run", "--class", "e2e", "--", "sh", "-c", "echo $KAIBA_WORKERS")
    assert got.stdout == "3\n"
    data("cpu", "set", "--browser-workers", "auto")
    assert mod.cpu_limits(mod.cpu_settings()).browsers is None
    call("cpu", "set", "--browser-workers", "0", code=2)


def run(number, function, path, way):
    """Whether it passes. It prints one line, so several of them can run at the same time."""
    global state
    os.environ["PATH"] = path
    state = os.path.join(work, str(number))
    os.makedirs(state)
    os.environ["XDG_STATE_HOME"] = state
    label, began = function.__name__.replace("_", " ") + way, time.monotonic()
    try:
        function()
        problem = ""
    except Exception:
        problem = "\n" + traceback.format_exc()
    os.environ["PATH"] = FULL_PATH
    for one in data("procs", "list")["running"]:
        call("procs", "stop", one["id"], code=None)
    for child in started:
        if child.poll() is None:
            end(child)
    started.clear()
    call("procs", "sweep", "--grace", "0", code=None)
    left = [pid for pid in seen if is_alive(pid) and mod.first_line(f"/proc/{pid}/comm") in ("sh", "sleep", "claude")]
    if left:
        problem += f"\nit left {left}"
    seen.clear()
    took = f"{time.monotonic() - began:.1f} s"
    sys.stdout.write(f"{'FAIL' if problem else 'ok'} - {label} ({took}){problem}\n")
    sys.stdout.flush()
    return not problem


state = os.path.join(work, "probe")
os.environ["XDG_STATE_HOME"] = state
HAS_SCOPES = data("start", "--no-session", "--", "true")["tracked_by"] == "cgroup"
print("with scopes" if HAS_SCOPES else "without scopes: systemd cannot be reached", flush=True)
wanted = sys.argv[3:]
tests = [one for one in tests if not wanted or any(word in one[0].__name__ for word in wanted)]
# They mostly wait, so a few at once cost little.
PARTS = 6
parts = []
for part in range(PARTS):
    child = os.fork()
    if child == 0:
        failed = 99
        try:
            failed = sum(not run(number, *one) for number, one in enumerate(tests) if number % PARTS == part)
        finally:
            sys.stdout.flush()
            os._exit(failed)
    parts.append(child)
failed = sum(os.waitstatus_to_exitcode(os.waitpid(child, 0)[1]) for child in parts)
print(f"process-cleanup.sh: {len(tests) - failed} of {len(tests)} passed")
sys.exit(1 if failed else 0)
PY
