#!/usr/bin/env bash
# test/epic-gate.sh - contract tests for bin/epic-gate (Epic contract v1)
set -euo pipefail
export LC_ALL=C
export PYTHONDONTWRITEBYTECODE=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GATE="$ROOT/bin/epic-gate"
FIXTURES="$ROOT/contracts/epic/v1/fixtures"

if [ ! -x "$GATE" ]; then
  printf 'FAIL: %s is missing or not executable\n' "$GATE" >&2
  exit 1
fi

TMPROOT="$(mktemp -d "${TMPDIR:-/tmp}/eg-t.XXXXXX")"
# Keep base XDG path short so tmp init stays well under 80 chars.
SHORT_TMP="$(mktemp -d "/tmp/eg.XXXX")"
PIDS_TO_KILL=()

cleanup() {
  local p
  if [ "${#PIDS_TO_KILL[@]}" -gt 0 ]; then
    for p in "${PIDS_TO_KILL[@]}"; do
      kill "$p" 2>/dev/null || true
      wait "$p" 2>/dev/null || true
    done
  fi
  if [ -d "$TMPROOT" ]; then
    find "$TMPROOT" -depth -delete 2>/dev/null || true
  fi
  if [ -d "$SHORT_TMP" ]; then
    find "$SHORT_TMP" -depth -delete 2>/dev/null || true
  fi
}
trap cleanup EXIT

passed=0
pass() { passed=$((passed + 1)); printf 'ok: %s\n' "$1"; }
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

assert_json_ok() {
  local json_text="$1" desc="$2"
  python3 -c '
import json, sys
obj = json.loads(sys.argv[1])
assert isinstance(obj, dict), "not an object"
for k in ("ok", "command", "checks", "errors", "data"):
    assert k in obj, f"missing key {k}"
assert obj["ok"] is True, f"expected ok=true, got {obj}"
' "$json_text" || fail "$desc (got: $json_text)"
}

assert_json_fail() {
  local json_text="$1" desc="$2"
  python3 -c '
import json, sys
obj = json.loads(sys.argv[1])
assert isinstance(obj, dict), "not an object"
for k in ("ok", "command", "checks", "errors", "data"):
    assert k in obj, f"missing key {k}"
assert obj["ok"] is False, f"expected ok=false, got {obj}"
' "$json_text" || fail "$desc (got: $json_text)"
}

# Isolate XDG_STATE_HOME for every test
export XDG_STATE_HOME="$SHORT_TMP/s"
mkdir -p "$XDG_STATE_HOME"

# ---------------------------------------------------------------------------
# 1. Golden fixture parity: RFC 7386 merge-patch + example-app-42 fold + schema
# ---------------------------------------------------------------------------
python3 - "$GATE" "$FIXTURES" <<'PY' || fail "1: golden fixture fold & schema parity"
import importlib.machinery, importlib.util, json, os, sys

gate_path, fixtures = sys.argv[1], sys.argv[2]
loader = importlib.machinery.SourceFileLoader("epic_gate", gate_path)
spec = importlib.util.spec_from_loader("epic_gate", loader)
mod = importlib.util.module_from_spec(spec)
loader.exec_module(mod)

with open(os.path.join(fixtures, "merge-patch.json"), encoding="utf-8") as fh:
    cases = json.load(fh)
for c in cases:
    got = mod.merge_patch(c["target"], c["patch"])
    assert got == c["result"], f"merge-patch failed on {c['name']}: {got!r} != {c['result']!r}"

ex_dir = os.path.join(fixtures, "example-app-42")
with open(os.path.join(ex_dir, "events.jsonl"), encoding="utf-8") as fh:
    events = [json.loads(line) for line in fh if line.strip()]
for ev in events:
    mod.validate_event(ev)
folded = mod.fold_events(events)
mod.validate_state(folded)
with open(os.path.join(ex_dir, "state.json"), encoding="utf-8") as fh:
    golden = json.load(fh)
assert folded == golden, "folded state differs from golden state.json"

for name in ("43.json", "44.json", "45.json", "example-docs-7.json"):
    with open(os.path.join(ex_dir, "handoffs", name), encoding="utf-8") as fh:
        mod.validate_handoff(json.load(fh))
with open(os.path.join(ex_dir, "hazards.jsonl"), encoding="utf-8") as fh:
    for line in fh:
        if line.strip():
            mod.validate_hazard(json.loads(line))
with open(os.path.join(ex_dir, "summary", "executive-summary.json"), encoding="utf-8") as fh:
    mod.validate_executive_summary(json.load(fh))
PY
pass "1: RFC 7386 merge-patch & example-app-42 golden fixture parity"

# ---------------------------------------------------------------------------
# 2. event emit: epic.started, registry, backfill, validation, truncated state self-repair
# ---------------------------------------------------------------------------
REPO1="$TMPROOT/repo1"
mkdir -p "$REPO1"
git -C "$REPO1" init -q -b main
git -C "$REPO1" config user.email "test@example.com"
git -C "$REPO1" config user.name "Test User"
printf 'hello\n' >"$REPO1/README.md"
git -C "$REPO1" add README.md
git -C "$REPO1" commit -q -m "initial"

# Unregistered epic fails with exit 2
rc=0
out="$("$GATE" event emit --epic missing-epic-1 --kind note --actor coordinator --summary "nope")" || rc=$?
[ "$rc" -eq 2 ] || fail "2a: unregistered epic exits 2 (got $rc)"
assert_json_fail "$out" "2a: unregistered epic JSON"

# Invalid calendar date rejected with exit 2
rc=0
out="$("$GATE" event emit --epic example-app-99 --kind epic.started --actor coordinator --summary "bad date" \
  --ts "2026-02-30T00:00:00.000Z" --repo-dir "$REPO1" \
  --patch '{"epic":{"title":"T","repo":"example/app","issue":99,"url":"https://github.com/example/app/issues/99","status":"active","phase":"charter","provenance":"live"}}')" || rc=$?
[ "$rc" -eq 2 ] || fail "2b: invalid calendar date 2026-02-30 exits 2 (got $rc)"
assert_json_fail "$out" "2b: invalid calendar date JSON"

# Valid epic.started with --ts (backfill)
out="$("$GATE" event emit --epic example-app-99 --kind epic.started --actor coordinator --summary "Epic started" \
  --ts "2026-01-05T09:00:00.000Z" --repo-dir "$REPO1" \
  --patch '{"epic":{"title":"Test Epic","repo":"example/app","issue":99,"url":"https://github.com/example/app/issues/99","status":"active","phase":"charter","default_branch":"main","provenance":"live"},"nodes":{"issue:1":{"type":"issue","label":"First task","status":"pending","repo":"example/app","owned_paths":["src/**"]}}}')"
assert_json_ok "$out" "2c: epic.started succeeds"

EPIC_DIR="$REPO1/.git/info/epics/example-app-99"
[ -f "$EPIC_DIR/events.jsonl" ] || fail "2c: events.jsonl created"
[ -f "$EPIC_DIR/state.json" ] || fail "2c: state.json created"
[ -f "$XDG_STATE_HOME/agent-world/registry/example-app-99.json" ] || fail "2c: registry entry created"

# Verify provenance=backfill from --ts
python3 -c '
import json, sys
ev = json.loads(open(sys.argv[1]).readline())
assert ev["seq"] == 1 and ev["provenance"] == "backfill", ev
' "$EPIC_DIR/events.jsonl" || fail "2c: --ts sets provenance=backfill"

# Decreasing --ts rejected with exit 2
rc=0
out="$("$GATE" event emit --epic example-app-99 --kind note --actor coordinator --summary "past" --ts "2026-01-05T08:59:59.000Z")" || rc=$?
[ "$rc" -eq 2 ] || fail "2d: decreasing --ts exits 2 (got $rc)"
assert_json_fail "$out" "2d: decreasing --ts JSON"

# Null inside array in patch rejected with exit 2 and writes nothing
before_lines="$(wc -l <"$EPIC_DIR/events.jsonl")"
rc=0
out="$("$GATE" event emit --epic example-app-99 --kind note --actor coordinator --summary "bad array" \
  --patch '{"nodes":{"issue:1":{"owned_paths":["a",null]}}}')" || rc=$?
[ "$rc" -eq 2 ] || fail "2e: null inside array exits 2 (got $rc)"
[ "$(wc -l <"$EPIC_DIR/events.jsonl")" -eq "$before_lines" ] || fail "2e: failed emit writes nothing"

# --status shorthand requires --node
rc=0
out="$("$GATE" event emit --epic example-app-99 --kind note --actor coordinator --summary "no node" --status running)" || rc=$?
[ "$rc" -eq 2 ] || fail "2f: --status without --node exits 2 (got $rc)"

# Truncate state.json and verify next event emit self-repairs it cleanly!
printf '{"v":1,"broken' >"$EPIC_DIR/state.json"
out="$("$GATE" event emit --epic example-app-99 --kind child.launched --actor coordinator --node issue:1 --status running --summary "Launched issue 1")"
assert_json_ok "$out" "2g: emit after truncated state.json succeeds"
python3 -c '
import json, sys
st = json.load(open(sys.argv[1]))
assert st["seq"] == 2, st["seq"]
assert st["nodes"]["issue:1"]["status"] == "running", st["nodes"]["issue:1"]
' "$EPIC_DIR/state.json" || fail "2g: truncated state.json self-repaired"

# Backfill after live event rejected with exit 2
rc=0
out="$("$GATE" event emit --epic example-app-99 --kind note --actor coordinator --summary "late backfill" --ts "2099-01-01T00:00:00.000Z")" || rc=$?
[ "$rc" -eq 2 ] || fail "2h: backfill after live exits 2 (got $rc)"
pass "2: event emit validation, backfill provenance, and truncated state.json self-repair"

# ---------------------------------------------------------------------------
# 3. 20 parallel event emits -> gapless seq 1..N
# ---------------------------------------------------------------------------
PAR_DIR="$TMPROOT/par-events"
mkdir -p "$PAR_DIR"
pids=()
for i in $(seq 1 20); do
  "$GATE" event emit --epic example-app-99 --kind note --actor coordinator --summary "parallel-$i" >"$PAR_DIR/$i.out" 2>"$PAR_DIR/$i.err" &
  pids+=("$!")
done
for p in "${pids[@]}"; do
  wait "$p" || fail "3: parallel event emit exited non-zero"
done

