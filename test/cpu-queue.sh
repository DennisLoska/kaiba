#!/usr/bin/env bash
# test/cpu-queue.sh - the CPU queue of bin/epic-gate, with real processes that mostly sleep.
# At most 4 threads are ever busy, in a scope that gets 1 CPU, for about 2 seconds.
set -euo pipefail
export LC_ALL=C PYTHONDONTWRITEBYTECODE=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/cq-t.XXXXXX")"
trap 'find "$WORK" -depth -delete 2>/dev/null || true' EXIT

python3 - "$ROOT/bin/epic-gate" "$WORK" <<'PY'
import importlib.machinery, importlib.util, json, os, random, signal, subprocess, sys, time, traceback

gate, work = sys.argv[1:3]
loader = importlib.machinery.SourceFileLoader("epic_gate", gate)
mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("epic_gate", loader))
loader.exec_module(mod)

# The queue of this host, and the job that these tests may be in, must not get in.
for name in ("KAIBA_JOB", "AGENT_WORLD_EMU_POOL_DIR", "TMPDIR"):
    os.environ.pop(name, None)
HAS_CEILING = mod.ceiling_problem(mod.own_cgroup()) is None
tests, state, started = [], "", []


def test(function):
    tests.append(function)
    return function


def setup(name, threads=4, reserve=0):
    global state
    state = os.path.join(work, name)
    os.environ["XDG_STATE_HOME"] = state
    cpu("set", "--threads", str(threads), "--reserve", str(reserve))


def call(*words, code=0, env=None, **more):
    got = subprocess.run([gate, *words], capture_output=True, text=True, timeout=60,
                         env={**os.environ, **(env or {})}, **more)
    assert code is None or got.returncode == code, (words, got.returncode, got.stdout, got.stderr)
    return got


def cpu(*words, code=0, env=None):
    return json.loads(call("cpu", *words, code=code, env=env).stdout)


def status():
    return cpu("status")["data"]


def run(*words, kind="unit", code=0, **more):
    options, command = (words[: words.index("--")], words[words.index("--") + 1 :]) if "--" in words else ((), words)
    return call("run", "--class", kind, *options, "--", *command, code=code, **more)


def start(*words, kind="unit", env=None):
    at = words.index("--")
    child = subprocess.Popen([gate, "run", "--class", kind, *words], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, env={**os.environ, **(env or {})}, start_new_session=True)
    started.append(child)
    return child


def block(threads):
    """A job that holds its threads until the function that comes with it is called, however slow the host is."""
    flag = os.path.join(state, "go")
    child = start("--threads", str(threads), "--", "sh", "-c", 'until [ -e "$0" ]; do sleep 0.05; done', flag)
    until(lambda: jobs("running"))
    return child, lambda: open(flag, "w").close()


def until(what, seconds=30):
    end = time.monotonic() + seconds
    while not (got := what()):
        assert time.monotonic() < end, "timed out"
        time.sleep(0.05)
    return got


def jobs(state_name=None):
    return [job for job in status()["jobs"] if state_name in (None, job["state"])]


def is_alive(pid):
    text = mod.read_text_or_none(f"/proc/{pid}/stat")
    return bool(text) and text.rpartition(")")[2].split()[0] != "Z"


def job(number, state="waiting", kind="unit", want=2, least=None, threads=None, device=None):
    return {"id": f"{number:012x}", "state": state, "class": kind, "ticket": number, "want": want,
            "least": least or want, "threads": threads, "device": device, "cpus": [], "pid": os.getpid()}