python3 - "$EPIC_DIR/events.jsonl" "$EPIC_DIR/state.json" <<'PY' || fail "3: 20 parallel event emits gapless seq"
import json, sys
events = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
seqs = [e["seq"] for e in events]
assert seqs == list(range(1, 23)), f"expected 1..22, got {seqs}"
for a, b in zip(events, events[1:]):
    assert b["ts"] >= a["ts"], f"ts decreased: {a['ts']} -> {b['ts']}"
st = json.load(open(sys.argv[2]))
assert st["seq"] == 22, f"state.json seq={st['seq']} != 22"
PY
pass "3: 20 parallel event emits produce gapless seq and consistent state.json"

# ---------------------------------------------------------------------------
# 4. hazard emit (open + resolve last-line-wins)
# ---------------------------------------------------------------------------
out="$("$GATE" hazard emit --epic example-app-99 --category disk-pressure --severity critical --node issue:1 --summary "Disk 95% full" --evidence '{"used":95}')"
assert_json_ok "$out" "4a: open critical hazard"
HAZ_ID="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["data"]["hazard_id"])' "$out")"

out="$("$GATE" hazard emit --epic example-app-99 --resolve "$HAZ_ID" --mitigation "Cleaned temp files")"
assert_json_ok "$out" "4b: resolve hazard"

python3 - "$EPIC_DIR/hazards.jsonl" "$EPIC_DIR/events.jsonl" "$HAZ_ID" <<'PY' || fail "4c: hazard last-line-wins and resolved event severity"
import json, sys
lines = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
assert len(lines) == 2
assert lines[0]["status"] == "open" and lines[0]["severity"] == "critical"
assert lines[1]["hazard_id"] == sys.argv[3]
assert lines[1]["status"] == "resolved"
assert lines[1]["severity"] == "critical"
assert lines[1]["category"] == "disk-pressure"
assert lines[1]["evidence"] == {"used": 95}
assert lines[1]["mitigation"] == "Cleaned temp files"
evs = [json.loads(l) for l in open(sys.argv[2]) if l.strip()]
assert evs[-1]["kind"] == "hazard.resolved" and evs[-1]["severity"] == "info"
assert evs[-2]["kind"] == "hazard.opened" and evs[-2]["severity"] == "critical"
PY
pass "4: hazard emit open and resolve (last-line-wins, preserved severity, info event)"

# ---------------------------------------------------------------------------
# 5. handoff write (valid <=2 PRs, rejects 3 PRs)
# ---------------------------------------------------------------------------
SHA1="1111111111111111111111111111111111111111"
SHA2="2222222222222222222222222222222222222222"
SHA3="3333333333333333333333333333333333333333"

cat >"$TMPROOT/hf-bad3.json" <<EOF
{"v":1,"epic_id":"example-app-99","issue":"1","repo":"example/app","status":"ready","thread_url":null,
 "prs":[
   {"number":1,"url":"https://github.com/example/app/pull/1","head_sha":"$SHA1","verification":[],"council":null,"ci":{"state":"passed","url":null},"backlog":[]},
   {"number":2,"url":"https://github.com/example/app/pull/2","head_sha":"$SHA2","verification":[],"council":null,"ci":{"state":"passed","url":null},"backlog":[]},
   {"number":3,"url":"https://github.com/example/app/pull/3","head_sha":"$SHA3","verification":[],"council":null,"ci":{"state":"passed","url":null},"backlog":[]}
 ],
 "blockers":[],"resources_released":true,"notes":"too many","ts":"2026-01-05T10:00:00.000Z"}
EOF

rc=0
out="$("$GATE" handoff write --epic example-app-99 --issue 1 --input "$TMPROOT/hf-bad3.json")" || rc=$?
[ "$rc" -eq 2 ] || fail "5a: handoff with 3 PRs exits 2 (got $rc)"
assert_json_fail "$out" "5a: handoff 3 PRs JSON"
[ ! -e "$EPIC_DIR/handoffs/1.json" ] || fail "5a: rejected handoff writes nothing"

cat >"$TMPROOT/hf-ok.json" <<EOF
{"v":1,"epic_id":"example-app-99","issue":"1","repo":"example/app","status":"ready","thread_url":"t3-thread://v2/example/1",
 "prs":[
   {"number":1,"url":"https://github.com/example/app/pull/1","head_sha":"$SHA1",
    "verification":[{"cmd":"bash test/ok.sh","exit_code":0,"summary":"ok"}],
    "council":{"round":1,"verdict":"PASS","head_sha":"$SHA1"},
    "ci":{"state":"passed","url":"https://github.com/example/app/actions/runs/1"},
    "backlog":[]}
 ],
 "blockers":[],"resources_released":true,"notes":"done","ts":"2026-01-05T10:00:00.000Z"}
EOF

out="$("$GATE" handoff write --epic example-app-99 --issue 1 --input "$TMPROOT/hf-ok.json")"
assert_json_ok "$out" "5b: valid handoff write succeeds"
[ -f "$EPIC_DIR/handoffs/1.json" ] || fail "5b: handoff file written"
pass "5: handoff write enforces max 2 PRs cap and strict schema"

# ---------------------------------------------------------------------------
# 6. pre-council (clean tree, exact HEAD, non-default branch, U+2014, owned_paths, standalone)
# ---------------------------------------------------------------------------
MAIN_HEAD="$(git -C "$REPO1" rev-parse HEAD)"

# On default branch -> fails exit 1
rc=0
out="$("$GATE" pre-council --repo-dir "$REPO1" --head "$MAIN_HEAD")" || rc=$?
[ "$rc" -eq 1 ] || fail "6a: pre-council on default branch exits 1 (got $rc)"

# Create feature branch with clean file inside owned_paths (src/**)
git -C "$REPO1" checkout -q -b feat/issue-1
mkdir -p "$REPO1/src"
printf 'export const ok = 1;\n' >"$REPO1/src/index.ts"
git -C "$REPO1" add src/index.ts
git -C "$REPO1" commit -q -m "add src/index.ts"
FEAT_HEAD="$(git -C "$REPO1" rev-parse HEAD)"

# HEAD mismatch -> exit 5
rc=0
out="$("$GATE" pre-council --repo-dir "$REPO1" --head "$MAIN_HEAD")" || rc=$?
[ "$rc" -eq 5 ] || fail "6b: pre-council HEAD mismatch exits 5 (got $rc)"

# Standalone pass (no --epic -> owned_paths skip, emits nothing)
ev_before="$(wc -l <"$EPIC_DIR/events.jsonl")"
out="$("$GATE" pre-council --repo-dir "$REPO1" --head "$FEAT_HEAD")"
assert_json_ok "$out" "6c: standalone pre-council passes"
python3 -c '
import json, sys
obj = json.loads(sys.argv[1])
by_name = {c["name"]: c["status"] for c in obj["checks"]}
assert by_name["owned_paths"] == "skip", by_name
' "$out" || fail "6c: standalone marks owned_paths skip"
[ "$(wc -l <"$EPIC_DIR/events.jsonl")" -eq "$ev_before" ] || fail "6c: standalone emits nothing"

# With --epic and --issue -> owned_paths passes and emits gate.passed
out="$("$GATE" pre-council --repo-dir "$REPO1" --head "$FEAT_HEAD" --epic example-app-99 --issue 1)"
assert_json_ok "$out" "6d: epic pre-council passes"
python3 -c '
import json, sys
obj = json.loads(sys.argv[1])
by_name = {c["name"]: c["status"] for c in obj["checks"]}
assert by_name["owned_paths"] == "pass", by_name
' "$out" || fail "6d: epic pre-council checks owned_paths"

# Dirty tree -> fails exit 1
printf 'dirty\n' >"$REPO1/src/dirty.ts"
rc=0
out="$("$GATE" pre-council --repo-dir "$REPO1" --head "$FEAT_HEAD")" || rc=$?
[ "$rc" -eq 1 ] || fail "6e: dirty tree exits 1 (got $rc)"
rm "$REPO1/src/dirty.ts"

# File with U+2014 (constructed at runtime via octal escape so this script has zero U+2014)
EM="$(printf '\342\200\224')"
printf 'bad %s dash\n' "$EM" >"$REPO1/src/dash.ts"
git -C "$REPO1" add src/dash.ts
git -C "$REPO1" commit -q -m "add emdash"
DASH_HEAD="$(git -C "$REPO1" rev-parse HEAD)"
rc=0
out="$("$GATE" pre-council --repo-dir "$REPO1" --head "$DASH_HEAD")" || rc=$?
[ "$rc" -eq 1 ] || fail "6f: U+2014 in added line exits 1 (got $rc)"
python3 -c '
import json, sys
obj = json.loads(sys.argv[1])
by_name = {c["name"]: c["status"] for c in obj["checks"]}
assert by_name["no_emdash"] == "fail", by_name
' "$out" || fail "6f: no_emdash check fails"

# Out-of-scope file outside owned_paths
git -C "$REPO1" reset -q --hard "$FEAT_HEAD"
printf 'outside\n' >"$REPO1/outside.txt"
git -C "$REPO1" add outside.txt
git -C "$REPO1" commit -q -m "outside owned paths"
OUT_HEAD="$(git -C "$REPO1" rev-parse HEAD)"
rc=0
out="$("$GATE" pre-council --repo-dir "$REPO1" --head "$OUT_HEAD" --epic example-app-99 --issue 1)" || rc=$?
[ "$rc" -eq 1 ] || fail "6g: out-of-scope file exits 1 (got $rc)"
python3 -c '
import json, sys
obj = json.loads(sys.argv[1])
by_name = {c["name"]: c["status"] for c in obj["checks"]}
assert by_name["owned_paths"] == "fail", by_name
' "$out" || fail "6g: owned_paths fails on out-of-scope edit"
pass "6: pre-council checks HEAD, clean tree, branch, U+2014, owned_paths, and standalone mode"

# ---------------------------------------------------------------------------
# 7. lease acquire/release/list/reap, 20 parallel acquires, emu-pool projection, unregistered release
# ---------------------------------------------------------------------------
# 20 parallel lease acquire on capacity-1 class -> exactly 1 winner, 19 exit 3
LPAR="$TMPROOT/par-leases"
mkdir -p "$LPAR"
pids=()
for i in $(seq 1 20); do
  (
    rc_i=0
    "$GATE" lease acquire gpu-lmstudio --owner "worker-$i" >"$LPAR/$i.out" 2>"$LPAR/$i.err" || rc_i=$?
    printf '%d\n' "$rc_i" >"$LPAR/$i.rc"
  ) &
  pids+=("$!")
done
for p in "${pids[@]}"; do
  wait "$p"
done

python3 - "$LPAR" <<'PY' || fail "7a: 20 parallel lease acquire -> single winner"
import json, os, sys
lpar = sys.argv[1]
winners = []
busy = 0
for i in range(1, 21):
    rc = int(open(os.path.join(lpar, f"{i}.rc")).read().strip())
    obj = json.loads(open(os.path.join(lpar, f"{i}.out")).read())
    if rc == 0:
        assert obj["ok"] is True and obj["data"]["renewed"] is False
        winners.append((i, obj["data"]["lease"]["owner"]))
    elif rc == 3:
        assert obj["ok"] is False
        busy += 1
    else:
        raise AssertionError(f"unexpected rc={rc} for worker-{i}: {obj}")
assert len(winners) == 1, f"expected 1 winner, got {winners}"
assert busy == 19, f"expected 19 busy, got {busy}"
PY
WINNER="$(python3 -c '
import json, os, sys
for i in range(1, 21):
    if open(os.path.join(sys.argv[1], f"{i}.rc")).read().strip() == "0":
        print(json.loads(open(os.path.join(sys.argv[1], f"{i}.out")).read())["data"]["lease"]["owner"])
' "$LPAR")"

# Same holder re-acquiring renews
out="$("$GATE" lease acquire gpu-lmstudio --owner "$WINNER")"
assert_json_ok "$out" "7b: same holder renews lease"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["renewed"] is True' "$out" || fail "7b: renewed=true"

# Release by wrong holder fails exit 1
rc=0
"$GATE" lease release gpu-lmstudio --owner "wrong-owner" >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "7c: release by wrong holder exits 1 (got $rc)"

# Release by winner succeeds
out="$("$GATE" lease release gpu-lmstudio --owner "$WINNER")"
assert_json_ok "$out" "7d: release by winner succeeds"

# Composite holder (owner, epic_id) + unregistered-epic lease release (S1 Handoff Note 1)
out="$("$GATE" lease acquire repo-release --scope Example/App --owner coordinator --epic example-app-99)"
assert_json_ok "$out" "7e: acquire scoped repo-release lease"
# Different epic with same owner cannot release it
rc=0
"$GATE" lease release repo-release --scope example/app --owner coordinator --epic other-epic-1 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "7e: different epic_id cannot release composite lease"

# Temporarily move registry entry away so epic is unregistered, then release MUST succeed!
REG_FILE="$XDG_STATE_HOME/agent-world/registry/example-app-99.json"
mv "$REG_FILE" "$TMPROOT/reg-backup.json"
out="$("$GATE" lease release repo-release --scope example/app --owner coordinator --epic example-app-99)"
assert_json_ok "$out" "7f: lease release succeeds even when epic is unregistered"
mv "$TMPROOT/reg-backup.json" "$REG_FILE"

# Stale lease reaping (dry-run + real reap + acquire auto-reap)
out="$("$GATE" lease acquire gpu-lmstudio --owner stale-holder --epic example-app-99)"
assert_json_ok "$out" "7g: acquire lease to expire"
# Force expires_at into the past
python3 - "$XDG_STATE_HOME/agent-world/leases/gpu-lmstudio__0.lock/lease.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d["expires_at"] = "2020-01-01T00:00:00.000Z"
json.dump(d, open(p, "w"))
PY
# Dry run keeps it
out="$("$GATE" lease reap --dry-run)"
assert_json_ok "$out" "7g: lease reap --dry-run"
python3 -c 'import json,sys; assert len(json.loads(sys.argv[1])["data"]["reaped"]) == 1' "$out" || fail "7g: dry-run reports 1"
[ -d "$XDG_STATE_HOME/agent-world/leases/gpu-lmstudio__0.lock" ] || fail "7g: dry-run keeps lease dir"

# Acquiring gpu-lmstudio auto-reaps stale lease and succeeds
out="$("$GATE" lease acquire gpu-lmstudio --owner fresh-holder)"
assert_json_ok "$out" "7h: lease acquire auto-reaps stale lease"
"$GATE" lease release gpu-lmstudio --owner fresh-holder >/dev/null

# emu-pool read-only projection + capacity accounting
EMU_COPY="$TMPROOT/emu-pool"
cp -R "$FIXTURES/emu-pool" "$EMU_COPY"
# Set fixture emu-pool lease to future expiry so it is live
python3 - "$EMU_COPY/leases/slot-1.lock/lease.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d["lastHeartbeatAt"] = "2099-01-01T00:00:00.000Z"
json.dump(d, open(p, "w"))
PY
EMU_BEFORE="$(find "$EMU_COPY" -type f -exec cksum {} + | sort)"
out="$(AGENT_WORLD_EMU_POOL_DIR="$EMU_COPY" "$GATE" lease list)"
assert_json_ok "$out" "7i: lease list with emu-pool"
python3 -c '
import json, sys
leases = json.loads(sys.argv[1])["data"]["leases"]
emu = [l for l in leases if l["source"] == "emu-pool"]
assert len(emu) == 1 and emu[0]["owner"] == "example-mobile" and emu[0]["stale"] is False, emu
' "$out" || fail "7i: emu-pool lease projected accurately"

# Capacity for emulators is 3; with 1 live emu-pool lease, 2 agent-world acquires succeed!
out="$(AGENT_WORLD_EMU_POOL_DIR="$EMU_COPY" "$GATE" lease acquire emulators --owner emu-a)"
assert_json_ok "$out" "7j: first emulators acquire succeeds (1+1 <= 3)"
out="$(AGENT_WORLD_EMU_POOL_DIR="$EMU_COPY" "$GATE" lease acquire emulators --owner emu-b)"
assert_json_ok "$out" "7j: second emulators acquire succeeds (1+2 <= 3)"
rc=0
AGENT_WORLD_EMU_POOL_DIR="$EMU_COPY" "$GATE" lease acquire emulators --owner emu-c >/dev/null || rc=$?
[ "$rc" -eq 3 ] || fail "7j: third emulators acquire hits capacity 3 with live emu-pool lease (got $rc)"
AGENT_WORLD_EMU_POOL_DIR="$EMU_COPY" "$GATE" lease release emulators --owner emu-a >/dev/null
AGENT_WORLD_EMU_POOL_DIR="$EMU_COPY" "$GATE" lease release emulators --owner emu-b >/dev/null
EMU_AFTER="$(find "$EMU_COPY" -type f -exec cksum {} + | sort)"
[ "$EMU_BEFORE" = "$EMU_AFTER" ] || fail "7j: emu-pool directory was never modified"

# 7k: gpu-nvidia unscoped acquire/release, default capacity 1, AGENT_WORLD_CAP_GPU_NVIDIA override
out="$("$GATE" lease acquire gpu-nvidia --owner nv-a)"
assert_json_ok "$out" "7k: acquire gpu-nvidia succeeds"
rc=0
"$GATE" lease acquire gpu-nvidia --owner nv-b >/dev/null || rc=$?
[ "$rc" -eq 3 ] || fail "7k: second gpu-nvidia acquire hits default capacity 1 (got $rc)"
rc=0
"$GATE" lease acquire gpu-nvidia --scope example/app --owner nv-scoped >/dev/null || rc=$?
[ "$rc" -ne 0 ] || fail "7k: gpu-nvidia rejects --scope"
out="$(AGENT_WORLD_CAP_GPU_NVIDIA=2 "$GATE" lease acquire gpu-nvidia --owner nv-b)"
assert_json_ok "$out" "7k: AGENT_WORLD_CAP_GPU_NVIDIA=2 allows second acquire"
rc=0
AGENT_WORLD_CAP_GPU_NVIDIA=2 "$GATE" lease acquire gpu-nvidia --owner nv-c >/dev/null || rc=$?
[ "$rc" -eq 3 ] || fail "7k: third gpu-nvidia acquire hits overridden capacity 2 (got $rc)"
out="$("$GATE" lease release gpu-nvidia --owner nv-a)"
assert_json_ok "$out" "7k: release gpu-nvidia nv-a succeeds"
out="$("$GATE" lease release gpu-nvidia --owner nv-b)"
assert_json_ok "$out" "7k: release gpu-nvidia nv-b succeeds"

pass "7: 20-way parallel lease acquire, renewal, stale reap, unregistered release, read-only emu-pool, and gpu-nvidia"

# ---------------------------------------------------------------------------
# 8. pre-merge (paginated CI, --allow-zero-ci, evidence, lease, council, standalone)
# ---------------------------------------------------------------------------
FAKE_BIN="$TMPROOT/fake-bin"
mkdir -p "$FAKE_BIN"
GH_MODE_FILE="$TMPROOT/gh-mode"
cat >"$FAKE_BIN/gh" <<'SH'
#!/usr/bin/env python3
import json, os, sys

mode = open(os.environ["GH_MODE_FILE"]).read().strip()
args = sys.argv[1:]
endpoint = args[-1]
sha_ok = "1111111111111111111111111111111111111111"

if endpoint.endswith("/pulls/51"):
    head_sha = "9999999999999999999999999999999999999999" if mode == "bad-head" else sha_ok
    body = "No evidence here" if mode == "no-evidence" else "## Summary\nDone.\n\n## Verification Evidence\n- `bash test/epic-gate.sh`: pass\n"
    print(json.dumps({
        "number": 51,
        "state": "open",
        "draft": False,
        "mergeable": True,
        "mergeable_state": "clean",
        "body": body,
        "head": {"sha": head_sha},
    }))
elif endpoint.endswith("/check-runs"):
    if sha_ok not in endpoint:
        sys.stderr.write("gh: No commit found for SHA (HTTP 422)\n")
        sys.exit(1)
    if mode in ("zero-ci-ok", "zero-ci-active-wf", "zero-ci-no-flag"):
        print(json.dumps([{"total_count": 0, "check_runs": []}]))
    elif mode == "page2-fail":
        print(json.dumps([
            {"total_count": 2, "check_runs": [{"name": "build", "status": "completed", "conclusion": "success"}]},
            {"total_count": 2, "check_runs": [{"name": "lint", "status": "completed", "conclusion": "failure"}]},
        ]))
    else:
        print(json.dumps([
            {"total_count": 2, "check_runs": [{"name": "build", "status": "completed", "conclusion": "success"}]},
            {"total_count": 2, "check_runs": [{"name": "test", "status": "completed", "conclusion": "success"}]},
        ]))
elif endpoint.endswith("/status"):
    if sha_ok not in endpoint:
        sys.stderr.write("gh: No commit found for SHA (HTTP 422)\n")
        sys.exit(1)
    if mode == "status-page2-fail":
        print(json.dumps([
            {"state": "failure", "statuses": [{"context": "ci/p1", "state": "success"}]},
            {"state": "failure", "statuses": [{"context": "ci/p2", "state": "failure"}]},
        ]))
    else:
        print(json.dumps([{"state": "success", "statuses": []}]))