def admit(capacity, *all_jobs, outside=0):
    limits = mod.CpuLimits(capacity, 0, capacity, max(1, capacity // 2))
    got = mod.admissions(mod.CpuQueue(limits, list(all_jobs), outside))
    return {int(key, 16): threads for key, threads in got.items()}


@test
def who_may_start():
    assert admit(8, job(1), job(2, want=8, least=4), job(3)) == {1: 2, 2: 6}, "takes what is free"
    assert admit(8, job(1, "running", threads=6), job(2, want=4), job(3, want=1)) == {}, "nobody overtakes"
    assert admit(8, job(1, want=64)) == {1: 8}, "more than there is"
    assert admit(8, job(1, "running", threads=1), job(2, want=64)) == {}, "it waits for all of it"
    emulators = [job(n, "running", "emulator", 4, threads=4) for n in (1, 2)]
    assert admit(16, *emulators, job(3, kind="emulator", want=4), job(4, want=4)) == {4: 4}, "emulators have half"
    assert admit(16, *emulators, job(4, want=64)) == {4: 8}, "what emulators have never comes back in time"
    assert admit(16, job(1, want=16), outside=1) == {1: 12}, "one outside of the queue"
    assert admit(16, job(1, want=16), outside=9) == {1: 8}, "however many, half is left"
    assert admit(16, job(1, "running", want=14, threads=14), job(2, want=1), outside=1) == {}, "less than none free"
    assert admit(1, job(1, "running", "emulator", 1, threads=1), job(2, want=4)) == {}


@test
def every_job_gets_its_turn():
    """Random lines: never more than the capacity, and everybody runs in the end."""
    dice = random.Random(200)
    for _ in range(300):
        capacity, outside = dice.randint(2, 32), dice.randint(0, 5)
        line = []
        for number in range(1, 15):
            kind = dice.choice(["unit", "e2e", "build", "unit", "emulator"])
            want = dice.randint(1, 40)
            line.append(job(number, kind=kind, want=want, least=dice.randint(1, want)))
        while line:
            granted = admit(capacity, *line, outside=outside)
            for one in line:
                if int(one["id"], 16) in granted:
                    one.update(state="running", threads=granted[int(one["id"], 16)])
            running = [one for one in line if one["state"] == "running"]
            assert sum(one["threads"] for one in running) <= capacity, (capacity, line)
            batch = [one for one in running if one["class"] != "emulator"]
            waiting = [one for one in line if one["state"] == "waiting" and one["class"] != "emulator"]
            assert batch or not waiting or granted, ("stuck", capacity, outside, line)
            # Emulators stay for as long as others have something to do, those outside of the queue, too.
            if batch or running:
                line.remove(dice.choice(batch or running))
            else:
                outside = 0


@test
def many_at_once():
    log = os.path.join(state, "log")
    body = 'echo "1 $0 $(date +%s%N)" >>"$1"; sleep 0.3; echo "-1 $0 $(date +%s%N)" >>"$1"'
    sizes = [1, 2, 3, 4, 1, 2, 9, 1, 2, 1]
    children = [start("--threads", str(size), "--", "sh", "-c", body, "{threads}", log) for size in sizes]
    most_cpus = 0
    until(lambda: os.path.isdir(os.path.join(state, "agent-world/cpu/jobs")))
    while any(child.poll() is None for child in children):
        records = [mod.read_json_or(os.path.join(state, "agent-world/cpu/jobs", name))
                   for name in os.listdir(os.path.join(state, "agent-world/cpu/jobs")) if name.endswith(".json")]
        cpus = [n for record in records if record and record["state"] == "running" for n in record["cpus"]]
        assert len(cpus) == len(set(cpus)), f"two jobs on one CPU: {cpus}"
        most_cpus = max(most_cpus, len(cpus))
        time.sleep(0.05)
    assert [child.returncode for child in children] == [0] * len(sizes)
    steps = sorted((int(at), int(sign) * int(size)) for sign, size, at in
                   (line.split() for line in open(log)))
    assert len(steps) == 2 * len(sizes), steps
    used = most = 0
    for _, step in steps:
        used += step
        most = max(most, used)
    assert most <= 4, f"{most} of 4 threads"
    assert most >= 3, f"only {most} of 4 threads were ever used"
    assert jobs() == []


@test
def in_the_order_of_the_line():
    log = os.path.join(state, "log")
    first, let_go = block(3)
    large = start("--threads", "4", "--", "sh", "-c", 'echo large >>"$0"', log)
    until(lambda: len(jobs("waiting")) == 1)
    small = start("--threads", "1", "--", "sh", "-c", 'echo small >>"$0"', log)
    until(lambda: len(jobs("waiting")) == 2)
    time.sleep(1.5)
    assert len(jobs("running")) == 1, "the small one would fit, and has to wait"
    let_go()
    assert [first.wait(20), large.wait(20), small.wait(20)] == [0, 0, 0]
    assert open(log).read().split() == ["large", "small"]


@test
def a_suspended_runner():
    """It holds nobody up, and has its old place when it goes on."""
    blocker, let_go = block(4)
    asleep = start("--threads", "4", "--", "true")
    until(lambda: jobs("waiting"))
    os.kill(asleep.pid, signal.SIGSTOP)
    let_go()
    run("--threads", "4", "--", "true")
    assert blocker.wait(5) == 0 and asleep.poll() is None
    os.kill(asleep.pid, signal.SIGCONT)
    assert asleep.wait(10) == 0


@test
def a_killed_runner():
    """Its whole tree ends, also a detached grandchild, and the threads are free again."""
    pids = os.path.join(state, "pids")
    body = 'echo $$ >>"$0"; setsid sh -c \'echo $$ >>"$0"; exec sleep 61\' "$0" & exec sleep 62'
    runner = start("--threads", "4", "--", "sh", "-c", body, pids)
    until(lambda: os.path.exists(pids) and len(open(pids).read().split()) == 2)
    os.kill(runner.pid, signal.SIGKILL)
    runner.wait()
    began = time.monotonic()
    run("--threads", "4", "--", "true")
    assert time.monotonic() - began < 5, "the next job waited"
    command, grandchild = map(int, open(pids).read().split())
    until(lambda: not is_alive(command), 5)
    if HAS_CEILING:
        assert not is_alive(grandchild), "a detached process went on"
    elif is_alive(grandchild):
        os.kill(grandchild, signal.SIGKILL)
    assert jobs() == []


@test
def a_killed_runner_and_watchdog():
    """Without its watchdog, the tree counts until the next one in the line has ended it."""
    if not HAS_CEILING:
        return
    runner = start("--threads", "4", "--", "sleep", "63")
    record = until(lambda: jobs("running"))[0]
    procs = f"/sys/fs/cgroup{record['cgroup']}/cgroup.procs"
    lock = os.path.join(state, "agent-world/cpu/jobs", f"{record['id']}.lock")
    watchdogs = until(lambda: [pid for pid in open(procs).read().split()
                               if lock in (mod.read_text_or_none(f"/proc/{pid}/cmdline") or "").split("\0")
                               and mod.first_line(f"/proc/{pid}/comm") == "flock"])
    os.kill(int(watchdogs[0]), signal.SIGKILL)
    command = [int(pid) for pid in open(procs).read().split() if mod.first_line(f"/proc/{pid}/comm") == "sleep"]
    os.kill(runner.pid, signal.SIGKILL)
    runner.wait()
    run("--threads", "4", "--", "true")
    assert jobs() == [] and not any(map(is_alive, command))


@test
def only_its_own_scope():
    """A record cannot point the queue at the processes of somebody else."""
    other = "/user.slice/user-1000.slice/other.scope"
    for path in (other, f"{other}/kaiba-job-{'b' * 12}.scope", f"/a/../kaiba-job-{'a' * 12}.scope",
                 f"/kaiba-job-{'a' * 12}.scope/below", None):
        assert mod.scope_dir({"id": "a" * 12, "cgroup": path}) is None, path
    assert mod.scope_dir({"id": "a" * 12, "cgroup": f"/x/kaiba-job-{'a' * 12}.scope"})


@test
def signals_and_exit_codes():
    assert run("sh", "-c", "exit 7", code=7).stdout == ""
    assert run("nothing-with-this-name", code=127).stdout == ""
    assert run("sh", "-c", "kill -KILL $$", code=137)
    assert run("printf", "%s ", "$$", "${HOME}", "$HOME", "%h", "a b").stdout == "$$ ${HOME} $HOME %h a b "
    assert run("cat", input="from stdin").stdout == "from stdin", "stdin and stdout belong to the job"
    log = os.path.join(state, "log")
    child = start("--", "sh", "-c", 'trap "echo stopped >>$0; exit 9" TERM; echo up >>"$0"; sleep 30 & wait', log)
    until(lambda: os.path.exists(log))
    child.terminate()
    assert child.wait(15) == 9 and open(log).read().split() == ["up", "stopped"]
    assert jobs() == []


@test
def an_ignored_signal():
    """With nohup, a job outlives its terminal."""
    log = os.path.join(state, "log")
    words = ["nohup", gate, "run", "--class", "unit", "--", "sh", "-c", 'echo up >"$0"; sleep 12; echo done >"$0"', log]
    child = subprocess.Popen(words, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    started.append(child)
    until(lambda: os.path.exists(log) and open(log).read())
    child.send_signal(signal.SIGHUP)
    assert child.wait(20) == 0 and open(log).read() == "done\n"


@test
def the_memory_of_its_session():
    """A job does not get around the memory limit of the scope that it was started in."""
    if not HAS_CEILING:
        return
    body = 'd=/sys/fs/cgroup$(sed "s/^0:://" /proc/self/cgroup); cat $d/memory.max $d/memory.swap.max'
    got = subprocess.run(
        ["systemd-run", "--user", "--scope", "--quiet", "--collect", "-p", "MemoryMax=512M", "-p", "MemorySwapMax=64M",
         "--", gate, "run", "--class", "unit", "--", "sh", "-c", body.replace("$", "$$")], capture_output=True, text=True)
    assert got.stdout.split() == [str(512 << 20), str(64 << 20)], got


@test
def stopped_at_its_start():
    """No empty scope stays in systemd, and nothing runs twice when the note about the scope fails."""
    if not HAS_CEILING:
        return
    for _ in range(4):
        child = start("--", "sleep", "66")
        record = until(lambda: jobs("running"))[0]
        child.kill()
        child.wait()
        assert jobs() == []
        until(lambda: not os.path.exists(f"/sys/fs/cgroup{record['cgroup']}"), 5)
    log = os.path.join(state, "log")
    job = {"id": "c" * 12, "threads": 1}
    words = mod.scope_command(job, mod.own_cgroup(), ["sh", "-c", 'echo ran >>"$0"', log])
    os.makedirs(os.path.join(state, "agent-world/cpu/jobs", f"{job['id']}.cgroup"), exist_ok=True)
    assert subprocess.run(words, capture_output=True).returncode == 125 and not os.path.exists(log)
    shim = words.index("-c")
    here = subprocess.run(["/bin/sh", *words[shim:]], capture_output=True)
    assert here.returncode == 125 and not os.path.exists(log), "not in the scope of the job"


@test
def nothing_stays_behind():
    pids = os.path.join(state, "pids")
    got = run("sh", "-c", 'setsid sleep 64 & echo $! >"$0"; sleep 0.3', pids)
    if HAS_CEILING:
        assert "ends 1 process(es)" in got.stderr and "sleep" in got.stderr, got.stderr
        assert not is_alive(int(open(pids).read()))
    else:
        os.kill(int(open(pids).read()), signal.SIGKILL)


@test
def a_job_in_a_job():
    inner = [gate, "run", "--class", "e2e", "--threads", "4", "--", "sh", "-c", "echo $KAIBA_THREADS $KAIBA_WORKERS"]
    got = run("--threads", "4", "--", *inner)
    assert got.stdout.split() == ["4", "2"] and "already inside" in got.stderr, got
    got = run("--threads", "1", "--", *inner)
    assert got.stdout.split() == ["1", "1"], "never more than its parent has"
    if HAS_CEILING:
        assert run("--threads", "1", "--", "env", "-u", "KAIBA_JOB", *inner).stdout.split() == ["1", "1"]
    # A shell that still has the variable of a job that is over is not in it.
    assert "already inside" not in run("true", env={"KAIBA_JOB": "0" * 12}).stderr


@test
def more_than_there_is():
    got = run("--threads", "64", "--", "sh", "-c", "echo $KAIBA_THREADS")
    assert got.stdout.strip() == "4" and "asked for 64 threads, and this host gives 4 at most" in got.stderr, got


@test
def what_the_tool_gets():
    got = run("--threads", "3", "--", "sh", "-c", 'echo "$0 $GOMAXPROCS $KAIBA_WORKERS"; nproc', "-j{threads}", kind="e2e")
    want = ["-j3", "3", "1"] + (["3"] if (os.cpu_count() or 1) >= 3 else [])
    assert got.stdout.split()[: len(want)] == want, got
    record = {}
    child = start("--label", "suite", "--", "sleep", "5")
    record = until(lambda: jobs("running"))[0]
    assert record["name"] == "suite" and record["pid"] == child.pid, record
    assert record["pid_start"] == mod.process_start(child.pid), record
    child.terminate()
    child.wait(15)
    assert mod.job_name(["/opt/bun", "test"]) == "bun test"
    assert mod.job_name(["curl", "https://token@example.com"]) == "curl", "no private argument"


@test
def whose_job():
    """The workspace of `tmp init` says who it is, so nobody has to."""
    folder = os.path.join(state, "agent-world/tmp/example-app-42/43")
    os.makedirs(folder)
    child = start("--", "sleep", "5", env={"TMPDIR": folder})
    record = until(lambda: jobs("running"))[0]
    assert (record["owner"], record["epic_id"]) == ("child:43", "example-app-42"), record
    child.terminate()
    child.wait(15)


@test
def a_place_is_kept():
    blocker, let_go = block(4)
    log = os.path.join(state, "log")
    mine = ("--threads", "4", "--", "sh", "-c", 'echo mine >>"$0"', log)
    got = run("--max-wait", "0", *mine, code=75)
    assert got.stdout == "" and "keep the place" in got.stderr, got
    other = start("--threads", "4", "--", "sh", "-c", 'echo other >>"$0"', log)
    until(lambda: jobs("waiting"))
    again = start(*mine)
    until(lambda: len(jobs("waiting")) == 2)
    let_go()
    assert [blocker.wait(20), other.wait(20), again.wait(20)] == [0, 0, 0]
    assert open(log).read().split() == ["mine", "other"], "it asked first"


@test
def the_ceiling():
    """4 busy threads with 1 CPU, also after they allowed themselves every CPU."""
    if not HAS_CEILING:
        return
    body = """
import os, threading, time
for _ in range(4):
    if os.fork() == 0:
        os.sched_setaffinity(0, range(os.cpu_count()))
        end = time.monotonic() + 2
        while time.monotonic() < end: pass
        os._exit(0)
began = time.monotonic()
for _ in range(4): os.wait()
took = time.monotonic() - began
used = os.times()
print((used.children_user + used.children_system) / took)
"""
    used = float(run("--threads", "1", "--", sys.executable, "-c", body).stdout)
    assert 0.5 < used < 1.3, f"{used} CPUs with a grant of 1"


@test
def without_systemd():
    env = {"XDG_RUNTIME_DIR": os.path.join(state, "nothing")}
    got = run("--threads", "1", "--", "nproc", env=env)
    assert "no hard ceiling: the systemd user manager cannot be reached" in got.stderr, got.stderr
    assert got.stdout.strip() == "1" and "CPU affinity only" in got.stderr, got
    # systemd-run that fails: the job still runs, once.
    tools = os.path.join(state, "tools")
    os.makedirs(tools)
    with open(os.path.join(tools, "systemd-run"), "w") as fh:
        fh.write("#!/bin/sh\necho 'no bus' >&2\nexit 1\n")
    os.chmod(fh.name, 0o755)
    got = run("echo", "once", env={"PATH": f"{tools}:{os.environ['PATH']}"})
    assert got.stdout == "once\n", got
    if HAS_CEILING:
        assert "without a hard ceiling" in got.stderr, got
    child = start("--threads", "4", "--", "sleep", "65", env=env)
    until(lambda: jobs("running"))
    child.kill()
    child.wait()
    run("--threads", "4", "--", "true", env=env)
    assert jobs() == []


@test
def emulators_count():
    setup("emulators_count", threads=16)
    device = ("--device", "emulator-5554")
    lease = ("lease", "acquire", "emulators", *device, "--owner", "t")
    for wrong in ((), ("--device", "x")):
        call("run", "--class", "emulator", *wrong, "--", "true", code=2)
    call("run", "--class", "unit", *device, "--", "true", code=2)
    assert "nobody has a lease for emulator-5554" in run(*device, "--", "true", kind="emulator", code=1).stdout
    call(*lease)
    assert status()["outside"] == {"emulators": 1, "threads": 4}, "one that runs without the queue"
    assert "has 12 thread" in run("--threads", "16", "--", "true").stderr
    child = start(*device, "--", "sleep", "30", kind="emulator")
    until(lambda: jobs("running"))
    got = status()
    assert got["outside"]["threads"] == 0 and got["used"] == 4, got
    child.terminate()
    child.wait(15)


@test
def no_waiting_in_a_job():
    """Who waits for a lease with threads in hand can wait for somebody who waits for threads."""
    scope = ("--scope", "example/app")
    call("lease", "acquire", "repo-release", *scope, "--owner", "a")
    ask = ("lease", "acquire", "repo-release", *scope, "--owner", "b")
    got = json.loads(run(gate, *ask, code=4).stdout)
    assert "has to come last" in got["errors"][0] and got["data"]["deadlock"] is None, got
    assert not os.path.exists(os.path.join(state, "agent-world/waits")), "it does not wait"
    call(*ask, code=3)


@test
def settings():
    setup("settings", threads=8, reserve=3)
    got = status()
    assert (got["threads"], got["capacity"], got["services"]) == (8, 5, 2), got
    assert cpu("set", "--reserve", "auto")["data"]["capacity"] == 6
    assert cpu("set", "--threads", "auto")["data"]["threads"] == os.cpu_count()
    for wrong in (("--threads", "0"), ("--reserve", "-1"), ("--reserve", "x"), ()):
        cpu("set", *wrong, code=2)
    cpu("set", "--threads", "4", "--reserve", "4", code=2)
    with open(os.path.join(state, "agent-world/cpu/settings.json"), "w") as fh:
        fh.write("broken")
    assert status()["threads"] == os.cpu_count(), "a broken file is none"
    for wrong in (("run", "--class", "unit"), ("run", "--class", "x", "--", "true"), ("lease", "list", "--", "true"),
                  ("run", "--class", "unit", "--threads", "2", "--min", "3", "--", "true")):
        assert json.loads(call(*wrong, code=2).stdout)["ok"] is False


@test
def the_guard_files():
    if not HAS_CEILING:
        return
    setup("the_guard_files", threads=8, reserve=2)
    config, tools = os.path.join(state, "config"), os.path.join(state, "tools")
    os.makedirs(tools)
    log = os.path.join(state, "log")
    with open(os.path.join(tools, "systemctl"), "w") as fh:
        fh.write(f'#!/bin/sh\necho "$*" >>{log}\n')
    os.chmod(fh.name, 0o755)
    env = {"XDG_CONFIG_HOME": config, "PATH": f"{tools}:{os.environ['PATH']}"}
    units = os.path.join(config, "systemd/user")
    assert len(cpu("guard", "on", "--dry-run", env=env)["data"]["changed"]) == 4 and not os.path.exists(config)
    cpu("guard", "on", env=env)
    texts = {name: open(os.path.join(folder, name)).read().splitlines()[-1]
             for folder, _, names in os.walk(units) for name in (os.path.join(folder, n) for n in names)}
    texts = {os.path.relpath(path, units): text for path, text in texts.items()}
    assert texts == {
        "app-t3code-agents-.slice.d/50-kaiba-cpu.conf": "CPUQuota=200%",
        "app-t3code-agents-kaibajobs.slice.d/60-kaiba-cpu.conf": "CPUQuota=600%",
        "kaiba-agents.slice.d/50-kaiba-cpu.conf": "CPUQuota=200%",
        "kaiba-jobs.slice.d/60-kaiba-cpu.conf": "CPUQuota=600%",
    }, texts
    assert open(log).read().count("daemon-reload") == 1
    assert cpu("guard", "on", env=env)["data"]["changed"] == {} and open(log).read().count("daemon-reload") == 2
    assert cpu("guard", "off", env=env)["data"]["changed"] and os.listdir(units) == []
    os.makedirs(os.path.join(units, "kaiba-agents.slice.d"))
    own = os.path.join(units, "kaiba-agents.slice.d/50-kaiba-cpu.conf")
    with open(own, "w") as fh:
        fh.write("[Slice]\n")
    cpu("guard", "on", env=env, code=1)
    cpu("guard", "off", env=env)
    assert os.path.exists(own), "a file of somebody else"
    with open(os.path.join(tools, "systemctl"), "w") as fh:
        fh.write("#!/bin/sh\nexit 1\n")
    assert "did not read them" in cpu("guard", "off", env=env, code=6)["errors"][0]


@test
def the_guard_in_systemd():
    """In a user manager of its own: work that skips the queue is held, and jobs are not."""
    if not HAS_CEILING:
        return
    setup("the_guard_in_systemd", threads=8, reserve=2)
    base = subprocess.run(["mktemp", "-d", "/tmp/cq.XXXX"], capture_output=True, text=True, check=True).stdout.strip()
    runtime = os.path.join(base, "run")
    os.makedirs(runtime, mode=0o700)
    script = r'''
export XDG_RUNTIME_DIR=$1 XDG_CONFIG_HOME=$2; unset DBUS_SESSION_BUS_ADDRESS NOTIFY_SOCKET
manager=; for path in /usr/lib/systemd/systemd /lib/systemd/systemd; do [ -x $path ] && manager=$path && break; done
$manager --user --unit=basic.target >/dev/null 2>&1 & own=$!
for i in $(seq 60); do [ -S $1/systemd/private ] && systemctl --user is-active -q basic.target && break; sleep .1; done
inside() { systemd-run --user --scope --quiet --collect --slice=$1 -- sleep 20 & }
inside app-t3code-agents-example.slice; inside app-t3code-agents-kaibajobs.slice; inside kaiba-agents.slice
for i in $(seq 60); do [ "$(systemctl --user list-units --type=scope --no-legend | wc -l)" -ge 3 ] && break; sleep .1; done
"$3" cpu guard on; "$3" cpu guard off; systemctl --user exit; wait $own
'''
    got = subprocess.run(
        ["systemd-run", "--user", "--scope", "--quiet", "--collect", "-p", "Delegate=yes", "-p", "CPUQuota=200%",
         "timeout", "40", "bash", "-c", script, "bash", runtime, os.path.join(state, "config"), gate],
        capture_output=True, text=True)
    lines = [json.loads(line) for line in got.stdout.splitlines() if line.startswith("{")]
    found = [{entry["slice"]: entry["threads"] for entry in line["data"]["slices"]} for line in lines]
    names = ("app-t3code-agents-example.slice", "app-t3code-agents-kaibajobs.slice", "kaiba-agents.slice")
    assert found == [dict(zip(names, (2, 6, 2))), dict.fromkeys(names)], (got.stdout, got.stderr)
    # systemd makes files there that not even their owner may read.
    subprocess.run(["chmod", "-R", "u+rwX", base], check=False)
    subprocess.run(["find", base, "-depth", "-delete"], check=False)


def attempt(function):
    """Run one case in this process, which is its own. Every case has its own queue."""
    at = time.monotonic()
    problem = None
    try:
        setup(function.__name__)
        function()
    except BaseException as exc:
        where = [frame.lineno for frame in traceback.extract_tb(exc.__traceback__) if frame.filename == "<stdin>"]
        problem = f"(lines {where}): {exc!r:.900}"
    for child in started:
        if child.poll() is None:
            child.kill()
            child.wait()
    took = f"({time.monotonic() - at:.1f} s)"
    print(f"ok: {function.__name__} {took}" if problem is None else f"FAIL: {function.__name__} {problem}", flush=True)
    os._exit(problem is not None)


AT_ONCE = 4  # nearly all of it is sleep
only = os.environ.get("CQ_ONLY", "").split()
todo = [function for function in tests if not only or function.__name__ in only]
count, failed, running = len(todo), 0, 0
began = time.monotonic()
while todo or running:
    if todo and running < AT_ONCE:
        function = todo.pop(0)
        running += 1
        if os.fork() == 0:
            attempt(function)
        continue
    failed += os.wait()[1] != 0
    running -= 1
ceiling = "" if HAS_CEILING else ", without the tests of the hard ceiling: " + str(mod.ceiling_problem(mod.own_cgroup()))
print(f"{count} cases, {failed} failed{ceiling}, {time.monotonic() - began:.0f} s")
sys.exit(bool(failed))
PY