elif endpoint.endswith("/actions/workflows"):
    if mode == "zero-ci-active-wf":
        print(json.dumps([{"total_count": 1, "workflows": [{"id": 1, "name": "CI", "state": "active"}]}]))
    else:
        print(json.dumps([{"total_count": 0, "workflows": []}]))
else:
    sys.stderr.write(f"HTTP 404 Not Found: {endpoint}\n")
    sys.exit(1)
SH
chmod +x "$FAKE_BIN/gh"

# Record PR + council PASS on issue:1 in example-app-99
"$GATE" event emit --epic example-app-99 --kind council.finished --actor council --node issue:1 --summary "Round 1 PASS" \
  --patch "{\"nodes\":{\"issue:1\":{\"pr\":{\"number\":51,\"url\":\"https://github.com/example/app/pull/51\",\"head_sha\":\"$SHA1\",\"state\":\"open\"},\"council\":{\"round\":1,\"verdict\":\"PASS\",\"head_sha\":\"$SHA1\"}}}}" >/dev/null

# Acquire repo-release lease for (coordinator, example-app-99)
"$GATE" lease acquire repo-release --scope example/app --owner coordinator --epic example-app-99 >/dev/null

printf 'ok\n' >"$GH_MODE_FILE"
out="$(PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo Example/App --pr 51 --head "$SHA1" --owner coordinator --epic example-app-99 --issue 1)"
assert_json_ok "$out" "8a: pre-merge passes with paginated CI, lease, evidence, council"

# Page 2 CI check-runs failure -> exit 1
printf 'page2-fail\n' >"$GH_MODE_FILE"
rc=0
PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner coordinator --epic example-app-99 --issue 1 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "8b: paginated page 2 CI failure exits 1 (got $rc)"

# Page 2 commit status failure -> exit 1
printf 'status-page2-fail\n' >"$GH_MODE_FILE"
rc=0
PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner coordinator --epic example-app-99 --issue 1 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "8b2: paginated page 2 commit status failure exits 1 (got $rc)"

# Remote HEAD mismatch with unpushed SHA (would 422 if CI queried) -> exit 5 + gate.failed
printf 'bad-head\n' >"$GH_MODE_FILE"
ev_before_hm="$(wc -l <"$EPIC_DIR/events.jsonl")"
rc=0
PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA2" --owner coordinator --epic example-app-99 --issue 1 >/dev/null || rc=$?
[ "$rc" -eq 5 ] || fail "8c: remote HEAD mismatch with unpushed SHA exits 5 (got $rc)"
[ "$(wc -l <"$EPIC_DIR/events.jsonl")" -eq $((ev_before_hm + 1)) ] || fail "8c: remote HEAD mismatch emits gate.failed"

# Missing evidence -> exit 1
printf 'no-evidence\n' >"$GH_MODE_FILE"
rc=0
PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner coordinator --epic example-app-99 --issue 1 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "8d: missing evidence exits 1 (got $rc)"

# Zero CI without flag -> exit 1; with flag + active workflow -> exit 1; with flag + 0 workflows -> exit 0
printf 'zero-ci-no-flag\n' >"$GH_MODE_FILE"
rc=0
PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner coordinator --epic example-app-99 --issue 1 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "8e: zero CI without --allow-zero-ci exits 1 (got $rc)"

printf 'zero-ci-active-wf\n' >"$GH_MODE_FILE"
rc=0
PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner coordinator --epic example-app-99 --issue 1 --allow-zero-ci >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "8f: --allow-zero-ci rejected when active workflows exist (got $rc)"

printf 'zero-ci-ok\n' >"$GH_MODE_FILE"
out="$(PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner coordinator --epic example-app-99 --issue 1 --allow-zero-ci)"
assert_json_ok "$out" "8g: --allow-zero-ci passes when API confirms zero active workflows"

# Standalone pre-merge: lease held by (coordinator, example-app-99) does NOT satisfy standalone (coordinator, null)!
printf 'ok\n' >"$GH_MODE_FILE"
rc=0
PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner coordinator >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "8h: epic lease must not satisfy standalone pre-merge (got $rc)"

# Release epic lease, acquire standalone lease, standalone pre-merge passes with council_pass=skip
"$GATE" lease release repo-release --scope example/app --owner coordinator --epic example-app-99 >/dev/null
"$GATE" lease acquire repo-release --scope example/app --owner thread-standalone-1 >/dev/null
ev_before="$(wc -l <"$EPIC_DIR/events.jsonl")"
out="$(PATH="$FAKE_BIN:$PATH" GH_MODE_FILE="$GH_MODE_FILE" "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner thread-standalone-1)"
assert_json_ok "$out" "8i: standalone pre-merge passes"
python3 -c '
import json, sys
by = {c["name"]: c["status"] for c in json.loads(sys.argv[1])["checks"]}
assert by["council_pass"] == "skip", by
' "$out" || fail "8i: standalone marks council_pass skip"
[ "$(wc -l <"$EPIC_DIR/events.jsonl")" -eq "$ev_before" ] || fail "8i: standalone emits nothing"
"$GATE" lease release repo-release --scope example/app --owner thread-standalone-1 >/dev/null
pass "8: pre-merge checks paginated CI, --allow-zero-ci, HEAD, evidence, composite lease, council, standalone"

# ---------------------------------------------------------------------------
# 9. summary publish (asset hashing, copying, path traversal rejection) + closeout
# ---------------------------------------------------------------------------
ASSETS_SRC="$TMPROOT/assets-src"
mkdir -p "$ASSETS_SRC"
cp "$FIXTURES/example-app-42/summary/assets/dashboard-light.svg" "$ASSETS_SRC/dashboard-light.svg"

# Path traversal asset name rejected
cat >"$TMPROOT/summary-evil.json" <<'EOF'
{"v":1,"epic_id":"example-app-99","title":"Test Epic","status":"shipped","provenance":"live","pitch":"Done.",
 "repos":["example/app"],"safety_tag":null,"final_sha":null,"closed_at":null,
 "kpis":[],"deltas":[],"merged_prs":[],"breakthroughs":[],"health":[],
 "showcase":[],"assets":[{"name":"../escape.svg","sha256":null,"mime":null,"bytes":null,"width":null,"height":null}],
 "owner_notes":[]}
EOF
rc=0
"$GATE" summary publish --epic example-app-99 --input "$TMPROOT/summary-evil.json" --assets-dir "$ASSETS_SRC" >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "9a: path traversal in asset name exits 2 (got $rc)"

# Valid summary with auto-computed sha256/bytes/mime
cat >"$TMPROOT/summary-ok.json" <<'EOF'
{"v":1,"epic_id":"example-app-99","title":"Test Epic","status":"shipped","provenance":"live","pitch":"Done.",
 "repos":["example/app"],"safety_tag":null,"final_sha":null,"closed_at":null,
 "kpis":[{"label":"Issues","value":1,"unit":null,"tone":"good"}],
 "deltas":[],"merged_prs":[],"breakthroughs":[],"health":[],
 "showcase":[{"asset":"dashboard-light.svg","caption":"Dash","alt":"Dash","theme":"light"}],
 "assets":[{"name":"dashboard-light.svg","sha256":null,"mime":null,"bytes":null,"width":640,"height":360}],
 "owner_notes":[]}
EOF
out="$("$GATE" summary publish --epic example-app-99 --input "$TMPROOT/summary-ok.json" --assets-dir "$ASSETS_SRC")"
assert_json_ok "$out" "9b: summary publish computes hash and copies asset"
[ -f "$EPIC_DIR/summary/assets/dashboard-light.svg" ] || fail "9b: asset copied"
python3 - "$EPIC_DIR/summary/executive-summary.json" "$ASSETS_SRC/dashboard-light.svg" <<'PY' || fail "9b: sha256 & bytes match"
import hashlib, json, sys
sm = json.load(open(sys.argv[1]))
raw = open(sys.argv[2], "rb").read()
a = sm["assets"][0]
assert a["sha256"] == hashlib.sha256(raw).hexdigest()
assert a["bytes"] == len(raw)
assert a["mime"] == "image/svg+xml"
PY

# Closeout fails while issue:1 is still running and PR #51 is open
rc=0
"$GATE" closeout --epic example-app-99 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "9c: closeout fails with non-terminal node / open PR (got $rc)"

# Mark issue:1 merged & PR merged, add a skipped issue:2 (no handoff required)
"$GATE" event emit --epic example-app-99 --kind pr.merged --actor github --node issue:1 --summary "PR #51 merged" \
  --patch "{\"nodes\":{\"issue:1\":{\"status\":\"merged\",\"pr\":{\"state\":\"merged\",\"merge_sha\":\"$SHA2\"}},\"issue:2\":{\"type\":\"issue\",\"label\":\"Skipped task\",\"status\":\"skipped\"}}}" >/dev/null

# Closeout fails if a lease for this epic is still held (even stale)
"$GATE" lease acquire heavy-tmp-db --owner child:1 --epic example-app-99 >/dev/null
rc=0
"$GATE" closeout --epic example-app-99 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "9d: closeout fails while epic holds a lease (got $rc)"
"$GATE" lease release heavy-tmp-db --owner child:1 --epic example-app-99 >/dev/null

# Closeout passes now and emits epic.closed
out="$("$GATE" closeout --epic example-app-99)"
assert_json_ok "$out" "9e: closeout succeeds and emits epic.closed"
python3 - "$EPIC_DIR/state.json" "$EPIC_DIR/events.jsonl" <<'PY' || fail "9e: state is closed"
import json, sys
st = json.load(open(sys.argv[1]))
evs = [json.loads(l) for l in open(sys.argv[2]) if l.strip()]
assert st["epic"]["status"] == "closed" and "closed_at" in st["epic"]
assert evs[-1]["kind"] == "epic.closed"
PY
pass "9: summary publish (hashing, asset copy, traversal block) and closeout gate"

# ---------------------------------------------------------------------------
# 10. tmp init & cleanup (<=80 char limit, symlink/.. /foreign-owner/busy-dir rejections)
# ---------------------------------------------------------------------------
out="$("$GATE" tmp init --epic e1 --issue 1)"
assert_json_ok "$out" "10a: tmp init short path"
TMP_PATH="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["data"]["path"])' "$out")"
[ -d "$TMP_PATH" ] && [ -f "$TMP_PATH/.owner.json" ] || fail "10a: tmp dir and .owner.json created"

# Path > 80 chars refused
rc=0
XDG_STATE_HOME="$TMPROOT/very-long-xdg-state-directory-name-to-exceed-eighty-characters-limit" \
  "$GATE" tmp init --epic some-long-epic-name-99 --issue 101 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "10b: tmp init refuses path > 80 chars (got $rc)"

# '..' in --issue rejected with exit 2
rc=0
"$GATE" tmp cleanup --epic e1 --issue "../escape" >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "10c: tmp cleanup rejects .. in --issue (got $rc)"

# Foreign .owner.json rejected
OUTSIDE_MARK="$TMPROOT/outside-marker.txt"
printf 'keep\n' >"$OUTSIDE_MARK"
out2="$("$GATE" tmp init --epic e1 --issue 2)"
TMP_PATH2="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["data"]["path"])' "$out2")"
printf '{"v":1,"epic_id":"other-epic","issue":"2"}\n' >"$TMP_PATH2/.owner.json"
rc=0
out="$("$GATE" tmp cleanup --epic e1 --issue 2)" || rc=$?
[ "$rc" -eq 1 ] || fail "10d: foreign .owner.json rejected (got $rc)"
[ -d "$TMP_PATH2" ] || fail "10d: foreign-owned dir left intact"
# Restore owner and remove cleanly
printf '{"v":1,"epic_id":"e1","issue":"2"}\n' >"$TMP_PATH2/.owner.json"
out="$("$GATE" tmp cleanup --epic e1 --issue 2)"
assert_json_ok "$out" "10d: restored owner dir cleaned"
[ ! -e "$TMP_PATH2" ] || fail "10d: restored owner dir removed"

# Symlinked target dir rejected and outside target untouched
OUTSIDE_DIR="$TMPROOT/outside-target"
mkdir -p "$OUTSIDE_DIR"
printf 'precious\n' >"$OUTSIDE_DIR/data.txt"
ln -s "$OUTSIDE_DIR" "$XDG_STATE_HOME/agent-world/tmp/e1/sym"
rc=0
out="$("$GATE" tmp cleanup --epic e1 --issue sym)" || rc=$?
[ "$rc" -eq 1 ] || fail "10e: symlinked target rejected (got $rc)"
[ -f "$OUTSIDE_DIR/data.txt" ] || fail "10e: symlink target untouched"
rm "$XDG_STATE_HOME/agent-world/tmp/e1/sym"

# Symlinked parent dir rejected
ln -s "$OUTSIDE_DIR" "$XDG_STATE_HOME/agent-world/tmp/ep-sym"
rc=0
out="$("$GATE" tmp cleanup --epic ep-sym --issue 1)" || rc=$?
[ "$rc" -eq 1 ] || fail "10f: symlinked parent rejected (got $rc)"
[ -f "$OUTSIDE_DIR/data.txt" ] || fail "10f: symlinked parent target untouched"
rm "$XDG_STATE_HOME/agent-world/tmp/ep-sym"

# Busy directory (live process with cwd inside) rejected
(cd "$TMP_PATH" && exec sleep 30) &
BUSY_PID="$!"
PIDS_TO_KILL+=("$BUSY_PID")
# Wait briefly so child chdirs into TMP_PATH
sleep 0.2
rc=0
out="$("$GATE" tmp cleanup --epic e1 --issue 1)" || rc=$?
[ "$rc" -eq 1 ] || fail "10g: busy dir with live process rejected (got $rc)"
[ -d "$TMP_PATH" ] || fail "10g: busy dir preserved"
kill "$BUSY_PID" 2>/dev/null || true
wait "$BUSY_PID" 2>/dev/null || true

# Now clean succeeds (first dry-run, then real)
out="$("$GATE" tmp cleanup --epic e1 --issue 1 --dry-run)"
assert_json_ok "$out" "10h: tmp cleanup --dry-run succeeds"
[ -d "$TMP_PATH" ] || fail "10h: dry-run preserves dir"
out="$("$GATE" tmp cleanup --epic e1 --issue 1)"
assert_json_ok "$out" "10i: tmp cleanup removes idle dir"
[ ! -e "$TMP_PATH" ] || fail "10i: idle dir removed"
pass "10: tmp init (<=80 limit) and tmp cleanup (symlink, .., foreign-owner, busy-dir rejections)"

# ---------------------------------------------------------------------------
# 11. import-github (both checklist styles, comments, timeline, idempotency, live-epic guard)
# ---------------------------------------------------------------------------
FAKE_GH_IMP="$TMPROOT/fake-gh-imp"
mkdir -p "$FAKE_GH_IMP"
cat >"$FAKE_GH_IMP/gh" <<'SH'
#!/usr/bin/env python3
import json, os, sys

style = os.environ["IMP_STYLE"]
endpoint = sys.argv[-1]
sha_a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
sha_b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

if endpoint == "repos/example/app/issues/77":
    if style == "short":
        body = (
            "Offline sync initiative.\n\n"
            "## Wave 1\n"
            "- [x] #78 Add transactional store\n"
            "## Wave 2\n"
            "- [ ] #79 Sync worker (depends on #78)\n"
            "- [x] example/docs#12 Document sync\n"
        )
    else:
        body = (
            "Offline sync initiative.\n\n"
            "## Wave 1\n"
            "- [x] https://github.com/example/app/issues/78\n"
            "## Wave 2\n"
            "- [ ] [Sync worker](https://github.com/example/app/issues/79) (depends on https://github.com/example/app/issues/78)\n"
            "- [x] [Document sync](https://github.com/example/docs/issues/12)\n"
        )
    print(json.dumps({
        "number": 77,
        "title": "Offline sync epic",
        "body": body,
        "html_url": "https://github.com/example/app/issues/77",
        "state": "closed",
        "created_at": "2026-01-05T09:00:00Z",
        "updated_at": "2026-01-05T12:00:00Z",
        "closed_at": "2026-01-05T12:00:00Z",
    }))
elif endpoint == "repos/example/app/issues/77/comments":
    print(json.dumps([[
        {"id": 1001, "body": "Wave 1 complete!", "created_at": "2026-01-05T10:30:00Z"}
    ]]))
elif endpoint == "repos/example/app/issues/77/timeline":
    print(json.dumps([[
        {
            "event": "cross-referenced",
            "created_at": "2026-01-05T10:00:00Z",
            "source": {
                "issue": {
                    "number": 90,
                    "title": "feat: add store",
                    "body": "Closes #78\nPart of #77",
                    "html_url": "https://github.com/example/app/pull/90",
                    "state": "closed",
                    "created_at": "2026-01-05T10:00:00Z",
                    "repository": {"full_name": "example/app"},
                    "pull_request": {"merged_at": "2026-01-05T10:20:00Z"},
                }
            },
        }
    ]]))
elif endpoint == "repos/example/app/issues/78":
    print(json.dumps({
        "number": 78, "title": "Add transactional store", "state": "closed",
        "html_url": "https://github.com/example/app/issues/78",
        "created_at": "2026-01-05T09:05:00Z", "closed_at": "2026-01-05T10:20:00Z"
    }))
elif endpoint == "repos/example/app/issues/79":
    print(json.dumps({
        "number": 79, "title": "Sync worker", "state": "open",
        "html_url": "https://github.com/example/app/issues/79",
        "created_at": "2026-01-05T09:06:00Z", "closed_at": None
    }))
elif endpoint == "repos/example/docs/issues/12":
    print(json.dumps({
        "number": 12, "title": "Document sync", "state": "closed",
        "html_url": "https://github.com/example/docs/issues/12",
        "created_at": "2026-01-05T09:07:00Z", "closed_at": "2026-01-05T11:00:00Z"
    }))
elif endpoint == "repos/example/app/pulls/90":
    print(json.dumps({
        "number": 90, "title": "feat: add store", "body": "Closes #78\nPart of #77",
        "html_url": "https://github.com/example/app/pull/90",
        "state": "closed", "merged": True, "merged_at": "2026-01-05T10:20:00Z",
        "head": {"sha": sha_a}, "merge_commit_sha": sha_b
    }))
else:
    sys.stderr.write(f"HTTP 404 Not Found: {endpoint}\n")
    sys.exit(1)
SH
chmod +x "$FAKE_GH_IMP/gh"

# Style 1 (short #N and cross-repo#N): run twice -> byte-identical & preserves registered_at
out1="$(PATH="$FAKE_GH_IMP:$PATH" IMP_STYLE=short "$GATE" import-github --repo Example/App --issue 77)"
assert_json_ok "$out1" "11a: import-github style 1 (first run)"
IMP_DIR="$XDG_STATE_HOME/agent-world/imported/example-app-77"
cp "$IMP_DIR/events.jsonl" "$TMPROOT/imp1-events.jsonl"
cp "$IMP_DIR/state.json" "$TMPROOT/imp1-state.json"
cp "$IMP_DIR/summary/executive-summary.json" "$TMPROOT/imp1-summary.json"
REG_AT_1="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["registered_at"])' "$XDG_STATE_HOME/agent-world/registry/example-app-77.json")"

sleep 0.05
out2="$(PATH="$FAKE_GH_IMP:$PATH" IMP_STYLE=short "$GATE" import-github --repo example/app --issue 77)"
assert_json_ok "$out2" "11b: import-github style 1 (idempotent second run)"
cmp -s "$TMPROOT/imp1-events.jsonl" "$IMP_DIR/events.jsonl" || fail "11b: events.jsonl byte-identical on re-import"
cmp -s "$TMPROOT/imp1-state.json" "$IMP_DIR/state.json" || fail "11b: state.json byte-identical on re-import"
cmp -s "$TMPROOT/imp1-summary.json" "$IMP_DIR/summary/executive-summary.json" || fail "11b: summary byte-identical on re-import"
REG_AT_2="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["registered_at"])' "$XDG_STATE_HOME/agent-world/registry/example-app-77.json")"
[ "$REG_AT_1" = "$REG_AT_2" ] || fail "11b: registered_at preserved across re-import"

# Style 2 (full GitHub URLs + markdown links): produces identical nodes, edges, PR, and provenance
out3="$(PATH="$FAKE_GH_IMP:$PATH" IMP_STYLE=url "$GATE" import-github --repo example/app --issue 77)"
assert_json_ok "$out3" "11c: import-github style 2 (URL checklist)"
python3 - "$IMP_DIR/state.json" "$IMP_DIR/summary/executive-summary.json" <<'PY' || fail "11c: style 2 parsed nodes/edges/PR"
import json, sys
st = json.load(open(sys.argv[1]))
sm = json.load(open(sys.argv[2]))
assert st["epic"]["provenance"] == "imported-github"
assert st["epic"]["status"] == "closed"
assert set(st["nodes"].keys()) == {"issue:78", "issue:79", "issue:example-docs-12"}, st["nodes"].keys()
assert st["nodes"]["issue:78"]["wave"] == 1 and st["nodes"]["issue:78"]["status"] == "merged"
assert st["nodes"]["issue:79"]["wave"] == 2
assert st["nodes"]["issue:example-docs-12"]["repo"] == "example/docs"
assert "issue:78->issue:79" in st["edges"], st["edges"]
assert sm["provenance"] == "imported-github" and len(sm["merged_prs"]) == 1
assert sm["kpis"] == [] and sm["deltas"] == []
PY

# Live-epic guard: example-app-99 is registered outside imported/ -> import-github MUST exit 2!
rc=0
PATH="$FAKE_GH_IMP:$PATH" IMP_STYLE=short "$GATE" import-github --repo example/app --issue 99 >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "11d: import-github refuses to overwrite live registered epic (got $rc)"
pass "11: import-github handles both checklist styles, idempotency, provenance, and live-epic protection"

# ---------------------------------------------------------------------------
# 12. Parity invariant: zero SQLite files created
# ---------------------------------------------------------------------------
if find "$XDG_STATE_HOME" "$REPO1" -name '*.sqlite*' | grep -q .; then
  fail "12: epic-gate must never create SQLite files"
fi
pass "12: zero SQLite files written"

# ---------------------------------------------------------------------------
# 13. Council R1 regression suite (regex \Z, lease schema/scope/stale-race,
#     cross-repo pre-council, checklist 'after' title, multi-PR import + CI)
# ---------------------------------------------------------------------------
# 13a. Trailing newline in SHA / asset name rejected with exit 2 (not KeyError or accepted)
rc=0
"$GATE" pre-council --repo-dir "$REPO1" --head "$(printf '%s\n' "$FEAT_HEAD")" >/dev/null || rc=$?
# Note: bash command substitution strips trailing newline; pass via python directly!
python3 - "$GATE" "$REPO1" "$FEAT_HEAD" "$TMPROOT" "$ASSETS_SRC" <<'PY' || fail "13a: trailing newline rejected with exit 2"
import json, os, subprocess, sys
gate, repo, sha, tmproot, assets_src = sys.argv[1:6]
res = subprocess.run([gate, "pre-council", "--repo-dir", repo, "--head", sha + "\n"], capture_output=True, text=True)
assert res.returncode == 2, (res.returncode, res.stdout)
sm_path = os.path.join(tmproot, "summary-nl.json")
sm = {
    "v": 1, "epic_id": "example-app-99", "title": "T", "status": "shipped", "provenance": "live",
    "pitch": "P", "repos": ["example/app"], "safety_tag": None, "final_sha": None, "closed_at": None,
    "kpis": [], "deltas": [], "merged_prs": [], "breakthroughs": [], "health": [],
    "showcase": [], "assets": [{"name": "dashboard-light.svg\n", "sha256": None, "mime": None, "bytes": None, "width": None, "height": None}],
    "owner_notes": [],
}
open(sm_path, "w").write(json.dumps(sm))
res2 = subprocess.run([gate, "summary", "publish", "--epic", "example-app-99", "--input", sm_path, "--assets-dir", assets_src], capture_output=True, text=True)
assert res2.returncode == 2, (res2.returncode, res2.stdout)
PY

# 13b. Lease file missing scope/epic_id is treated as incomplete (never KeyError), and scope with '__' is reaped
BAD_LEASE_DIR="$XDG_STATE_HOME/agent-world/leases/repo-release__example%2Fmy__app__0.lock"
mkdir -p "$BAD_LEASE_DIR"
printf '{"v":1,"class":"repo-release","slot":0,"owner":"x","acquired_at":"2020-01-01T00:00:00.000Z","renewed_at":"2020-01-01T00:00:00.000Z","expires_at":"2020-01-01T00:30:00.000Z"}\n' >"$BAD_LEASE_DIR/lease.json"
touch -d '2020-01-01 00:00:00 UTC' "$BAD_LEASE_DIR"
out="$("$GATE" lease list)"
assert_json_ok "$out" "13b: lease list ignores malformed lease.json without KeyError"
out="$("$GATE" lease reap)"
assert_json_ok "$out" "13b: lease reap parses and reaps scope containing '__'"
python3 -c '
import json, sys
reaped = json.loads(sys.argv[1])["data"]["reaped"]
assert len(reaped) == 1 and reaped[0]["scope"] == "example/my__app" and reaped[0]["owner"] is None, reaped
' "$out" || fail "13b: double-underscore scope reaped accurately"

# 13c. Concurrent stale-lease acquire race -> exactly 1 winner across 12 parallel workers
"$GATE" lease acquire repo-release --scope example/race --owner old-owner >/dev/null
python3 - "$XDG_STATE_HOME/agent-world/leases/repo-release__example%2Frace__0.lock/lease.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d["expires_at"] = "2020-01-01T00:00:00.000Z"
json.dump(d, open(p, "w"))
PY
RPAR="$TMPROOT/stale-race"
mkdir -p "$RPAR"
pids=()
for i in $(seq 1 12); do
  (
    rc_i=0
    "$GATE" lease acquire repo-release --scope example/race --owner "racer-$i" >"$RPAR/$i.out" 2>"$RPAR/$i.err" || rc_i=$?
    printf '%d\n' "$rc_i" >"$RPAR/$i.rc"
  ) &
  pids+=("$!")
done
for p in "${pids[@]}"; do wait "$p"; done
python3 - "$RPAR" <<'PY' || fail "13c: concurrent stale-lease acquire race has single winner"
import json, os, sys
rpar = sys.argv[1]
wins = [i for i in range(1, 13) if int(open(os.path.join(rpar, f"{i}.rc")).read().strip()) == 0]
busy = [i for i in range(1, 13) if int(open(os.path.join(rpar, f"{i}.rc")).read().strip()) == 3]
assert len(wins) == 1 and len(busy) == 11, (wins, busy)
PY
WINNER_R="$(python3 -c '
import json, os, sys
for i in range(1, 13):
    if open(os.path.join(sys.argv[1], f"{i}.rc")).read().strip() == "0":
        print(json.loads(open(os.path.join(sys.argv[1], f"{i}.out")).read())["data"]["lease"]["owner"])
' "$RPAR")"
"$GATE" lease release repo-release --scope example/race --owner "$WINNER_R" >/dev/null

# 13d. Cross-repo pre-council: parent epic default_branch=main, child repo uses master
CHILD_REPO="$TMPROOT/child-repo"
mkdir -p "$CHILD_REPO"
git -C "$CHILD_REPO" init -q -b master
git -C "$CHILD_REPO" config user.email "test@example.com"
git -C "$CHILD_REPO" config user.name "Test User"
printf 'existing %s dash on master\n' "$EM" >"$CHILD_REPO/old.md"
git -C "$CHILD_REPO" add old.md
git -C "$CHILD_REPO" commit -q -m "initial master"
CHILD_MASTER_HEAD="$(git -C "$CHILD_REPO" rev-parse HEAD)"
# Add cross-repo issue node to example-app-99 (which has default_branch=main)
"$GATE" event emit --epic example-app-99 --kind note --actor coordinator --summary "Add cross-repo issue" \
  --patch '{"nodes":{"issue:example-docs-5":{"type":"issue","label":"Docs","status":"running","repo":"example/docs","owned_paths":["docs/**"]}}}' >/dev/null
# Running on child's master branch MUST fail non_default_branch!
rc=0
"$GATE" pre-council --repo-dir "$CHILD_REPO" --head "$CHILD_MASTER_HEAD" --epic example-app-99 --issue example-docs-5 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "13d: cross-repo child on master fails non_default_branch (got $rc)"
# Feature branch from master touching docs/new.md MUST pass (ignoring pre-existing dash/files on master!)
git -C "$CHILD_REPO" checkout -q -b feat/docs-5
mkdir -p "$CHILD_REPO/docs"
printf 'clean docs\n' >"$CHILD_REPO/docs/new.md"
git -C "$CHILD_REPO" add docs/new.md
git -C "$CHILD_REPO" commit -q -m "add clean docs"
CHILD_FEAT_HEAD="$(git -C "$CHILD_REPO" rev-parse HEAD)"
out="$("$GATE" pre-council --repo-dir "$CHILD_REPO" --head "$CHILD_FEAT_HEAD" --epic example-app-99 --issue example-docs-5)"
assert_json_ok "$out" "13d: cross-repo feature branch passes pre-council"

# 13e. Closeout refuses already-closed epic
rc=0
"$GATE" closeout --epic example-app-99 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "13e: closeout refuses already-closed epic (got $rc)"

# 13f. import-github: 'after' in link title + multi-PR issue + derived CI state
FAKE_GH_R1="$TMPROOT/fake-gh-r1"
mkdir -p "$FAKE_GH_R1"
cat >"$FAKE_GH_R1/gh" <<'SH'
#!/usr/bin/env python3
import json, sys
ep = sys.argv[-1]
sha1 = "1111111111111111111111111111111111111111"
sha2 = "2222222222222222222222222222222222222222"
msha = "3333333333333333333333333333333333333333"
if ep == "repos/example/multi/issues/10":
    print(json.dumps({
        "number": 10, "title": "Multi PR Epic", "state": "closed",
        "body": "- [x] [Retry after timeout](https://github.com/example/multi/issues/11)\n",
        "html_url": "https://github.com/example/multi/issues/10",
        "created_at": "2026-01-05T09:00:00Z", "updated_at": "2026-01-05T12:00:00Z", "closed_at": "2026-01-05T12:00:00Z",
    }))
elif ep == "repos/example/multi/issues/10/comments":
    print("[]")
elif ep == "repos/example/multi/issues/10/timeline":
    print(json.dumps([[
        {"event": "cross-referenced", "created_at": "2026-01-05T10:00:00Z", "source": {"issue": {
            "number": 21, "title": "PR A", "body": "Closes #11", "html_url": "https://github.com/example/multi/pull/21",
            "state": "closed", "created_at": "2026-01-05T10:00:00Z", "repository": {"full_name": "example/multi"},
            "pull_request": {"merged_at": "2026-01-05T10:20:00Z"}}}},
        {"event": "cross-referenced", "created_at": "2026-01-05T10:05:00Z", "source": {"issue": {
            "number": 22, "title": "PR B", "body": "Closes #11", "html_url": "https://github.com/example/multi/pull/22",
            "state": "closed", "created_at": "2026-01-05T10:05:00Z", "repository": {"full_name": "example/multi"},
            "pull_request": {"merged_at": None}}}},
    ]]))
elif ep == "repos/example/multi/issues/11":
    print(json.dumps({"number": 11, "title": "Retry after timeout", "state": "closed", "html_url": "https://github.com/example/multi/issues/11", "created_at": "2026-01-05T09:05:00Z"}))
elif ep == "repos/example/multi/pulls/21":
    print(json.dumps({"number": 21, "title": "PR A", "body": "Closes #11", "html_url": "https://github.com/example/multi/pull/21", "state": "closed", "merged": True, "merged_at": "2026-01-05T10:20:00Z", "head": {"sha": sha1}, "merge_commit_sha": msha}))
elif ep == "repos/example/multi/pulls/22":
    print(json.dumps({"number": 22, "title": "PR B", "body": "Closes #11", "html_url": "https://github.com/example/multi/pull/22", "state": "closed", "merged": False, "merged_at": None, "head": {"sha": sha2}, "merge_commit_sha": None}))
elif ep.endswith("/check-runs"):
    print(json.dumps([{"total_count": 1, "check_runs": [{"name": "test", "status": "completed", "conclusion": "success"}]}]))
elif ep.endswith("/status"):
    print(json.dumps([{"state": "success", "statuses": []}]))
else:
    sys.stderr.write(f"HTTP 404 Not Found: {ep}\n")
    sys.exit(1)
SH
chmod +x "$FAKE_GH_R1/gh"
out="$(PATH="$FAKE_GH_R1:$PATH" "$GATE" import-github --repo example/multi --issue 10)"
assert_json_ok "$out" "13f: import-github multi-PR & 'after' title"
python3 - "$XDG_STATE_HOME/agent-world/imported/example-multi-10/state.json" "$XDG_STATE_HOME/agent-world/imported/example-multi-10/summary/executive-summary.json" <<'PY' || fail "13f: multi-PR attribution & CI state"
import json, sys
st = json.load(open(sys.argv[1]))
sm = json.load(open(sys.argv[2]))
assert "issue:11" in st["nodes"], st["nodes"]
nd = st["nodes"]["issue:11"]
assert nd["status"] == "merged" and nd["pr"]["number"] == 21 and nd["pr"]["head_sha"] == "1111111111111111111111111111111111111111" and nd["pr"]["merge_sha"] == "3333333333333333333333333333333333333333", nd
assert sm["merged_prs"][0]["ci"] == "passed", sm["merged_prs"]
PY
pass "13: Council R1 regression checks (regex \\Z, lease races/scopes, cross-repo pre-council, multi-PR import)"

# ---------------------------------------------------------------------------
# 14. Council R2 regression checks (mixed-style checklists, markdown dep links,
#     git mv owned_paths, ## Test plan, closing keywords, 1e999, mergeable, ++ line, binary NUL)
# ---------------------------------------------------------------------------
# 14a. Reject 1e999 float overflow (prevents writing Infinity into events.jsonl)
rc=0
"$GATE" event emit --epic example-app-99 --kind note --actor coordinator --summary "inf" --data '{"x":1e999}' >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "14a: 1e999 float overflow exits 2 (got $rc)"

# 14b. pre-council: git mv from unowned path to owned path MUST fail owned_paths (--no-renames)
git -C "$CHILD_REPO" checkout -q master
printf 'shared util\n' >"$CHILD_REPO/shared.txt"
git -C "$CHILD_REPO" add shared.txt
git -C "$CHILD_REPO" commit -q -m "add shared.txt on master"
git -C "$CHILD_REPO" checkout -q -b feat/rename-test
mkdir -p "$CHILD_REPO/docs"
git -C "$CHILD_REPO" mv shared.txt docs/shared.txt
git -C "$CHILD_REPO" commit -q -m "rename shared.txt into docs/"
RENAME_HEAD="$(git -C "$CHILD_REPO" rev-parse HEAD)"
rc=0
"$GATE" pre-council --repo-dir "$CHILD_REPO" --head "$RENAME_HEAD" --owned-paths "docs/**" >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "14b: git mv from unowned path to owned path exits 1 (got $rc)"

# 14c. pre-council: ++ added line with U+2014, bare CR before U+2014, and binary NUL file skipped
git -C "$CHILD_REPO" checkout -q master
git -C "$CHILD_REPO" checkout -q -b feat/emdash-edges
mkdir -p "$CHILD_REPO/docs"
printf '++ %s heading\n' "$EM" >"$CHILD_REPO/docs/plus.md"
git -C "$CHILD_REPO" add docs/plus.md
git -C "$CHILD_REPO" commit -q -m "plus plus emdash"
PLUS_HEAD="$(git -C "$CHILD_REPO" rev-parse HEAD)"
rc=0
"$GATE" pre-council --repo-dir "$CHILD_REPO" --head "$PLUS_HEAD" --owned-paths "docs/**" >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "14c: added line starting with '++ ' containing U+2014 exits 1 (got $rc)"

git -C "$CHILD_REPO" reset -q --hard master
mkdir -p "$CHILD_REPO/docs"
python3 -c 'open("'"$CHILD_REPO"'/docs/cr.md", "wb").write(b"a\rb\xe2\x80\x94c\n")'
git -C "$CHILD_REPO" add docs/cr.md
git -C "$CHILD_REPO" commit -q -m "cr emdash"
CR_HEAD="$(git -C "$CHILD_REPO" rev-parse HEAD)"
rc=0
"$GATE" pre-council --repo-dir "$CHILD_REPO" --head "$CR_HEAD" --owned-paths "docs/**" >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "14c: bare CR before U+2014 exits 1 (got $rc)"

git -C "$CHILD_REPO" reset -q --hard master
mkdir -p "$CHILD_REPO/docs"
python3 -c 'open("'"$CHILD_REPO"'/docs/blob.bin", "wb").write(b"\x00\x01\xe2\x80\x94\x02")'
git -C "$CHILD_REPO" add docs/blob.bin
git -C "$CHILD_REPO" commit -q -m "binary blob"
BIN_HEAD="$(git -C "$CHILD_REPO" rev-parse HEAD)"
out="$("$GATE" pre-council --repo-dir "$CHILD_REPO" --head "$BIN_HEAD" --owned-paths "docs/**")"
assert_json_ok "$out" "14c: binary blob with NUL byte skips U+2014 scan"

# 14d. pre-merge: ## Test plan heading passes, dynamic/ workflows ignored by --allow-zero-ci,
#      blocked/behind rejected, mergeable:null exits 6
FAKE_BIN_R2="$TMPROOT/fake-bin-r2"
mkdir -p "$FAKE_BIN_R2"
cat >"$FAKE_BIN_R2/gh" <<'SH'
#!/usr/bin/env python3
import json, os, sys
mode = os.environ["R2_MODE"]
ep = sys.argv[-1]
sha = "1111111111111111111111111111111111111111"
if ep.endswith("/pulls/51"):
    mergeable = None if mode == "mergeable-null" else True
    mstate = "blocked" if mode == "blocked" else ("behind" if mode == "behind" else "clean")
    print(json.dumps({
        "number": 51, "state": "open", "draft": False,
        "mergeable": mergeable, "mergeable_state": mstate,
        "body": "## Summary\nOk.\n\n## Test plan\n- `bash test/epic-gate.sh`: pass\n",
        "head": {"sha": sha},
    }))
elif ep.endswith("/check-runs"):
    if mode == "dynamic-wf":
        print(json.dumps([{"total_count": 0, "check_runs": []}]))
    else:
        print(json.dumps([{"total_count": 1, "check_runs": [{"name": "ci", "status": "completed", "conclusion": "success"}]}]))
elif ep.endswith("/status"):
    print(json.dumps([{"state": "success", "statuses": []}]))
elif ep.endswith("/actions/workflows"):
    print(json.dumps([{"total_count": 1, "workflows": [{"id": 1, "name": "Dependabot", "path": "dynamic/dependabot/dependabot-updates", "state": "active"}]}]))
else:
    sys.stderr.write(f"HTTP 404 Not Found: {ep}\n")
    sys.exit(1)
SH
chmod +x "$FAKE_BIN_R2/gh"
"$GATE" lease acquire repo-release --scope example/app --owner r2-owner >/dev/null

out="$(PATH="$FAKE_BIN_R2:$PATH" R2_MODE=test-plan "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner r2-owner)"
assert_json_ok "$out" "14d: ## Test plan heading satisfies evidence_section"

out="$(PATH="$FAKE_BIN_R2:$PATH" R2_MODE=dynamic-wf "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner r2-owner --allow-zero-ci)"
assert_json_ok "$out" "14d: dynamic/ workflow ignored by --allow-zero-ci"

rc=0
PATH="$FAKE_BIN_R2:$PATH" R2_MODE=blocked "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner r2-owner >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "14d: mergeable_state=blocked exits 1 (got $rc)"

rc=0
PATH="$FAKE_BIN_R2:$PATH" R2_MODE=behind "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner r2-owner >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "14d: mergeable_state=behind exits 1 (got $rc)"

rc=0
PATH="$FAKE_BIN_R2:$PATH" R2_MODE=mergeable-null "$GATE" pre-merge --repo example/app --pr 51 --head "$SHA1" --owner r2-owner >/dev/null || rc=$?
[ "$rc" -eq 6 ] || fail "14d: persistent mergeable=null exits 6 (got $rc)"
"$GATE" lease release repo-release --scope example/app --owner r2-owner >/dev/null

# 14e. Unicode superscript digit in stray .lock dir does not crash lease list; tmp init refuses unowned non-empty dir
SUP_DIR="$XDG_STATE_HOME/agent-world/leases/$(python3 -c 'print("gpu-lmstudio__\u00b2.lock")')"
mkdir -p "$SUP_DIR"
out="$("$GATE" lease list)"
assert_json_ok "$out" "14e: unicode superscript digit in .lock dir does not crash lease list"
rmdir "$SUP_DIR"

UNOWNED_TMP="$XDG_STATE_HOME/agent-world/tmp/e-unowned/1"
mkdir -p "$UNOWNED_TMP"
printf 'foreign\n' >"$UNOWNED_TMP/file.txt"
rc=0
"$GATE" tmp init --epic e-unowned --issue 1 >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "14e: tmp init refuses non-empty unowned dir (got $rc)"
rm -f "$UNOWNED_TMP/file.txt" && rmdir "$UNOWNED_TMP" && rmdir "$XDG_STATE_HOME/agent-world/tmp/e-unowned"

# 14f. import-github: mixed-style checklist, multi-link deps, wave reset, Fix/Closes URL, 410 child, corrupt registry guard
FAKE_GH_R2="$TMPROOT/fake-gh-r2"
mkdir -p "$FAKE_GH_R2"
cat >"$FAKE_GH_R2/gh" <<'SH'
#!/usr/bin/env python3
import json, sys
ep = sys.argv[-1]
sha1 = "1111111111111111111111111111111111111111"
sha2 = "2222222222222222222222222222222222222222"
msha = "3333333333333333333333333333333333333333"
if ep == "repos/example/mix/issues/5":
    body = (
        "## Wave 1\n"
        "- [x] #42 Core schema\n"
        "- [x] example/docs#7 Shared docs\n"
        "## Wave 2\n"
        "- [x] #43 Build API (depends on example/docs#7)\n"
        "- [ ] #44 UI layer (depends on [#42](https://github.com/example/mix/issues/42), [#43](https://github.com/example/mix/issues/43))\n"
        "## Follow-ups\n"
        "- [ ] #45 Later polish\n"
    )
    print(json.dumps({
        "number": 5, "title": "Mixed style epic", "state": "open", "body": body,
        "html_url": "https://github.com/example/mix/issues/5",
        "created_at": "2026-01-05T09:00:00Z", "updated_at": "2026-01-05T12:00:00Z", "closed_at": None,
    }))
elif ep == "repos/example/mix/issues/5/comments":
    print("[]")
elif ep == "repos/example/mix/issues/5/timeline":
    print(json.dumps([[
        {"event": "cross-referenced", "created_at": "2026-01-05T10:00:00Z", "source": {"issue": {
            "number": 80, "title": "Fix #42", "body": "Fix #42", "html_url": "https://github.com/example/mix/pull/80",
            "state": "closed", "created_at": "2026-01-05T10:00:00Z", "repository": {"full_name": "example/mix"},
            "pull_request": {"merged_at": "2026-01-05T10:20:00Z"}}}},
        {"event": "cross-referenced", "created_at": "2026-01-05T10:30:00Z", "source": {"issue": {
            "number": 81, "title": "API", "body": "Closes: https://github.com/example/mix/issues/43", "html_url": "https://github.com/example/mix/pull/81",
            "state": "closed", "created_at": "2026-01-05T10:30:00Z", "repository": {"full_name": "example/mix"},
            "pull_request": {"merged_at": "2026-01-05T10:40:00Z"}}}},
    ]]))
elif ep == "repos/example/mix/issues/45":
    sys.stderr.write("gh: This issue was deleted (HTTP 410)\n")
    sys.exit(1)
elif ep == "repos/example/mix/pulls/80":
    print(json.dumps({"number": 80, "title": "Fix #42", "body": "Fix #42", "html_url": "https://github.com/example/mix/pull/80", "state": "closed", "merged": True, "merged_at": "2026-01-05T10:20:00Z", "head": {"sha": sha1}, "merge_commit_sha": msha}))
elif ep == "repos/example/mix/pulls/81":
    print(json.dumps({"number": 81, "title": "API", "body": "Closes: https://github.com/example/mix/issues/43", "html_url": "https://github.com/example/mix/pull/81", "state": "closed", "merged": True, "merged_at": "2026-01-05T10:40:00Z", "head": {"sha": sha2}, "merge_commit_sha": msha}))
elif ep.endswith("/check-runs") and sha1 in ep:
    sys.stderr.write("gh: No commit found for SHA (HTTP 422)\n")
    sys.exit(1)
elif ep.endswith("/check-runs"):
    print(json.dumps([{"total_count": 1, "check_runs": [{"name": "test", "status": "completed", "conclusion": "success"}]}]))
elif ep.endswith("/status"):
    print(json.dumps([{"state": "success", "statuses": []}]))
else:
    sys.stderr.write(f"HTTP 404 Not Found: {ep}\n")
    sys.exit(1)
SH
chmod +x "$FAKE_GH_R2/gh"

out="$(PATH="$FAKE_GH_R2:$PATH" "$GATE" import-github --repo example/mix --issue 5)"
assert_json_ok "$out" "14f: mixed-style checklist + multi-link deps + Fix/URL + 410 + 422 fallback"
python3 - "$XDG_STATE_HOME/agent-world/imported/example-mix-5/state.json" "$XDG_STATE_HOME/agent-world/imported/example-mix-5/summary/executive-summary.json" <<'PY' || fail "14f: mixed-style nodes/edges/wave-reset/PRs"
import json, sys
st = json.load(open(sys.argv[1]))
sm = json.load(open(sys.argv[2]))
assert set(st["nodes"].keys()) == {"issue:42", "issue:43", "issue:44", "issue:45", "issue:example-docs-7"}, st["nodes"].keys()
assert st["nodes"]["issue:43"]["label"] == "Build API", st["nodes"]["issue:43"]
assert "wave" not in st["nodes"]["issue:45"], st["nodes"]["issue:45"]
assert "issue:example-docs-7->issue:43" in st["edges"], st["edges"]
assert "issue:42->issue:44" in st["edges"] and "issue:43->issue:44" in st["edges"], st["edges"]
assert st["nodes"]["issue:42"]["status"] == "merged" and st["nodes"]["issue:42"]["pr"]["number"] == 80
assert st["nodes"]["issue:43"]["status"] == "merged" and st["nodes"]["issue:43"]["pr"]["number"] == 81
by_pr = {p["number"]: p for p in sm["merged_prs"]}
assert by_pr[80]["issue"] == "42" and by_pr[80]["ci"] == "none", by_pr[80]
assert by_pr[81]["issue"] == "43" and by_pr[81]["ci"] == "passed", by_pr[81]
PY

# Corrupt registry file refuses import with exit 2
printf '{corrupt' >"$XDG_STATE_HOME/agent-world/registry/example-corrupt-1.json"
rc=0
PATH="$FAKE_GH_R2:$PATH" "$GATE" import-github --repo example/corrupt --issue 1 >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "14f: corrupt registry file refuses import with exit 2 (got $rc)"
rm -f "$XDG_STATE_HOME/agent-world/registry/example-corrupt-1.json"
pass "14: Council R2 regression checks (mixed checklists, --no-renames, Test plan, 1e999, mergeable, 410/422)"

# ---------------------------------------------------------------------------
# 15. Refactor council R1 regression checks (JSON boundary, pinned tmp root, Python 3.8 floor)
# ---------------------------------------------------------------------------
# 15a. A message that strict UTF-8 stdout cannot encode still yields exactly one JSON object
python3 - "$GATE" "$TMPROOT/r1-state" <<'PY' || fail "15a: unencodable error message keeps the JSON boundary"
import json, os, subprocess, sys
gate, state = sys.argv[1:3]
env = dict(os.environ, XDG_STATE_HOME=state, PYTHONIOENCODING="utf-8:strict")
problems = []
for argv in (
    [b"lease", b"release", b"gpu-lmstudio", b"--owner", b"\xff"],
    [b"pre-council", b"--repo-dir", b"\xff", b"--head", b"1" * 40],
):
    res = subprocess.run([os.fsencode(gate)] + argv, capture_output=True, env=env)
    label = argv[0].decode()
    try:
        obj = json.loads(res.stdout)
    except ValueError:
        problems.append(f"{label}: rc={res.returncode} stdout={res.stdout!r}")
        continue
    if res.returncode != 1 or obj["ok"] is not False or "codec can't encode" not in obj["errors"][0]:
        problems.append(f"{label}: rc={res.returncode} {obj}")
assert not problems, problems
PY

# 15b. tmp cleanup pins the real tmp root once: swapping the root mid-run must not redirect deletion
python3 - "$GATE" "$TMPROOT/r1-swap" <<'PY' || fail "15b: tmp cleanup compares every issue with the pinned tmp root"
import contextlib, importlib.machinery, importlib.util, io, json, os, sys
gate_path, base = sys.argv[1:3]
loader = importlib.machinery.SourceFileLoader("epic_gate", gate_path)
mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("epic_gate", loader))
loader.exec_module(mod)

os.environ["XDG_STATE_HOME"] = base
troot = os.path.join(base, "agent-world", "tmp")
lookalike = os.path.join(base, "lookalike")
for root in (troot, lookalike):
    for issue in ("1", "2"):
        issue_dir = os.path.join(root, "e1", issue)
        os.makedirs(issue_dir)
        with open(os.path.join(issue_dir, ".owner.json"), "w") as fh:
            json.dump({"v": 1, "epic_id": "e1", "issue": issue}, fh)
        with open(os.path.join(issue_dir, "data.txt"), "w") as fh:
            fh.write("precious\n")

remove_tree = mod.remove_tree_no_follow

def remove_then_swap(path):
    remove_tree(path)
    if not os.path.islink(troot):
        os.rename(troot, troot + ".moved")
        os.symlink(lookalike, troot)

mod.remove_tree_no_follow = remove_then_swap
out = io.StringIO()
code = None
try:
    with contextlib.redirect_stdout(out):
        mod.main(["tmp", "cleanup", "--epic", "e1"])
except SystemExit as exc:
    code = exc.code
data = json.loads(out.getvalue())["data"]
assert os.path.isfile(os.path.join(lookalike, "e1", "2", "data.txt")), ("look-alike deleted", data)
assert data["removed"] == [os.path.join(troot, "e1", "1")], data
assert [k["reason"] for k in data["kept"]] == ["realpath escapes tmp root"], data
assert code == 1, code
PY

# 15c. Python 3.8 floor: no runtime builtin generics (annotations are lazy) and no 3.9 str methods
python3 - "$GATE" <<'PY' || fail "15c: no Python 3.9+ runtime constructs"
import ast, sys
with open(sys.argv[1], encoding="utf-8") as fh:
    tree = ast.parse(fh.read(), feature_version=(3, 8))
lazy = set()
for node in ast.walk(tree):
    for field in ("annotation", "returns"):
        annotation = getattr(node, field, None)
        if annotation is not None:
            lazy.update(id(sub) for sub in ast.walk(annotation))
builtin_containers = {"tuple", "list", "dict", "set", "frozenset", "type"}
bad = []
for node in ast.walk(tree):
    if id(node) in lazy:
        continue
    if isinstance(node, ast.Subscript) and getattr(node.value, "id", None) in builtin_containers:
        bad.append((node.lineno, f"{node.value.id}[...]"))
    if isinstance(node, ast.Attribute) and node.attr in ("removeprefix", "removesuffix"):
        bad.append((node.lineno, node.attr))
assert not bad, bad
PY
pass "15: Refactor R1 regression checks (JSON boundary, pinned tmp root, Python 3.8 floor)"

printf 'all epic-gate tests passed (%d passed, 0 failed)\n' "$passed"
