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

# Isolate GPU host probes to the golden fixture so no test reads this machine.
export AGENT_WORLD_PROC_DIR="$FIXTURES/gpu-host/proc"
export AGENT_WORLD_DRM_DIR="$FIXTURES/gpu-host/drm"
export AGENT_WORLD_NVIDIA_SMI="$FIXTURES/gpu-host/nvidia-smi"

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

# --thread-url sets the thread of --node, and a launch without any thread URL only warns
emit1() { XDG_STATE_HOME="$TMPROOT/state-url" "$GATE" event emit --epic example-url-1 --repo-dir "$REPO1" --actor coordinator --summary "thread" "$@"; }
URL_DIR="$REPO1/.git/info/epics/example-url-1"
thread_of() { python3 -c 'import json, sys; print(json.dumps(json.load(open(sys.argv[1]))["nodes"]["issue:1"].get("thread"), sort_keys=True))' "$URL_DIR/state.json"; }
out="$(emit1 --kind epic.started --patch '{"epic":{"title":"T","repo":"example/app","issue":1,"url":"https://github.com/example/app/issues/1","status":"active","phase":"execution","provenance":"live"},"nodes":{"issue:1":{"type":"issue","label":"First task","status":"pending"}}}')"
assert_json_ok "$out" "2i: an epic for the thread URLs"
URL1="t3-thread://v2/example/1"
out="$(emit1 --kind child.launched --node issue:1 --thread-url "$URL1" 2>"$TMPROOT/warn")"
assert_json_ok "$out" "2i: --thread-url succeeds"
[ ! -s "$TMPROOT/warn" ] || fail "2i: no warning with --thread-url"
[ "$(thread_of)" = "{\"status\": \"launched\", \"url\": \"$URL1\"}" ] || fail "2i: thread is $(thread_of)"

out="$(emit1 --kind child.launched --node issue:1 --status running 2>"$TMPROOT/warn")"
assert_json_ok "$out" "2j: a launch without a thread URL passes"
grep -q -- "--thread-url" "$TMPROOT/warn" || fail "2j: it warns on stderr"

out="$(emit1 --kind child.launched --node issue:1 --patch '{"nodes":{"issue:1":{"thread":{"url":"https://example.com/t/2","status":"running"}}}}' 2>"$TMPROOT/warn")"
assert_json_ok "$out" "2k: a thread URL in the patch counts"
[ ! -s "$TMPROOT/warn" ] || fail "2k: no warning with a thread URL in the patch"
out="$(emit1 --kind note --node issue:1 --thread-url "$URL1" --patch '{"nodes":{"issue:1":{"thread":{"status":"completed"}}}}' 2>"$TMPROOT/warn")"
assert_json_ok "$out" "2k: the status of the patch stays"
[ "$(thread_of)" = "{\"status\": \"completed\", \"url\": \"$URL1\"}" ] || fail "2k: thread is $(thread_of)"
out="$(emit1 --kind note 2>"$TMPROOT/warn")"
[ ! -s "$TMPROOT/warn" ] || fail "2k: only a launch warns"

before_lines="$(wc -l <"$URL_DIR/events.jsonl")"
expect_2() {
  rc=0
  out="$("$@" 2>/dev/null)" || rc=$?
  [ "$rc" -eq 2 ] || fail "2l: ${*: -2} exits 2 (got $rc)"
}
expect_2 emit1 --kind child.launched --thread-url "$URL1"
expect_2 emit1 --kind note --node issue:1 --patch '{"nodes":{"issue:1":null}}' --thread-url "$URL1"
for bad in "" " " "thread-1" "javascript:alert(1)" "t3-thread://a b" $'t3-thread://a\nb'; do
  expect_2 emit1 --kind note --node issue:1 --thread-url "$bad"
done
[ "$(wc -l <"$URL_DIR/events.jsonl")" -eq "$before_lines" ] || fail "2l: a refused thread URL writes nothing"
pass "2: --thread-url links a node to its thread, and a launch without one warns"

# epic.orchestrator_url names the thread of the one coordinator, and a takeover overwrites it
orch_of() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["epic"].get("orchestrator_url"))' "$URL_DIR/state.json"; }
orch_patch() { python3 -c 'import json, sys; print(json.dumps({"epic": {"orchestrator_url": json.loads(sys.argv[1])}}))' "$1"; }
ORCH1="t3-thread://v2/0b8c5d53-f340/32cba0ff-4551"
ORCH2="t3-thread://v2/0b8c5d53-f340/mcp:launch:fb7f16%3A23"
[ "$(orch_of)" = "None" ] || fail "2m: an epic without an orchestrator is valid"
out="$(emit1 --kind note --patch "$(orch_patch "\"$ORCH1\"")")"
assert_json_ok "$out" "2m: a later event sets the orchestrator"
[ "$(orch_of)" = "$ORCH1" ] || fail "2m: orchestrator is $(orch_of)"
out="$(emit1 --kind note --patch "$(orch_patch "\"$ORCH2\"")")"
assert_json_ok "$out" "2m: a takeover sets the orchestrator"
[ "$(orch_of)" = "$ORCH2" ] || fail "2m: a takeover overwrites it, got $(orch_of)"

before_lines="$(wc -l <"$URL_DIR/events.jsonl")"
for bad in '""' '5' '{}' '"https://example.com/t/1"' '"32cba0ff-4551"' '"t3-thread://v2/env"' '"t3-thread://v2/env/"' \
  '"t3-thread://v2/env/a/b"' '"t3-thread://v2/env/a b"' '"t3-thread://v2/env/a\n"' '"t3-thread://v2/env/a?x=1"' \
  "\"[orchestrator: T]($ORCH1)\"" "\"$ORCH1)\""; do
  expect_2 emit1 --kind note --patch "$(orch_patch "$bad")"
  assert_json_fail "$out" "2n: $bad is refused"
  grep -qF "orchestrator_url" <<<"$out" || fail "2n: the error for $bad names the field"
done
[ "$(wc -l <"$URL_DIR/events.jsonl")" -eq "$before_lines" ] || fail "2n: a refused orchestrator writes nothing"
[ "$(orch_of)" = "$ORCH2" ] || fail "2n: a refused orchestrator changes nothing"
out="$(emit1 --kind note --patch "$(orch_patch null)")"
assert_json_ok "$out" "2o: null removes the orchestrator"
[ "$(orch_of)" = "None" ] || fail "2o: orchestrator is $(orch_of)"

emit2() { XDG_STATE_HOME="$TMPROOT/state-url" "$GATE" event emit --epic example-url-2 --repo-dir "$REPO1" --actor coordinator --summary "orchestrator" "$@"; }
start2() { emit2 --kind epic.started --patch '{"epic":{"title":"T","repo":"example/app","issue":2,"url":"https://github.com/example/app/issues/2","status":"active","phase":"charter","provenance":"live","orchestrator_url":"'"$1"'"}}'; }
expect_2 start2 "https://example.com/t/1"
[ ! -e "$REPO1/.git/info/epics/example-url-2" ] || fail "2p: a refused epic.started creates nothing"
out="$(start2 "$ORCH1")"
assert_json_ok "$out" "2p: epic.started sets the orchestrator"
URL_DIR="$REPO1/.git/info/epics/example-url-2"
[ "$(orch_of)" = "$ORCH1" ] || fail "2p: orchestrator is $(orch_of)"
pass "2: epic.orchestrator_url is a T3 thread link, and the last one counts"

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
# heavy-tmp-db reserves room on a real file system. Take the emptiest one, and sizes from its room, so
# that neither a full disk nor other programs that write during the test decide about it.
read -r AGENT_WORLD_TMP_PATH ROOM <<<"$(python3 - "$TMPROOT" /tmp /dev/shm <<'PY'
import os, sys
rooms = []
for path in filter(os.path.isdir, sys.argv[1:]):
    fs = os.statvfs(path)
    rooms.append((fs.f_frsize * (fs.f_blocks * 4 // 5 - (fs.f_blocks - fs.f_bfree)), path))
room, path = max(rooms)
print(path, room)
PY
)"
export AGENT_WORLD_TMP_PATH
[ "$ROOM" -ge $((4 << 30)) ] || fail "7: this test needs a file system with 4 GiB below 80% use (got $ROOM bytes)"
MOST=$((ROOM * 6 / 10)) # fits once, never twice

# 20 parallel lease acquire where only one fits -> exactly 1 winner, 19 exit 3
LPAR="$TMPROOT/par-leases"
mkdir -p "$LPAR"
pids=()
for i in $(seq 1 20); do
  (
    rc_i=0
    "$GATE" lease acquire heavy-tmp-db --need "$MOST" --owner "worker-$i" >"$LPAR/$i.out" 2>"$LPAR/$i.err" || rc_i=$?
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
out="$("$GATE" lease acquire heavy-tmp-db --need "$MOST" --owner "$WINNER")"
assert_json_ok "$out" "7b: same holder renews lease"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["renewed"] is True' "$out" || fail "7b: renewed=true"

# Release by wrong holder fails exit 1
rc=0
"$GATE" lease release heavy-tmp-db --owner "wrong-owner" >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "7c: release by wrong holder exits 1 (got $rc)"

# Release by winner succeeds
out="$("$GATE" lease release heavy-tmp-db --owner "$WINNER")"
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
out="$("$GATE" lease acquire heavy-tmp-db --need "$MOST" --owner stale-holder --epic example-app-99)"
assert_json_ok "$out" "7g: acquire lease to expire"
# Force expires_at into the past
python3 - "$XDG_STATE_HOME/agent-world/leases/heavy-tmp-db__0.lock/lease.json" <<'PY'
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
[ -d "$XDG_STATE_HOME/agent-world/leases/heavy-tmp-db__0.lock" ] || fail "7g: dry-run keeps lease dir"

# Acquiring heavy-tmp-db needs the room of the stale lease, so it reaps that and succeeds
out="$("$GATE" lease acquire heavy-tmp-db --need "$MOST" --owner fresh-holder)"
assert_json_ok "$out" "7h: lease acquire auto-reaps stale lease"
[ ! -e "$XDG_STATE_HOME/agent-world/leases/heavy-tmp-db__1.lock" ] || fail "7h: the stale lease made room"
"$GATE" lease release heavy-tmp-db --owner fresh-holder >/dev/null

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

pass "7: 20-way parallel lease acquire, renewal, stale reap, unregistered release, and read-only emu-pool"

# 7k. Device names, declared sizes and room, in one process with a file system of a known size
python3 - "$GATE" "$FIXTURES" "$TMPROOT/7k" <<'PY' || fail "7k: emulator devices and temp space reservations"
import contextlib, importlib.machinery, importlib.util, io, json, os, shutil, sys, time
from pathlib import Path
from types import SimpleNamespace

gate_path, fixtures, root = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
loader = importlib.machinery.SourceFileLoader("epic_gate", gate_path)
mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("epic_gate", loader))
loader.exec_module(mod)

GIB = 1024 ** 3
SOON, PAST = "2099-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z"
real_statvfs = os.statvfs
state = pool = None


def case(name):
    global state, pool
    state, pool = root / name / "state", root / name / "emu-pool"
    state.mkdir(parents=True)
    os.environ.update(XDG_STATE_HOME=str(state), AGENT_WORLD_EMU_POOL_DIR=str(pool),
                      AGENT_WORLD_TMP_PATH=str(root))
    disk(100, 0)


def disk(total, used):
    """A file system of so many GiB, with more reserved for root than bavail would show."""
    block, frag = 1 << 20, 4096
    sizes = SimpleNamespace(f_bsize=block, f_frsize=frag, f_blocks=int(total * GIB) // frag,
                            f_bfree=int((total - used) * GIB) // frag, f_bavail=0)
    os.statvfs = lambda path: sizes if str(path) == str(root) else real_statvfs(path)


def gate(*argv, code=0):
    """The data of a command, or its message when a refusal has no data."""
    out, got = io.StringIO(), None
    try:
        with contextlib.redirect_stdout(out):
            mod.main([str(a) for a in argv])
    except SystemExit as exc:
        got = exc.code
    doc = json.loads(out.getvalue())
    assert got == code, f"{argv}: exit {got}, expected {code}: {doc}"
    assert doc["ok"] is (code == 0), doc
    return {**doc["data"], "error": " ".join(doc["errors"])}


def emu(owner, device=None, *more, code=0, verb="acquire"):
    named = ("--device", device) if device is not None else ()
    return gate("lease", verb, "emulators", "--owner", owner, *named, *more, code=code)


def db(owner, need=None, *more, code=0):
    size = ("--need", need) if need is not None else ()
    return gate("lease", "acquire", "heavy-tmp-db", "--owner", owner, *size, *more, code=code)


def listed():
    return gate("lease", "list")["leases"]


def path_of(cls, slot):
    return state / f"agent-world/leases/{cls}__{slot}.lock/lease.json"


def edit(cls, slot, **values):
    path = path_of(cls, slot)
    doc = {k: v for k, v in {**json.loads(path.read_text()), **values}.items() if v != "absent"}
    path.write_text(json.dumps(doc))


def pool_lease(slot, live=True, **values):
    path = pool / f"leases/slot-{slot}.lock/lease.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = json.loads((fixtures / "emu-pool/leases/slot-1.lock/lease.json").read_text())
    doc.update(slot=slot, lastHeartbeatAt=SOON if live else PAST, **values)
    path.write_text(json.dumps({k: v for k, v in doc.items() if v != "absent"}))


case("device-of-one-holder")
first = emu("a")
assert first["lease"]["device"] is None and "need_bytes" not in first["lease"], first
named = emu("a", "emulator-5554")
assert named["renewed"] and (named["lease"]["slot"], named["lease"]["device"]) == (0, "emulator-5554"), named
assert emu("a", "emulator-5554")["renewed"]
again = emu("a", None, "--pid", "7")
assert again["renewed"] and again["lease"]["device"] == "emulator-5554" and again["lease"]["pid"] == 7, again
second = emu("a", "emulator-5556")
assert not second["renewed"] and second["lease"]["slot"] == 1, second
for verb in ("acquire", "release"):
    error = emu("a", code=2, verb=verb)["error"]
    assert "emulator-5554" in error and "emulator-5556" in error and "--device" in error, error
assert [x["device"] for x in listed()] == ["emulator-5554", "emulator-5556"], listed()
emu("a", "emulator-5558", code=1, verb="release")
assert emu("a", "emulator-5554", verb="release")["lease"]["slot"] == 0
assert emu("a", verb="release")["lease"]["device"] == "emulator-5556"
emu("a", code=1, verb="release")
emu("a")
emu("a", "emulator-5554", code=1, verb="release")
assert len(listed()) == 1, "a release that names a device leaves a lease without one"

case("device-of-another-holder")
emu("a", "emulator-5554")
error = emu("b", "emulator-5554", code=3)["error"]
assert "a (until " in error and "emulator-5554" in error, error
emu("a", "emulator-5554", "--epic", "example-app-7", code=3)
emu("b")
emu("b", "emulator-5554", code=3)
assert [x["device"] for x in listed()] == ["emulator-5554", None], listed()
edit("emulators", 0, expires_at=PAST)
taken = emu("b", "emulator-5554")
assert taken["renewed"] and taken["lease"]["slot"] == 1, taken
# The first holder comes back late: its own lease names a device that is now held by another.
emu("a", "emulator-5554", code=3)
emu("a", code=3)
assert json.loads(path_of("emulators", 0).read_text())["expires_at"] == PAST

case("device-in-emu-pool")
pool_lease(1)
assert "example-mobile (until " in emu("a", "emulator-5554", code=3)["error"]
emu("example-mobile", "emulator-5554", code=3)
pool_lease(1, live=False)
emu("a", "emulator-5554")
wanted = {
    2: ({"serial": "absent", "port": 5580}, "emulator-5580"),
    3: ({"serial": None, "port": 5582}, "emulator-5582"),
    4: ({"serial": "emulator-5584", "port": 5586}, "emulator-5584"),
    5: ({"serial": "192.0.2.1:5555", "port": 5588}, None),
    6: ({"serial": "absent", "port": "5590"}, None),
    7: ({"serial": "absent", "port": 80}, None),
    8: ({"serial": "absent", "port": True}, None),
    9: ({"serial": "absent"}, None),
    10: ({"serial": ["emulator-5592"]}, None),
}
for slot, (values, _) in wanted.items():
    pool_lease(slot, **values)
got = {x["slot"]: x for x in listed() if x["source"] == "emu-pool"}
assert {s: got[s]["device"] for s in wanted} == {s: device for s, (_, device) in wanted.items()}, got
assert all(x["need_bytes"] is None for x in got.values()), got

case("capacity-counts-leases")
for port in (5554, 5556, 5558):
    emu("a", f"emulator-{port}")
assert "capacity 3" in emu("a", "emulator-5560", code=4)["error"], "it waits for itself"
assert emu("a", "emulator-5558")["renewed"]
edit("emulators", 1, expires_at=PAST)
assert emu("b", "emulator-5560")["lease"]["slot"] == 1

case("failed-renewal")
emu("a", "emulator-5554")
write, mod.write_json_atomic = mod.write_json_atomic, lambda *a, **k: (_ for _ in ()).throw(OSError("disk full"))
assert "disk full" in emu("a", "emulator-5554", code=1)["error"]
mod.write_json_atomic = write
assert len(listed()) == 1, "it must not end in a second lease"

case("fields-of-the-class")
for device in ("5554", "emulator-555", "emulator-555444", "emulator-5554\n", "", "emulator-\u0665554"):
    emu("a", device, code=2)
    emu("a", device, code=2, verb="release")
for verb in ("acquire", "release"):
    assert "--device" in gate("lease", verb, "heavy-tmp-db", "--owner", "a", "--device", "emulator-5554", code=2)["error"]
assert "--need" in gate("lease", "acquire", "emulators", "--owner", "a", "--need", "1GiB", code=2)["error"]
gate("lease", "acquire", "repo-release", "--scope", "example/app", "--owner", "a", "--need", "1GiB", code=2)
gate("lease", "release", "heavy-tmp-db", "--owner", "a", "--need", "1GiB", code=2)
for need in ("0", "0GiB", "-1", "2GB", ""):
    assert "--need" in db("a", need, code=2)["error"]
assert listed() == []

case("files-of-older-versions")
emu("a")
db("a")
edit("emulators", 0, device="absent")
edit("heavy-tmp-db", 0, need_bytes="absent")
assert [(x["device"], x["need_bytes"]) for x in listed()] == [(None, None)] * 2, listed()
assert db("b", "79GiB", code=3)["reserved_bytes"] == 2 * GIB, "2 GiB for a lease that does not say"
assert db("a")["renewed"] and emu("a")["renewed"]
edit("emulators", 0, device=None)
edit("heavy-tmp-db", 0, need_bytes=None)
assert len(listed()) == 2, listed()
for cls, bad in (("emulators", {"device": "x"}), ("heavy-tmp-db", {"need_bytes": 0})):
    edit(cls, 0, **bad)
    assert cls not in [x["class"] for x in listed()], listed()

case("golden-files")
shutil.copytree(fixtures / "agent-world/leases", state / "agent-world/leases")
shutil.copytree(fixtures / "emu-pool", pool)
golden = json.loads((fixtures / "world.json").read_text())["leases"]
timeless = lambda rows: sorted(({k: v for k, v in x.items() if k != "stale"} for x in rows),
                               key=lambda x: (x["class"], x["slot"]))
assert timeless(listed()) == timeless(golden), listed()

case("room")
assert db("a")["lease"]["need_bytes"] == 2 * GIB and "device" not in db("a")["lease"]
disk(100, 70)
refused = db("b", "8.5GiB", code=3)
assert {k: v for k, v in refused.items() if k != "error"} == {
    "need_bytes": 17 * GIB // 2, "used_bytes": 70 * GIB, "reserved_bytes": 2 * GIB, "limit_bytes": 80 * GIB}, refused
for text in ("8.5 GiB", "8.0 GiB", "2.0 GiB", "80.0 GiB"):
    assert text in refused["error"], refused["error"]
assert db("b", "8GiB")["lease"]["slot"] == 1, "exactly the room fits"
assert [x["need_bytes"] for x in listed()] == [2 * GIB, 8 * GIB], listed()
db("c", "1", code=3)
disk(100, 0)
too_big = db("c", 80 * GIB + 1, code=1)
assert (too_big["need_bytes"], too_big["limit_bytes"]) == (80 * GIB + 1, 80 * GIB), too_big
disk(100, 90)
assert db("c", "1GiB", code=3)["used_bytes"] == 90 * GIB
assert db("a")["renewed"], "a renewal needs no room"
# The limit is rounded down to a byte.
os.statvfs = lambda path: SimpleNamespace(f_bsize=1, f_frsize=1, f_blocks=9, f_bfree=9, f_bavail=9)
assert db("c", "8", code=1)["limit_bytes"] == 7

case("many-small-ones")
os.environ["AGENT_WORLD_CAP_HEAVY_TMP_DB"] = "1"
assert [db(f"o{i}", "1MiB")["lease"]["slot"] for i in range(6)] == list(range(6))
gate("lease", "release", "heavy-tmp-db", "--owner", "o3")
assert db("again", "1MiB")["lease"]["slot"] == 3, "the lowest free slot"
os.environ["AGENT_WORLD_CAP_HEAVY_TMP_DB"] = "none"
db("o9", "1MiB")
del os.environ["AGENT_WORLD_CAP_HEAVY_TMP_DB"]

case("directories-without-a-lease")
orphan = state / "agent-world/leases/heavy-tmp-db__0.lock"
orphan.mkdir(parents=True)
assert db("a", "79GiB", code=3)["reserved_bytes"] == 2 * GIB
assert db("a", "78GiB")["lease"]["slot"] == 1
gate("lease", "release", "heavy-tmp-db", "--owner", "a")
os.utime(orphan, (time.time() - 90,) * 2)
assert db("a", "79GiB")["lease"]["slot"] == 0, "an abandoned directory is reaped to make room"

case("stale-ones")
db("a", "50GiB")
edit("heavy-tmp-db", 0, expires_at=PAST)
emu("a")
edit("emulators", 0, expires_at=PAST)
assert db("b", "30GiB")["lease"]["slot"] == 1, "it fits next to the stale one"
assert db("c", "50GiB")["lease"]["slot"] == 0, "it needs the space of the stale one"
assert [(x["class"], x["owner"]) for x in listed()] == [
    ("emulators", "a"), ("heavy-tmp-db", "c"), ("heavy-tmp-db", "b")], listed()

case("larger-renewal")
db("a", "10GiB")
db("b", "10GiB")
before = path_of("heavy-tmp-db", 0).read_text()
refused = db("a", "71GiB", code=3)
assert refused["need_bytes"] == 71 * GIB and refused["reserved_bytes"] == 20 * GIB, refused
db("a", "81GiB", code=1)
assert path_of("heavy-tmp-db", 0).read_text() == before, "a refused renewal changes nothing"
grown = db("a", "70GiB")
assert grown["renewed"] and grown["lease"]["need_bytes"] == 70 * GIB, grown
assert db("a")["lease"]["need_bytes"] == 70 * GIB
assert db("a", "1GiB")["lease"]["need_bytes"] == GIB
# Its own lease has expired. It is not reaped to make room for itself, but that of b is.
edit("heavy-tmp-db", 0, expires_at=PAST)
before = path_of("heavy-tmp-db", 0).read_text()
disk(100, 60)
db("a", "22GiB", code=3)
assert path_of("heavy-tmp-db", 0).read_text() == before and len(listed()) == 2, listed()
edit("heavy-tmp-db", 1, expires_at=PAST)
assert db("a", "20GiB")["renewed"] and len(listed()) == 1, listed()
disk(50, 45)
assert db("a", "20GiB")["renewed"], "one that is not larger is written, whatever the disk says"

case("one-decision-at-a-time")
# Each worker takes its time between seeing that there is room and taking it.
mkdir = os.mkdir
os.mkdir = lambda *args, **kwargs: (time.sleep(0.2), mkdir(*args, **kwargs))[1]
workers = []
for i in range(6):
    pid = os.fork()
    if pid == 0:
        try:
            db(f"w{i}", "50GiB")
        except BaseException:
            os._exit(3)
        os._exit(0)
    workers.append(pid)
os.mkdir = mkdir
codes = [os.WEXITSTATUS(os.waitpid(pid, 0)[1]) for pid in workers]
assert sorted(codes) == [0, 3, 3, 3, 3, 3] and len(listed()) == 1, (codes, listed())

case("unreadable")
db("a")
os.statvfs = real_statvfs
os.environ["AGENT_WORLD_TMP_PATH"] = str(root / "missing")
error = db("b", code=6)["error"]
assert str(root / "missing") in error, error
db("a", "3GiB", code=6)
assert db("a")["renewed"] and [x["need_bytes"] for x in listed()] == [2 * GIB], listed()
seen = []
os.statvfs = lambda path: seen.append(path) or SimpleNamespace(f_frsize=GIB, f_blocks=9, f_bfree=9)
del os.environ["AGENT_WORLD_TMP_PATH"]
db("b", "1")
assert set(seen) == {"/tmp"}, seen

case("events-of-reaped-leases")
repo = root / "events/repo"
os.system(f"git init -q '{repo}'")
gate("event", "emit", "--epic", "example-app-7", "--kind", "epic.started", "--actor", "coordinator",
     "--summary", "s", "--repo-dir", repo, "--patch", json.dumps({"epic": {
         "title": "T", "repo": "example/app", "issue": 7, "url": "https://example.com/7",
         "status": "active", "phase": "charter", "provenance": "live"}}))
db("child:1", "50GiB", "--epic", "example-app-7")
edit("heavy-tmp-db", 0, expires_at=PAST)
disk(100, 60)
db("child:2", "30GiB", code=3)
lines = (repo / ".git/info/epics/example-app-7/events.jsonl").read_text().splitlines()
events = [(e["kind"], e["data"]) for e in map(json.loads, lines)][1:]
assert [kind for kind, _ in events] == ["lease.acquired", "lease.reaped"], events
assert set(events[1][1]) == {"class", "scope", "slot", "owner"}, events
PY
pass "7k: emulator leases name their device, heavy-tmp-db leases reserve space"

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
SUP_DIR="$XDG_STATE_HOME/agent-world/leases/$(python3 -c 'print("emulators__\u00b2.lock")')"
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
    [b"lease", b"release", b"heavy-tmp-db", b"--owner", b"\xff"],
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

# ---------------------------------------------------------------------------
# 16. GPU memory claims
# ---------------------------------------------------------------------------
GPU_XDG="$SHORT_TMP/g"
mkdir -p "$GPU_XDG"

# 16a. gpu status with golden claims matches world.json gpus (minus pids and activity) and leaks no secrets
G16A="$GPU_XDG/16a"
mkdir -p "$G16A/agent-world/gpu"
python3 - "$FIXTURES/agent-world/gpu" "$G16A/agent-world/gpu" <<'PY' || fail "16a: copy golden claims"
import json, os, sys
src, dst = sys.argv[1:3]
for fn in os.listdir(src):
    if not fn.endswith(".json"):
        continue
    doc = json.load(open(os.path.join(src, fn), encoding="utf-8"))
    if doc["expires_at"] > "2026-01-05T11:15:00.000Z":
        doc["expires_at"] = "2099-01-05T11:20:00.000Z"
        doc["renewed_at"] = "2026-01-05T11:10:00.000Z"
    with open(os.path.join(dst, fn), "w", encoding="utf-8") as fh:
        json.dump(doc, fh)
PY
rc=0
out="$(XDG_STATE_HOME="$G16A" "$GATE" gpu status)" || rc=$?
[ "$rc" -eq 0 ] || fail "16a: gpu status exits 0 (got $rc)"
assert_json_ok "$out" "16a: gpu status JSON"
python3 - "$out" "$FIXTURES/world.json" <<'PY' || fail "16a: golden gpus parity and redaction"
import json, sys
raw = sys.argv[1]
assert "example-secret" not in raw, "leaked example-secret"
assert "private" not in raw, "leaked private"
data = json.loads(raw)["data"]
gpus = data["gpus"]
for g in gpus:
    for w in g["workloads"]:
        assert isinstance(w["pids"], list), w
        w.pop("pids")
golden = json.load(open(sys.argv[2], encoding="utf-8"))["gpus"]
for g in golden:
    for w in g["workloads"]:
        assert "activity" in w, w
        w.pop("activity")  # one measurement cannot tell: only Kaiba reports it
assert gpus == golden, f"gpus mismatch:\nGOT: {json.dumps(gpus, indent=2)}\nEXP: {json.dumps(golden, indent=2)}"
assert len(data["claims"]) == 7, f"expected 7 live claims, got {len(data['claims'])}"
PY
pass "16a: gpu status matches golden world.json gpus and leaks no secrets"

# 16b. Shared use by A and B; A renewing returns renewed=true and keeps one file for A
G16B="$GPU_XDG/16b"
mkdir -p "$G16B"
rc=0
out="$(XDG_STATE_HOME="$G16B" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16b: A use exits 0 (got $rc)"
assert_json_ok "$out" "16b: A use JSON"
rc=0
out="$(XDG_STATE_HOME="$G16B" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-b)" || rc=$?
[ "$rc" -eq 0 ] || fail "16b: B use exits 0 (got $rc)"
assert_json_ok "$out" "16b: B use JSON"
rc=0
out="$(XDG_STATE_HOME="$G16B" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16b: A renew exits 0 (got $rc)"
python3 - "$out" "$G16B/agent-world/gpu" <<'PY' || fail "16b: renew flag and file count"
import json, os, sys
obj = json.loads(sys.argv[1])
assert obj["data"]["renewed"] is True, obj
files = [f for f in os.listdir(sys.argv[2]) if f.endswith(".json")]
assert len(files) == 2, files
PY
pass "16b: shared use by A and B and renewal keeps one file per holder"

# 16c. use validation and --pool matching (exact, missing, substring, ambiguous)
G16C="$GPU_XDG/16c"
mkdir -p "$G16C"
rc=0
out="$(XDG_STATE_HOME="$G16C" "$GATE" gpu use --pool 0000:01:00.0 --target nope --owner agent-a)" || rc=$?
[ "$rc" -eq 1 ] || fail "16c: use without --need on missing workload exits 1 (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16C" "$GATE" gpu use --pool nope --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 2 ] || fail "16c: unknown --pool exits 2 (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16C" "$GATE" gpu use --pool dedicated --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16c: unique substring --pool dedicated exits 0 (got $rc)"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["claim"]["pool"] == "0000:01:00.0"' "$out" || fail "16c: matched 0000:01:00.0"
rc=0
out="$(XDG_STATE_HOME="$G16C" "$GATE" gpu use --pool example --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 2 ] || fail "16c: ambiguous --pool example exits 2 (got $rc)"
pass "16c: use missing workload and --pool matching"

# 16d. Reservations, free_bytes, one loader at a time, oversized --need
G16D="$GPU_XDG/16d"
mkdir -p "$G16D"
rc=0
out="$(XDG_STATE_HOME="$G16D" "$GATE" gpu use --pool 0000:01:00.0 --target new-a --owner agent-a --need 8GiB)" || rc=$?
[ "$rc" -eq 0 ] || fail "16d: A reserve 8GiB exits 0 (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16D" "$GATE" gpu use --pool 0000:01:00.0 --target new-b --owner agent-b --need 8GiB)" || rc=$?
[ "$rc" -eq 3 ] || fail "16d: B reserve 8GiB with 2GiB left exits 3 (got $rc)"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["free_bytes"] == 2147483648, sys.argv[1]' "$out" || fail "16d: free_bytes is 2GiB"
rc=0
out="$(XDG_STATE_HOME="$G16D" "$GATE" gpu use --pool 0000:01:00.0 --target new-a --owner agent-b --need 1GiB)" || rc=$?
[ "$rc" -eq 3 ] || fail "16d: B on loading new-a with --need exits 3 (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16D" "$GATE" gpu use --pool 0000:01:00.0 --target new-a --owner agent-b)" || rc=$?
[ "$rc" -eq 3 ] || fail "16d: B on loading new-a without --need exits 3 (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16D" "$GATE" gpu use --pool 0000:01:00.0 --target new-c --owner agent-c --need 40GiB)" || rc=$?
[ "$rc" -eq 1 ] || fail "16d: --need 40GiB larger than card exits 1 (got $rc)"
pass "16d: reservations, free_bytes, single loader, and oversized --need"

# 16e. Twenty parallel use --need 6GiB: exactly 1 wins, 19 exit 3
G16E="$GPU_XDG/16e"
GPAR="$TMPROOT/par-gpu"
mkdir -p "$G16E" "$GPAR"
pids=()
for i in $(seq 1 20); do
  (
    rc_i=0
    XDG_STATE_HOME="$G16E" "$GATE" gpu use --pool 0000:01:00.0 --target "job-$i" --owner "w-$i" --need 6GiB >"$GPAR/$i.out" 2>"$GPAR/$i.err" || rc_i=$?
    printf '%d\n' "$rc_i" >"$GPAR/$i.rc"
  ) &
  pids+=("$!")
done
for p in "${pids[@]}"; do wait "$p"; done
python3 - "$GPAR" <<'PY' || fail "16e: 20 parallel 6GiB reservations"
import json, os, sys
gpar = sys.argv[1]
wins = []
busy = []
other = []
for i in range(1, 21):
    rc = int(open(os.path.join(gpar, f"{i}.rc")).read().strip())
    if rc == 0:
        wins.append(i)
    elif rc == 3:
        busy.append(i)
    else:
        other.append((i, rc, open(os.path.join(gpar, f"{i}.out")).read()))
assert not other, other
assert len(wins) == 1 and len(busy) == 19, (wins, busy)
PY
pass "16e: 20 parallel 6GiB reservations yield 1 winner and 19 waits"

# 16f. Unmeasured card (nvidia-smi=/bin/false): --need exits 6, live claim renews, status has nulls
G16F="$GPU_XDG/16f"
mkdir -p "$G16F"
XDG_STATE_HOME="$G16F" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16f: seed claim"
rc=0
out="$(XDG_STATE_HOME="$G16F" AGENT_WORLD_NVIDIA_SMI=/bin/false "$GATE" gpu use --pool 0000:01:00.0 --target new-x --owner agent-b --need 1GiB)" || rc=$?
[ "$rc" -eq 6 ] || fail "16f: --need on unmeasured card exits 6 (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16F" AGENT_WORLD_NVIDIA_SMI=/bin/false "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16f: live holder renews on unmeasured card (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16F" AGENT_WORLD_NVIDIA_SMI=/bin/false "$GATE" gpu status)" || rc=$?
[ "$rc" -eq 0 ] || fail "16f: gpu status on unmeasured card exits 0 (got $rc)"
python3 - "$out" <<'PY' || fail "16f: unmeasured card fields"
import json, sys
gpus = {g["id"]: g for g in json.loads(sys.argv[1])["data"]["gpus"]}
d = gpus["0000:01:00.0"]
assert d["measured"] is False and d["total_bytes"] is None and d["used_bytes"] is None, d
PY
pass "16f: unmeasured card blocks --need with exit 6, allows renewal, reports nulls"

# 16g. Drain lifecycle: pending -> renewal warning -> release -> held -> release -> new user
G16G="$GPU_XDG/16g"
mkdir -p "$G16G"
XDG_STATE_HOME="$G16G" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16g: A use"
rc=0
out="$(XDG_STATE_HOME="$G16G" "$GATE" gpu change --pool 0000:01:00.0 --target example-render --owner agent-b --reason reconfigure --note "need reload")" || rc=$?
[ "$rc" -eq 3 ] || fail "16g: B change while A uses exits 3 (got $rc)"
python3 - "$out" <<'PY' || fail "16g: B change pending and lists A"
import json, sys
d = json.loads(sys.argv[1])["data"]
assert d["change"]["state"] == "pending", d
assert any(h["owner"] == "agent-a" for h in d["holders"]), d
PY
rc=0
XDG_STATE_HOME="$G16G" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-c >/dev/null || rc=$?
[ "$rc" -eq 3 ] || fail "16g: C use while pending change exits 3 (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16G" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16g: A renewal while pending change exits 0 (got $rc)"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["change"]["owner"] == "agent-b"' "$out" || fail "16g: A renewal reports pending change owner B"
XDG_STATE_HOME="$G16G" "$GATE" gpu release --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16g: A release"
rc=0
XDG_STATE_HOME="$G16G" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-c >/dev/null || rc=$?
[ "$rc" -eq 3 ] || fail "16g: C use still exits 3 after A releases (got $rc)"
rc=0
out="$(XDG_STATE_HOME="$G16G" "$GATE" gpu change --pool 0000:01:00.0 --target example-render --owner agent-b --reason reconfigure --note "need reload")" || rc=$?
[ "$rc" -eq 0 ] || fail "16g: B change becomes held with exit 0 (got $rc)"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["claim"]["state"] == "held"' "$out" || fail "16g: B change state held"
rc=0
XDG_STATE_HOME="$G16G" "$GATE" gpu change --pool 0000:01:00.0 --target example-render --owner agent-c --reason wedged --note "second" >/dev/null || rc=$?
[ "$rc" -eq 3 ] || fail "16g: C change while B holds exits 3 (got $rc)"
XDG_STATE_HOME="$G16G" "$GATE" gpu release --pool 0000:01:00.0 --target example-render --owner agent-b >/dev/null || fail "16g: B release"
rc=0
XDG_STATE_HOME="$G16G" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-c >/dev/null || rc=$?
[ "$rc" -eq 0 ] || fail "16g: C use after B releases exits 0 (got $rc)"
pass "16g: drain lifecycle (pending, renewal warning, held, release)"

# 16h. Self-change allowed; missing target exits 1; bad reason and missing note exit 2
G16H="$GPU_XDG/16h"
mkdir -p "$G16H"
XDG_STATE_HOME="$G16H" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16h: A use"
rc=0
out="$(XDG_STATE_HOME="$G16H" "$GATE" gpu change --pool 0000:01:00.0 --target example-render --owner agent-a --reason no-room --note "self")" || rc=$?
[ "$rc" -eq 0 ] || fail "16h: A own use does not block A change (got $rc)"
rc=0
XDG_STATE_HOME="$G16H" "$GATE" gpu change --pool 0000:01:00.0 --target nope --owner agent-a --reason no-room --note "missing" >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "16h: change on missing workload exits 1 (got $rc)"
rc=0
XDG_STATE_HOME="$G16H" "$GATE" gpu change --pool 0000:01:00.0 --target example-render --owner agent-a --reason because --note "bad" >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "16h: invalid --reason exits 2 (got $rc)"
rc=0
XDG_STATE_HOME="$G16H" "$GATE" gpu change --pool 0000:01:00.0 --target example-render --owner agent-a --reason no-room >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "16h: missing --note exits 2 (got $rc)"
pass "16h: self-change, missing target, invalid reason, and missing note"

# 16i. Detection: gone, shrunk, exact half, unmeasured, held change resets, growth raises baseline
G16I="$GPU_XDG/16i"
H16I="$TMPROOT/gpu-host-16i"
mkdir -p "$G16I"
cp -a "$FIXTURES/gpu-host" "$H16I"
XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16i: initial use"

# Process gone -> exit 1 with changed=gone twice in a row
printf '00000000:01:00.0, 4102, 640\n00000000:01:00.0, 4103, 640\n00000000:01:00.0, 4104, 128\n' >"$H16I/apps.csv"
for attempt in 1 2; do
  rc=0
  out="$(XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
    "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
  [ "$rc" -eq 1 ] || fail "16i: gone attempt $attempt exits 1 (got $rc)"
  python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["changed"] == "gone"' "$out" || fail "16i: gone attempt $attempt"
done

# 4096 MiB -> shrunk
printf '00000000:01:00.0, 4101, 4096\n00000000:01:00.0, 4102, 640\n00000000:01:00.0, 4103, 640\n00000000:01:00.0, 4104, 128\n' >"$H16I/apps.csv"
rc=0
out="$(XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 1 ] || fail "16i: shrunk exits 1 (got $rc)"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["changed"] == "shrunk"' "$out" || fail "16i: shrunk value"

# 8192 MiB (exact half) -> renews
printf '00000000:01:00.0, 4101, 8192\n00000000:01:00.0, 4102, 640\n00000000:01:00.0, 4103, 640\n00000000:01:00.0, 4104, 128\n' >"$H16I/apps.csv"
rc=0
out="$(XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16i: exact half renews with exit 0 (got $rc)"

# Unmeasured -> renews
rc=0
out="$(XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI=/bin/false \
  "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16i: unmeasured renews with exit 0 (got $rc)"

# Held change suspends detection and sets measured_bytes to current value
XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu change --pool 0000:01:00.0 --target example-render --owner agent-a --reason reconfigure --note "swap" >/dev/null || fail "16i: A change held"
printf '00000000:01:00.0, 4101, 4096\n00000000:01:00.0, 4102, 640\n00000000:01:00.0, 4103, 640\n00000000:01:00.0, 4104, 128\n' >"$H16I/apps.csv"
rc=0
out="$(XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || rc=$?
[ "$rc" -eq 0 ] || fail "16i: renewal under held change exits 0 (got $rc)"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["claim"]["measured_bytes"] == 4294967296' "$out" || fail "16i: held change resets measured_bytes"

# Release all, re-use at 16384 MiB, grow to 20480 MiB, renewal raises measured_bytes
XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu release --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16i: release"
cp "$FIXTURES/gpu-host/apps.csv" "$H16I/apps.csv"
XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16i: re-use"
printf '00000000:01:00.0, 4101, 20480\n00000000:01:00.0, 4102, 640\n00000000:01:00.0, 4103, 640\n00000000:01:00.0, 4104, 128\n' >"$H16I/apps.csv"
out="$(XDG_STATE_HOME="$G16I" AGENT_WORLD_PROC_DIR="$H16I/proc" AGENT_WORLD_DRM_DIR="$H16I/drm" AGENT_WORLD_NVIDIA_SMI="$H16I/nvidia-smi" \
  "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a)" || fail "16i: growth renew"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["claim"]["measured_bytes"] == 21474836480' "$out" || fail "16i: growth raises measured_bytes"
pass "16i: detection (gone, shrunk, exact half, unmeasured, held change reset, growth)"

# 16j. Expired claims, lease reap --dry-run/real, corrupt files (old vs fresh)
G16J="$GPU_XDG/16j"
mkdir -p "$G16J/agent-world/gpu"
python3 - "$G16J/agent-world/gpu" <<'PY' || fail "16j: seed expired and corrupt"
import hashlib, json, os, sys
d = sys.argv[1]
doc = {
    "v": 1, "type": "change", "pool": "0000:01:00.0", "target": "example-render",
    "owner": "old-owner", "epic_id": None, "state": "held", "reason": "no-room",
    "note": "expired", "acquired_at": "2020-01-01T00:00:00.000Z",
    "renewed_at": "2020-01-01T00:00:00.000Z", "expires_at": "2020-01-01T00:10:00.000Z",
}
key = json.dumps([doc["type"], doc["pool"], doc["target"], doc["owner"], doc["epic_id"]], separators=(",", ":"))
name = hashlib.sha256(key.encode("utf-8")).hexdigest()[:32] + ".json"
open(os.path.join(d, name), "w", encoding="utf-8").write(json.dumps(doc))
open(os.path.join(d, "corrupt-old.json"), "w", encoding="utf-8").write("{broken")
open(os.path.join(d, "corrupt-new.json"), "w", encoding="utf-8").write("{broken")
print(name)
PY
EXP_NAME="$(python3 -c 'import hashlib,json; print(hashlib.sha256(json.dumps(["change","0000:01:00.0","example-render","old-owner",None],separators=(",",":")).encode()).hexdigest()[:32]+".json")')"
touch -d '2020-01-01 00:00:00 UTC' "$G16J/agent-world/gpu/corrupt-old.json"

out="$(XDG_STATE_HOME="$G16J" "$GATE" gpu status)" || fail "16j: status tolerates corrupt claims"
assert_json_ok "$out" "16j: status JSON"
python3 -c 'import json,sys; assert json.loads(sys.argv[1])["data"]["claims"] == []' "$out" || fail "16j: expired/corrupt ignored"

out="$(XDG_STATE_HOME="$G16J" "$GATE" lease reap --dry-run)" || fail "16j: lease reap --dry-run"
python3 -c 'import json,sys; assert len(json.loads(sys.argv[1])["data"]["gpu_reaped"]) == 2' "$out" || fail "16j: dry-run lists 2 reaped"
[ -f "$G16J/agent-world/gpu/$EXP_NAME" ] || fail "16j: dry-run keeps expired file"
[ -f "$G16J/agent-world/gpu/corrupt-old.json" ] || fail "16j: dry-run keeps old corrupt file"

out="$(XDG_STATE_HOME="$G16J" "$GATE" lease reap)" || fail "16j: lease reap"
python3 -c 'import json,sys; assert len(json.loads(sys.argv[1])["data"]["gpu_reaped"]) == 2' "$out" || fail "16j: reap removes 2 files"
[ ! -e "$G16J/agent-world/gpu/$EXP_NAME" ] || fail "16j: expired file removed"
[ ! -e "$G16J/agent-world/gpu/corrupt-old.json" ] || fail "16j: old corrupt file removed"
[ -f "$G16J/agent-world/gpu/corrupt-new.json" ] || fail "16j: fresh corrupt file kept"
# Expired claim blocks nobody (re-seed and acquire use)
python3 - "$G16J/agent-world/gpu/$EXP_NAME" <<'PY'
import json, sys
doc = {
    "v": 1, "type": "change", "pool": "0000:01:00.0", "target": "example-render",
    "owner": "old-owner", "epic_id": None, "state": "held", "reason": "no-room",
    "note": "expired", "acquired_at": "2020-01-01T00:00:00.000Z",
    "renewed_at": "2020-01-01T00:00:00.000Z", "expires_at": "2020-01-01T00:10:00.000Z",
}
open(sys.argv[1], "w", encoding="utf-8").write(json.dumps(doc))
PY
rc=0
XDG_STATE_HOME="$G16J" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner fresh-owner >/dev/null || rc=$?
[ "$rc" -eq 0 ] || fail "16j: expired change claim blocks nobody (got $rc)"
pass "16j: expired and corrupt claim reaping and ignoring"

# 16k. --ttl-min bounds and release by another owner
G16K="$GPU_XDG/16k"
mkdir -p "$G16K"
rc=0
XDG_STATE_HOME="$G16K" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a --ttl-min 0 >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "16k: --ttl-min 0 exits 2 (got $rc)"
rc=0
XDG_STATE_HOME="$G16K" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a --ttl-min 61 >/dev/null || rc=$?
[ "$rc" -eq 2 ] || fail "16k: --ttl-min 61 exits 2 (got $rc)"
XDG_STATE_HOME="$G16K" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner agent-a >/dev/null || fail "16k: seed claim"
rc=0
XDG_STATE_HOME="$G16K" "$GATE" gpu release --pool 0000:01:00.0 --target example-render --owner agent-b >/dev/null || rc=$?
[ "$rc" -eq 1 ] || fail "16k: release by wrong owner exits 1 (got $rc)"
pass "16k: --ttl-min bounds and wrong-owner release"

# 16l. Events with --epic and closeout no_held_leases
G16L="$GPU_XDG/16l"
R16L="$TMPROOT/repo-16l"
mkdir -p "$G16L" "$R16L"
git -C "$R16L" init -q -b main
git -C "$R16L" config user.email "test@example.com"
git -C "$R16L" config user.name "Test User"
printf 'hi\n' >"$R16L/README.md"
git -C "$R16L" add README.md
git -C "$R16L" commit -q -m "init"
XDG_STATE_HOME="$G16L" "$GATE" event emit --epic example-gpu-1 --kind epic.started --actor coordinator --summary "start" \
  --repo-dir "$R16L" \
  --patch '{"epic":{"title":"GPU Epic","repo":"example/gpu","issue":1,"url":"https://github.com/example/gpu/issues/1","status":"active","phase":"charter","default_branch":"main","provenance":"live"}}' >/dev/null || fail "16l: epic.started"
XDG_STATE_HOME="$G16L" "$GATE" gpu use --pool 0000:01:00.0 --target example-render --owner child:1 --epic example-gpu-1 >/dev/null || fail "16l: gpu use with epic"
rc=0
out="$(XDG_STATE_HOME="$G16L" "$GATE" closeout --epic example-gpu-1)" || rc=$?
[ "$rc" -eq 1 ] || fail "16l: closeout fails with held gpu claim (got $rc)"
python3 -c '
import json, sys
by = {c["name"]: c["status"] for c in json.loads(sys.argv[1])["checks"]}
assert by["no_held_leases"] == "fail", by
' "$out" || fail "16l: no_held_leases failed"
XDG_STATE_HOME="$G16L" "$GATE" gpu release --pool 0000:01:00.0 --target example-render --owner child:1 --epic example-gpu-1 >/dev/null || fail "16l: gpu release with epic"
python3 - "$R16L/.git/info/epics/example-gpu-1/events.jsonl" <<'PY' || fail "16l: lease events recorded"
import json, sys
evs = [json.loads(l) for l in open(sys.argv[1], encoding="utf-8") if l.strip()]
kinds = [e["kind"] for e in evs]
assert "lease.acquired" in kinds and "lease.released" in kinds, kinds
acq = [e for e in evs if e["kind"] == "lease.acquired"][-1]
rel = [e for e in evs if e["kind"] == "lease.released"][-1]
assert acq["data"]["pool"] == "0000:01:00.0" and acq["data"]["target"] == "example-render", acq
assert rel["data"]["pool"] == "0000:01:00.0" and rel["data"]["target"] == "example-render", rel
PY
pass "16l: epic lease events and closeout no_held_leases"

# 16m. Removed gpu-* lease classes exit 2; unknown oldclass lease reaped iff expired
G16M="$GPU_XDG/16m"
mkdir -p "$G16M/agent-world/leases/oldclass__0.lock" "$G16M/agent-world/leases/oldclass__1.lock"
rc=0
out="$(XDG_STATE_HOME="$G16M" "$GATE" lease acquire gpu-anything --owner x)" || rc=$?
[ "$rc" -eq 2 ] || fail "16m: lease acquire gpu-anything exits 2 (got $rc)"
python3 -c 'import json,sys; msg=" ".join(json.loads(sys.argv[1])["errors"]); assert "epic-gate gpu" in msg, msg' "$out" || fail "16m: error mentions epic-gate gpu"
cat >"$G16M/agent-world/leases/oldclass__0.lock/lease.json" <<'EOF'
{"v":1,"class":"oldclass","scope":null,"slot":0,"owner":"a","epic_id":null,"pid":null,"acquired_at":"2020-01-01T00:00:00.000Z","renewed_at":"2020-01-01T00:00:00.000Z","expires_at":"2020-01-01T00:30:00.000Z"}
EOF
cat >"$G16M/agent-world/leases/oldclass__1.lock/lease.json" <<'EOF'
{"v":1,"class":"oldclass","scope":null,"slot":1,"owner":"b","epic_id":null,"pid":null,"acquired_at":"2026-01-05T11:00:00.000Z","renewed_at":"2026-01-05T11:00:00.000Z","expires_at":"2099-01-01T00:00:00.000Z"}
EOF
out="$(XDG_STATE_HOME="$G16M" "$GATE" lease list)" || fail "16m: lease list with unknown class"
assert_json_ok "$out" "16m: lease list JSON"
out="$(XDG_STATE_HOME="$G16M" "$GATE" lease reap)" || fail "16m: lease reap with unknown class"
[ ! -e "$G16M/agent-world/leases/oldclass__0.lock" ] || fail "16m: expired oldclass reaped"
[ -d "$G16M/agent-world/leases/oldclass__1.lock" ] || fail "16m: live oldclass kept"
pass "16m: removed gpu-* lease rejection and unknown class lease handling"

# 16n. Cards: unified without product_name uses cpuinfo Radeon; unreported 0x10de is null/unmeasured
G16N="$GPU_XDG/16n"
H16N="$TMPROOT/gpu-host-16n"
mkdir -p "$G16N"
cp -a "$FIXTURES/gpu-host" "$H16N"
rm -f "$H16N/drm/card1/device/product_name"
printf 'model name\t: EXAMPLE CPU w/ Radeon 700M\n' >"$H16N/proc/cpuinfo"
mkdir -p "$H16N/drm/card3/device"
printf '0x10de\n' >"$H16N/drm/card3/device/vendor"
printf 'DRIVER=nvidia\nPCI_SLOT_NAME=0000:04:00.0\n' >"$H16N/drm/card3/device/uevent"
out="$(XDG_STATE_HOME="$G16N" AGENT_WORLD_PROC_DIR="$H16N/proc" AGENT_WORLD_DRM_DIR="$H16N/drm" AGENT_WORLD_NVIDIA_SMI="$H16N/nvidia-smi" "$GATE" gpu status)" || fail "16n: gpu status"
python3 - "$out" <<'PY' || fail "16n: cpuinfo name and unreported 0x10de"
import json, sys
gpus = {g["id"]: g for g in json.loads(sys.argv[1])["data"]["gpus"]}
assert gpus["0000:02:00.0"]["name"] == "AMD Radeon 700M", gpus["0000:02:00.0"]
c3 = gpus["0000:04:00.0"]
assert c3["total_bytes"] is None and c3["used_bytes"] is None and c3["measured"] is False, c3
PY
pass "16n: unified cpuinfo name and unreported vendor 0x10de card"

# 16o. The rules around the tables, in one process to stay fast. Every case has its own host and state.
python3 - "$GATE" "$FIXTURES/gpu-host" "$TMPROOT/16o" <<'PY' || fail "16o: GPU claim and measurement rules"
import contextlib, importlib.machinery, importlib.util, io, json, os, shutil, sys, time
from pathlib import Path

gate_path, golden, root = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
loader = importlib.machinery.SourceFileLoader("epic_gate", gate_path)
mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("epic_gate", loader))
loader.exec_module(mod)

D, I, S = "0000:01:00.0", "0000:02:00.0", "0000:03:00.0"
MIB, GIB = 1024 ** 2, 1024 ** 3
host = state = None


def case(name):
    global host, state
    host, state = root / name / "host", root / name / "state"
    shutil.copytree(golden, host, symlinks=True)
    state.mkdir()
    os.environ.update(XDG_STATE_HOME=str(state), AGENT_WORLD_PROC_DIR=str(host / "proc"),
                      AGENT_WORLD_DRM_DIR=str(host / "drm"), AGENT_WORLD_NVIDIA_SMI=str(host / "nvidia-smi"))


def gate(*argv, code=0):
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            mod.main([str(a) for a in argv])
    except SystemExit as exc:
        got = exc.code
    doc = json.loads(out.getvalue())
    assert got == code, f"{argv}: exit {got}, expected {code}: {doc}"
    assert doc["ok"] is (code == 0), doc
    return doc["data"] if code == 0 or doc["data"] else {"error": doc["errors"][0]}


def use(target, owner, *more, pool=D, code=0):
    return gate("gpu", "use", "--pool", pool, "--target", target, "--owner", owner, *more, code=code)


def change(target, owner, *more, pool=D, code=0):
    return gate("gpu", "change", "--pool", pool, "--target", target, "--owner", owner,
                "--reason", "reconfigure", "--note", "x", *more, code=code)


def release(target, owner, *more, pool=D, code=0):
    return gate("gpu", "release", "--pool", pool, "--target", target, "--owner", owner, *more, code=code)


def card(pool=D):
    return next(g for g in gate("gpu", "status")["gpus"] if g["id"] == pool)


def load(target, pool=D):
    return next(w for w in card(pool)["workloads"] if w["name"] == target)


def apps(*rows):
    (host / "apps.csv").write_text("".join(f"00000000:01:00.0, {pid}, {mem}\n" for pid, mem in rows))


def claim_files():
    return sorted((state / "agent-world/gpu").glob("*.json"))


def expire(path):
    doc = json.loads(path.read_text())
    doc.update(expires_at="2020-01-01T00:00:00.000Z")
    path.write_text(json.dumps(doc))


case("need-zero")
use("remote-server", "a", code=1)
assert use("remote-server", "a", "--need", "0")["claim"]["need_bytes"] == 0
use("remote-server", "b", "--need", "0")
row = load("remote-server")
assert (row["bytes"], row["reserved_bytes"], [u["changed"] for u in row["uses"]]) == (0, 0, [None, None]), row
os.environ["AGENT_WORLD_NVIDIA_SMI"] = "/bin/false"
use("other-server", "a", "--need", "0")

case("need-kept")
first = use("new", "a", "--need", "2GiB")["claim"]
renewed = use("new", "a")
assert renewed["renewed"] and renewed["claim"]["need_bytes"] == 2 * GIB, renewed
assert renewed["claim"]["acquired_at"] == first["acquired_at"], renewed
# Only what is reserved on top has to fit: 10 GiB are free, 2 of them are its own already.
use("new", "a", "--need", "10GiB")
use("new", "a", "--need", "10241MiB", code=3)
assert use("new", "a", "--need", "0")["claim"]["need_bytes"] == 0
assert card()["reserved_bytes"] == 0

case("reserved-once")
use("example-render", "a", "--need", "20GiB")
use("example-render", "b", "--need", "18GiB")
assert load("example-render")["reserved_bytes"] == 4 * GIB and card()["reserved_bytes"] == 4 * GIB
# Both holders loaded it: the reservation ends with the memory being there.
apps((4101, 20480))
assert card()["reserved_bytes"] == 0

case("epics")
for epic in ("example-app-1", "example-app-2"):
    use("example-render", "coordinator", "--epic", epic)
use("example-render", "coordinator")
assert [u["epic_id"] for u in load("example-render")["uses"]] == [None, "example-app-1", "example-app-2"]
holders = change("example-render", "coordinator", "--epic", "example-app-1", code=3)["holders"]
assert [h["epic_id"] for h in sorted(holders, key=str)] == ["example-app-2", None], holders
assert len(release("example-render", "coordinator", "--epic", "example-app-1")["released"]) == 2
release("example-render", "coordinator", "--epic", "example-app-1", code=1)
assert len(claim_files()) == 2

case("small")
assert "example-small" not in [w["name"] for w in card()["workloads"]]
use("example-small", "a")
assert load("example-small")["bytes"] == 128 * MIB and load("example-small")["pids"] == [4104]

case("card-gone")
use("example-render", "a")
(host / "gpus.csv").write_text("")
shutil.rmtree(host / "drm/card0")
assert use("example-render", "a")["renewed"] is True
row = card()
assert (row["name"], row["total_bytes"], row["used_bytes"], row["measured"]) == (f"GPU {D}", None, None, False), row
assert row["workloads"][0]["bytes"] is None and row["workloads"][0]["uses"][0]["changed"] is None, row
release("example-render", "a")
assert D not in [g["id"] for g in gate("gpu", "status")["gpus"]]
assert D not in use("example-render", "a", code=2)["error"].split("GPUs of this host")[1]

case("no-number")
apps((4101, 16384), (4102, "[N/A]"))
use("example-render", "a", "--need", "1GiB", code=6)
row = card()
assert (row["measured"], row["used_bytes"], row["workloads"]) == (False, 22 * GIB, []), row

case("loading-unmeasured")
use("new", "a", "--need", "2GiB")
os.environ["AGENT_WORLD_NVIDIA_SMI"] = "/bin/false"
use("new", "b", code=3)
assert load("new")["bytes"] is None and load("new")["reserved_bytes"] == 2 * GIB
os.environ["AGENT_WORLD_NVIDIA_SMI"] = str(host / "nvidia-smi")
use("example-render", "a", "--need", "16GiB")
os.environ["AGENT_WORLD_NVIDIA_SMI"] = "/bin/false"
use("example-render", "b")  # its holder has seen it loaded

case("discrete")
assert card(S)["total_bytes"] == 8 * GIB and card(S)["used_bytes"] == GIB
info = host / "proc/4301/fdinfo/5"
info.write_text(info.read_text().replace(I, S).replace("64 MiB", "300 MiB"))
assert load("example-browser", S)["bytes"] == 300 * MIB, "GTT of a discrete card is not counted"
use("new", "a", "--need", "9GiB", pool=S, code=1)
(host / "drm/card2/device/mem_busy_percent").rename(host / "drm/card2/device/pcie_bw")
assert card(S)["total_bytes"] == 8 * GIB, "pcie_bw marks a discrete card too"

case("unknown-total")
for name in ("vram_total", "vram_used", "gtt_total", "gtt_used"):
    (host / f"drm/card2/device/mem_info_{name}").unlink()
assert S not in [g["id"] for g in gate("gpu", "status")["gpus"]], "nothing is on it"
use("new", "a", "--need", "1GiB", pool=S, code=6)
use("new", "a", "--need", "0", pool=S)
assert card(S)["measured"] is True and card(S)["total_bytes"] is None

case("pool-names")
for name in ("vram_total", "vram_used", "gtt_total", "gtt_used"):
    (host / f"drm/card2/device/mem_info_{name}").unlink()
(host / "drm/card2/device/product_name").write_text("Example Dedicated Extra\n")
assert S not in [g["id"] for g in gate("gpu", "status")["gpus"]], "nothing is on it"
assert use("example-render", "a", pool="dedicated")["claim"]["pool"] == D, "a hidden card is no match"
use("new", "a", "--need", "0", pool="extra", code=2)
for text in ("example", "nope"):
    listing = use("new", "a", "--need", "0", pool=text, code=2)["error"].split("GPUs of this host")[1]
    assert D in listing and I in listing and S not in listing, listing
# Its address finds it, and with a claim it is shown and has a name like any other.
use("new", "a", "--need", "0", pool=S)
assert S in use("new", "a", "--need", "0", pool="dedicated", code=2)["error"]
assert use("new", "a", pool="extra")["claim"]["pool"] == S

case("home")
# kaiba/tests/server/gpu.test.ts has the same table.
real_home = os.environ["HOME"]
for folder, home, name in (
    ("/srv/example-user", "/srv/example-user/", "app"),
    ("/srv/example-user/", "/srv/example-user", "app"),
    ("/srv/example-user//", "/srv/example-user//", "app"),
    ("/srv/example-user/ (deleted)", "/srv/example-user", "app"),
    ("/home/example/", "/srv/example-user", "app"),
    ("/home/", "/srv/example-user", "home"),
    ("/srv/example-render/", "/srv/example-user/", "example-render"),
    ("/srv/example-render", "/", "example-render"),
    ("/", "/srv/example-user", "app"),
    ("/", "/", "app"),
):
    os.environ["HOME"] = home
    got = mod.workload_name(["/usr/bin/app"], folder)
    assert got == name, (folder, home, got)
os.environ["HOME"] = real_home

case("notes")
for note in ("", " \t\n", "\ufeff"):
    gate("gpu", "change", "--pool", D, "--target", "example-render", "--owner", "a",
         "--reason", "wedged", "--note", note, code=2)
assert not claim_files()
change("example-render", "a")
path = claim_files()[0]
doc = json.loads(path.read_text())
for note, valid in (("", 0), (" \t\n", 0), (None, 0), (" x\n", 1)):
    path.write_text(json.dumps({**doc, "note": note}))
    assert len(gate("gpu", "status")["claims"]) == valid, repr(note)

# One program can have memory on two cards. E is a second one that nvidia-smi reports.
E = "0000:04:00.0"


def two_cards(name, *rows):
    case(name)
    with (host / "gpus.csv").open("a") as file:
        file.write("00000000:04:00.0, Example Second GPU, 32768, 8192\n")
    device = host / "drm/card3/device"
    device.mkdir(parents=True)
    (device / "vendor").write_text("0x10de\n")
    (device / "uevent").write_text(f"PCI_SLOT_NAME={E}\n")
    shutil.copytree(host / "proc/4101", host / "proc/4105", symlinks=True)  # a second example-render
    on_cards(*rows)


def on_cards(*rows):
    (host / "apps.csv").write_text("".join(f"00000000:{pool[5:]}, {pid}, 8192\n" for pool, pid in rows))


def owners(data):
    return [holder["owner"] for holder in data["holders"]]


two_cards("cards-pending", (D, 4101), (E, 4101))
use("example-render", "a")
data = change("example-render", "b", pool=E, code=3)
assert owners(data) == ["a"] and (data["change"]["pool"], data["change"]["state"]) == (E, "pending"), data
use("example-render", "c", code=3)
assert use("example-render", "a")["change"]["owner"] == "b", "the holder is asked to finish"
release("example-render", "a")
assert change("example-render", "b", pool=E)["claim"]["state"] == "held"

two_cards("cards-held", (D, 4101), (E, 4101))
change("example-render", "b", pool=E)
assert use("example-render", "a", code=3)["change"]["owner"] == "b"
assert change("example-render", "a", code=3)["change"]["owner"] == "b"
assert len(claim_files()) == 1, "a refused change on another card is not written"
on_cards()  # b restarts the program
use("example-render", "a", "--need", "1GiB", code=3)
assert change("example-render", "a", code=3)["change"]["owner"] == "b"
assert change("example-render", "b", pool=E)["claim"]["state"] == "held"
on_cards((D, 4105), (E, 4105))
use("example-render", "a", code=3)
release("example-render", "b", pool=E)
use("example-render", "a")

two_cards("cards-restart", (D, 4101), (E, 4101))
use("example-render", "a")
on_cards()
assert owners(change("example-render", "b", pool=E, code=3)) == ["a"], "nobody can tell that it is separate"

two_cards("cards-unmeasured", (D, 4101), (E, 4101))
use("example-render", "a")
os.environ["AGENT_WORLD_NVIDIA_SMI"] = "/bin/false"
assert owners(change("example-render", "b", pool=E, code=3)) == ["a"]



def nvidia_and_drm(name):
    """One process on both cards, and only that on the DRM card I can be measured."""
    two_cards(name, (D, 4301))
    os.environ["AGENT_WORLD_NVIDIA_SMI"] = "/bin/false"
    assert (card(D)["measured"], card(I)["measured"]) == (False, True)


nvidia_and_drm("cards-unknown-change")
use("example-browser", "a", pool=I)
assert owners(change("example-browser", "b", pool=D, code=3)) == ["a"]

nvidia_and_drm("cards-unknown-use")
use("example-browser", "a", pool=D)
assert owners(change("example-browser", "b", pool=I, code=3)) == ["a"]

nvidia_and_drm("cards-unknown-held")
change("example-browser", "b", pool=D)
assert use("example-browser", "a", pool=I, code=3)["change"]["owner"] == "b"

nvidia_and_drm("cards-known-held")
change("example-browser", "b", pool=I)
assert use("example-browser", "a", pool=D, code=3)["change"]["owner"] == "b"

two_cards("cards-missing", (D, 4301))
use("example-browser", "a", pool=D)
(host / "gpus.csv").write_text("")
shutil.rmtree(host / "drm/card0")
assert owners(change("example-browser", "b", pool=I, code=3)) == ["a"]

nvidia_and_drm("cards-unknown-free")
use("example-render", "a", pool=D)
assert change("example-browser", "b", pool=I)["claim"]["state"] == "held", "that is another program"
use("example-browser", "b", pool=D)
assert change("example-browser", "b", pool=D)["claim"]["state"] == "held", "both claims are its own"

two_cards("cards-one-side")
use("example-browser", "a", "--need", "1GiB")
assert change("example-browser", "b", pool=I)["claim"]["state"] == "held", "a is loading another one"

two_cards("cards-separate", (D, 4101), (E, 4105))
use("example-render", "a")
assert change("example-render", "b", pool=E)["claim"]["state"] == "held"
use("example-render", "c")
assert use("example-render", "a")["change"] is None
on_cards()  # b restarts its own while the other one ends: a and c do not take back what is held
assert change("example-render", "b", pool=E)["claim"]["state"] == "held"
on_cards((D, 4101), (E, 4105))
release("example-render", "a")
release("example-render", "c")
change("example-render", "c")
on_cards()  # both restart theirs at once, and what is held stays held
assert change("example-render", "b", pool=E)["claim"]["state"] == "held"
assert change("example-render", "c")["claim"]["state"] == "held"

two_cards("cards-own", (D, 4101), (E, 4101))
use("example-render", "a")
assert change("example-render", "a", pool=E)["claim"]["state"] == "held"
assert use("example-render", "a")["change"] is None
use("example-render", "a", pool=E)
on_cards()
assert change("example-render", "a")["claim"]["state"] == "held"
assert [c["pool"] for c in release("example-render", "a", pool=E)["released"]] == [E, E]
assert len(claim_files()) == 2, "a release is for one card"

two_cards("cards-memory")
use("new", "a", "--need", "2GiB")
use("new", "b", "--need", "1GiB", pool=E)  # not "is being loaded" on this card
assert (card(D)["reserved_bytes"], card(E)["reserved_bytes"]) == (2 * GIB, GIB)

case("sizes")
for text, size in (("0", 0), ("21474836480", 20 * GIB), ("20GiB", 20 * GIB), ("1.5GiB", 3 * GIB // 2), ("512MiB", 512 * MIB)):
    assert mod.parse_size(text) == size, text
for text in ("", "x", "-1", "1.5", "20GB", "20gib", "20 GiB", "1e3", ".5GiB", "GiB", "\u0663GiB", "9" * 5000):
    use("new", "a", f"--need={text}", code=2)
for target in ("", " x", "x\n", "y" * 101):
    use(target, "a", "--need", "0", code=2)
use("example-render", "", code=2)
use("example-render", "a", "--epic", "Bad Epic", code=2)
use("example-render", "a", pool="", code=2)
assert not claim_files()

case("sort")
apps((4101, 600), (4102, 700))  # rounded to 2 and 3 steps
assert [w["name"] for w in card()["workloads"]] == ["example-voice", "example-render"]
apps((4101, 800), (4102, 700), (4104, 640))
assert [w["name"] for w in card()["workloads"]] == ["example-render", "example-small", "example-voice"]

case("changed-stays")
use("example-render", "a")
before = claim_files()[0].read_bytes()
apps((4101, 8191))
assert use("example-render", "a", code=1)["changed"] == "shrunk"
apps((4102, 640))
data = use("example-render", "a", "--need", "1GiB", code=1)
assert data["changed"] == "gone" and claim_files()[0].read_bytes() == before, data
assert data["gpu"]["id"] == D and data["free_bytes"] == 10 * GIB and data["change"] is None, data
# The way out that the message names.
release("example-render", "a")
use("example-render", "a", "--need", "1GiB")

case("change-unknown")
use("remote", "a", "--need", "0")
assert change("remote", "a")["claim"]["state"] == "held", "a claim makes the name known"
release("remote", "a")
os.environ["AGENT_WORLD_NVIDIA_SMI"] = "/bin/false"
assert change("remote", "a")["renewed"] is False, "nobody can tell that it is not there"

case("hang")
(host / "nvidia-smi").write_text("#!/bin/sh\nexec sleep 20\n")
mod.NVIDIA_SMI_TIMEOUT_S = 0.3
start = time.monotonic()
assert card()["measured"] is False
assert time.monotonic() - start < 10, "a hanging nvidia-smi is not waited for"
mod.NVIDIA_SMI_TIMEOUT_S = 5.0

case("unreadable")
os.environ["AGENT_WORLD_PROC_DIR"] = str(host / "nope")
assert [g["measured"] for g in gate("gpu", "status")["gpus"]] == [False, False, False]
del os.environ["AGENT_WORLD_NVIDIA_SMI"]  # with a custom proc directory the default never runs
assert card()["total_bytes"] is None
os.environ["AGENT_WORLD_DRM_DIR"] = str(host / "nope")
assert gate("gpu", "status")["gpus"] is None

case("files")
use("example-render", "a")
folder = state / "agent-world/gpu"
(folder / ".tmp.x.json").write_text("{")
(folder / "link.json").symlink_to(claim_files()[-1])
assert len(gate("gpu", "status")["claims"]) == 1
os.utime(folder / ".tmp.x.json", (0, 0))
reaped = gate("lease", "reap")["gpu_reaped"]
assert [(r["file"], r["owner"]) for r in reaped] == [(".tmp.x.json", None)], reaped
use("example-render", "b")
expire(folder / Path(mod.gpu_claim_path(gate("gpu", "status")["claims"][0])).name)
use("example-voice", "c")
assert sorted(c["owner"] for c in gate("gpu", "status")["claims"]) == ["b", "c"]
assert len([p for p in claim_files() if not p.is_symlink()]) == 2, "gpu use removes expired claims"

case("events")
repo = root / "events/repo"
os.system(f"git init -q '{repo}'")
gate("event", "emit", "--epic", "example-app-7", "--kind", "epic.started", "--actor", "coordinator",
     "--summary", "s", "--repo-dir", repo, "--patch", json.dumps({"epic": {
         "title": "T", "repo": "example/app", "issue": 7, "url": "https://example.com/7",
         "status": "active", "phase": "charter", "provenance": "live"}}))


def events():
    lines = (repo / ".git/info/epics/example-app-7/events.jsonl").read_text().splitlines()
    return [(e["kind"], e["data"].get("type"), e["data"].get("owner")) for e in map(json.loads, lines)][1:]


epic = ("--epic", "example-app-7")
use("example-render", "child:1", *epic)
use("example-render", "child:1", *epic)
change("example-render", "child:2", *epic, code=3)
assert events() == [("lease.acquired", "use", "child:1")], events()
release("example-render", "child:1", *epic)
change("example-render", "child:2", *epic)
change("example-render", "child:2", *epic)
assert events()[1:] == [("lease.released", "use", "child:1"), ("lease.acquired", "change", "child:2")], events()
expire(claim_files()[0])
checks = {c["name"]: c for c in mod.run_closeout_checks(str(repo / ".git/info/epics/example-app-7"), "example-app-7", {}).checks}
assert checks["no_held_leases"]["status"] == "fail", "an expired claim still counts"
assert len(gate("lease", "reap", "--dry-run")["gpu_reaped"]) == 1 and len(events()) == 3
gate("lease", "reap")
assert events()[3:] == [("lease.reaped", "change", "child:2")], events()
PY
pass "16o: --need, reservations, holders, cards without values, sizes, files, and events"

# ---------------------------------------------------------------------------
# 17. Waits, deadlocks and turns between leases and GPU claims (contract section 2.7)
# ---------------------------------------------------------------------------
# The last version without waits. It runs next to this one while hosts update. Shallow clones lack it.
OLD_GATE="$TMPROOT/epic-gate-old"
git -C "$ROOT" show 9a37546f:bin/epic-gate >"$OLD_GATE" 2>/dev/null || OLD_GATE=""
python3 - "$GATE" "$FIXTURES" "$TMPROOT/17" "$OLD_GATE" <<'PY' || fail "17: waits, deadlocks and turns"
import contextlib, datetime, importlib.machinery, importlib.util, io, json, os, shutil, sys, time, traceback
from pathlib import Path
from types import SimpleNamespace

gate_path, fixtures, root, old_path = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4]


def load_gate(name, path):
    loader = importlib.machinery.SourceFileLoader(name, path)
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
    loader.exec_module(module)
    module.utc_now = now
    return module


def now():
    return clock


D, I, E = "0000:01:00.0", "0000:02:00.0", "0000:04:00.0"
MIB, GIB = 1024 ** 2, 1024 ** 3
APP, WEB = "example/app", "example/web"
real_statvfs = os.statvfs
start = clock = datetime.datetime.now(datetime.timezone.utc)
new = load_gate("epic_gate", gate_path)
old = load_gate("epic_gate_old", old_path) if old_path else None
host = state = None
tests = []


def test(function):
    tests.append(function)
    return function


def setup(name):
    global host, state, clock
    host, state, clock = root / name / "host", root / name / "state", start
    shutil.copytree(fixtures / "gpu-host", host, symlinks=True)
    state.mkdir()
    os.environ.update(XDG_STATE_HOME=str(state), AGENT_WORLD_PROC_DIR=str(host / "proc"),
                      AGENT_WORLD_DRM_DIR=str(host / "drm"), AGENT_WORLD_NVIDIA_SMI=str(host / "nvidia-smi"),
                      AGENT_WORLD_EMU_POOL_DIR=str(root / name / "emu-pool"), AGENT_WORLD_TMP_PATH=str(root))
    disk(0)
    loaded()


def later(minutes):
    global clock
    clock += datetime.timedelta(minutes=minutes)


def disk(used):
    """A temp file system of 100 GiB, so with a limit of 80."""
    sizes = SimpleNamespace(f_frsize=MIB, f_blocks=100 * 1024, f_bfree=(100 - used) * 1024)
    os.statvfs = lambda path: sizes if str(path) == str(root) else real_statvfs(path)


def loaded(*second_card, **sizes):
    """What is on the card of 32 GiB, as name=GiB, and on a second one if there are rows for it."""
    rows = [(D, 5000 + i, name, size) for i, (name, size) in enumerate(sizes.items())] + list(second_card)
    for _, pid, name, _ in rows:
        (host / f"proc/{pid}").mkdir(exist_ok=True)
        (host / f"proc/{pid}/cmdline").write_text(f"/usr/bin/serve\0--model\0{name}\0")
    (host / "apps.csv").write_text("".join(f"00000000:{pool[5:]}, {pid}, {size * 1024}\n" for pool, pid, _, size in rows))
    used = {pool: sum(r[3] for r in rows if r[0] == pool) * 1024 for pool in (D, E)}
    cards = (D, E) if second_card else (D,)
    (host / "gpus.csv").write_text("".join(f"00000000:{p[5:]}, Example {p[5:7]}, 32768, {used[p]}\n" for p in cards))


def gate(*argv, code=0, by=new):
    """The data of a command, with its message as error. Each request comes a second after the last."""
    out, got = io.StringIO(), None
    if argv[1] in ("acquire", "use", "change"):
        later(1 / 60)
    try:
        with contextlib.redirect_stdout(out):
            by.main([str(a) for a in argv])
    except SystemExit as exc:
        got = exc.code
    doc = json.loads(out.getvalue())
    assert got == code, f"{argv}: exit {got}, expected {code}: {doc['errors'] or doc['checks']}"
    return {**doc["data"], "error": " ".join(doc["errors"])}


def release_lock(owner, repo=APP, verb="acquire", **options):
    return gate("lease", verb, "repo-release", "--scope", repo, "--owner", owner, *TTL[verb], **options)


def migration(owner, repo=APP, verb="acquire", **options):
    return gate("lease", verb, "repo-migration", "--scope", repo, "--owner", owner, *TTL[verb], **options)


def emu(owner, device=None, verb="acquire", **options):
    named = ("--device", f"emulator-{device}") if device else ()
    return gate("lease", verb, "emulators", "--owner", owner, *named, *TTL[verb], **options)


def db(owner, need=None, verb="acquire", **options):
    size = ("--need", f"{need}GiB") if need else ()
    return gate("lease", verb, "heavy-tmp-db", "--owner", owner, *size, *TTL[verb], **options)


def use(target, owner, need=None, pool=D, ttl=60, **options):
    size = ("--need", f"{need}GiB") if need is not None else ()
    return gate("gpu", "use", "--pool", pool, "--target", target, "--owner", owner, *size, "--ttl-min", ttl, **options)


def change(target, owner, pool=D, ttl=60, **options):
    return gate("gpu", "change", "--pool", pool, "--target", target, "--owner", owner,
                "--reason", "no-room", "--note", "x", "--ttl-min", ttl, **options)


def free(target, owner, pool=D, **options):
    return gate("gpu", "release", "--pool", pool, "--target", target, "--owner", owner, **options)


TTL = {"acquire": ("--ttl-min", 600), "release": ()}


def waits(owner=None):
    return [w for w in gate("lease", "list")["waits"] if owner in (None, w["owner"])]


def wait(owner):
    found = waits(owner)
    assert len(found) == 1, (owner, found)
    return found[0]


def names(rows):
    return [row["owner"] for row in rows]


def what(resource):
    """The short form of a resource: what matters in these tests."""
    if resource["kind"] == "lease":
        return resource["device"] or resource["class"]
    return f"{resource['type']} {resource['target']}"


def circle(data):
    found = data["deadlock"]
    return [f"{step['owner']} {what(step['resource'])}" for step in found["cycle"]], [what(r) for r in found["release"]]


def claims():
    return sorted(f"{c['owner']} {c['type']} {c['target']} {c.get('state', '')}".strip() for c in gate("gpu", "status")["claims"])


def turned_away(data, owner, *before):
    found = wait(owner)
    assert (found["reason"], found["state"], names(found["blocked_by"])) == ("turn", "waiting", list(before)), found
    assert all(name in data["error"] for name in before), data["error"]


@test
def golden_waits():
    shutil.copytree(fixtures / "agent-world", state / "agent-world")
    global clock
    clock = new.parse_iso_strict("2026-01-05T11:15:00.000Z")
    docs = {p.name: json.loads(p.read_text()) for p in (state / "agent-world/waits").glob("*.json")}
    live = [doc for name, doc in sorted(docs.items()) if doc["expires_at"] > "2026-01-05T11:15"]
    assert len(docs) == 4 and len(live) == 3 and waits() == live, waits()
    assert all(new.wait_path(new.ask_of_wait(doc)).endswith(name) for name, doc in docs.items())
    later(0.5)
    # The circle in the fixture is the one that the gate finds.
    stored = next(doc for doc in live if doc["state"] == "deadlock")
    gate("gpu", "release", "--pool", D, "--target", "example-render", "--owner", "example-batch")
    use("Example-Chat-35B", "child:44", pool=I, code=3)  # it has a claim with its epic only
    got = gate("lease", "acquire", "repo-release", "--scope", APP, "--owner", "child:44", "--epic", "example-app-42", code=4)
    assert got["deadlock"] == stored["deadlock"], got


@test
def wait_file():
    release_lock("a")
    later(1)
    release_lock("b", code=3)
    first = wait("b")
    assert first == {
        "v": 1, "owner": "b", "epic_id": None,
        "resource": {"kind": "lease", "class": "repo-release", "scope": APP, "device": None, "need_bytes": None},
        "state": "waiting", "reason": "full", "blocked_by": [{"owner": "a", "epic_id": None}], "deadlock": None,
        "since": new.format_iso(clock), "asked_at": new.format_iso(clock),
        "expires_at": new.format_iso(clock + datetime.timedelta(minutes=10))}, first
    later(9)
    release_lock("b", code=3)
    again = wait("b")
    assert again["since"] == first["since"] and again["asked_at"] == new.format_iso(clock), again
    release_lock("a", verb="release")
    release_lock("b")
    assert waits() == []


@test
def reasons():
    loaded(x=16, y=8)
    emu("a", 5554)
    emu("b", 5554, code=3)
    assert (wait("b")["reason"], names(wait("b")["blocked_by"]), what(wait("b")["resource"])) == ("device", ["a"], "emulator-5554")
    emu("a", 5556)
    emu("c")
    emu("d", code=3)
    assert (wait("d")["reason"], names(wait("d")["blocked_by"])) == ("full", ["a", "c"]), wait("d")
    db("a", 50)
    db("e", 40, code=3)
    assert (wait("e")["reason"], names(wait("e")["blocked_by"]), wait("e")["resource"]["need_bytes"]) == ("space", ["a"], 40 * GIB)
    disk(75)
    db("f", 20, code=3)
    assert names(wait("f")["blocked_by"]) == ["a"], "its files may be those of its database"
    db("a", 1)
    db("f", 20, code=3)
    assert wait("f")["blocked_by"] == [], "the disk is full of files that nobody has a lease for"
    use("x", "g")
    use("t", "h", 20, code=3)
    assert (wait("h")["reason"], names(wait("h")["blocked_by"])) == ("no-room", ["g"]), wait("h")
    use("t", "i", 12, code=3)
    assert (wait("i")["reason"], wait("i")["blocked_by"]) == ("no-room", []), "it fits once y is unloaded"
    use("s", "j", 2)
    use("s", "k", 2, code=3)
    assert (wait("k")["reason"], names(wait("k")["blocked_by"])) == ("loading", ["j"]), wait("k")
    change("x", "l", ttl=30, code=3)
    assert (wait("l")["reason"], names(wait("l")["blocked_by"])) == ("in-use", ["g"]), wait("l")
    assert wait("l")["expires_at"] == next(c["expires_at"] for c in gate("gpu", "status")["claims"] if c["owner"] == "l")
    use("x", "m", code=3)
    assert (wait("m")["reason"], names(wait("m")["blocked_by"])) == ("change", ["l"]), wait("m")
    change("x", "n", code=3)
    assert (wait("n")["reason"], names(wait("n")["blocked_by"])) == ("in-use", ["g", "l"]), wait("n")


@test
def cycle_lease_gpu():
    loaded(x=16)
    release_lock("a")
    use("x", "b")
    change("x", "a", code=3)
    later(1)
    told = release_lock("b", code=4)
    assert circle(told) == (["b repo-release", "a change x"], ["use x"]), told
    for text in ("a waits for", "epic-gate gpu release", "--target x", "--owner b", "inish or release",
                 "in this order: emulators, heavy-tmp-db, GPU workloads by card and then name, repo-migration, repo-release"):
        assert text in told["error"], told["error"]
    assert "later" not in told["error"], told["error"]
    stored = wait("b")
    assert (stored["state"], stored["reason"], stored["deadlock"]) == ("deadlock", "full", told["deadlock"]), stored
    assert wait("a")["state"] == "waiting"
    later(1)
    assert release_lock("b", code=4)["deadlock"] == told["deadlock"], "the same answer until it releases"
    free("x", "b")
    after = wait("b")
    assert (after["state"], after["deadlock"], after["since"]) == ("waiting", None, stored["since"]), after
    assert change("x", "a")["claim"]["state"] == "held"
    assert waits("a") == []
    release_lock("b", code=3)
    free("x", "a")
    release_lock("a", verb="release")
    release_lock("b")
    assert waits() == [] and claims() == []


@test
def cycle_gpu_lease():
    """The same one, closed by the GPU request."""
    loaded(x=16)
    release_lock("a")
    use("x", "b")
    release_lock("b", code=3)
    told = change("x", "a", code=4)
    assert circle(told) == (["a change x", "b repo-release"], ["repo-release"]), told
    assert "epic-gate lease release repo-release --scope example/app" in told["error"], told["error"]
    assert claims() == ["b use x"], "a pending change would keep others out"
    use("x", "c")
    release_lock("a", verb="release")
    release_lock("b")
    free("x", "b")
    free("x", "c")
    assert change("x", "a")["claim"]["state"] == "held"


@test
def cycle_two_workloads():
    loaded(x=10, y=10)
    use("x", "a")
    use("y", "b")
    change("y", "a", code=3)
    told = change("x", "b", code=4)
    assert circle(told) == (["b change x", "a change y"], ["use y"]), told
    assert claims() == ["a change y pending", "a use x", "b use y"], claims()
    free("y", "b")
    change("y", "a")
    free("y", "a")
    change("x", "b", code=3)
    free("x", "a")
    change("x", "b")
    assert waits() == []


@test
def cycle_same_workload():
    loaded(x=10)
    use("x", "a")
    use("x", "b")
    change("x", "a", code=3)
    told = change("x", "b", code=4)
    assert circle(told) == (["b change x", "a change x"], ["use x"]), told
    free("x", "b")
    assert waits("b") == [], "it let go of the workload that it waited for"
    assert change("x", "a")["claim"]["state"] == "held"
    change("x", "b", code=3)
    free("x", "a")
    change("x", "b")


@test
def cycle_three():
    loaded(x=10)
    release_lock("a")
    migration("b")
    use("x", "c")
    migration("a", code=3)
    change("x", "b", code=3)
    told = release_lock("c", code=4)
    assert circle(told) == (["c repo-release", "a repo-migration", "b change x"], ["use x"]), told
    free("x", "c")
    change("x", "b")
    free("x", "b")
    migration("b", verb="release")
    migration("a")
    migration("a", verb="release")
    release_lock("a", verb="release")
    release_lock("c")
    assert waits() == []


@test
def cycle_memory():
    loaded(x=16, y=12)
    use("x", "a")
    use("y", "b")
    use("t", "a", 10, code=3)
    told = use("u", "b", 10, code=4)
    assert circle(told) == (["b use u", "a use t"], ["use y"]), told
    assert told["free_bytes"] == 4 * GIB, told
    free("y", "b")
    loaded(x=16)
    use("t", "a", 10)


@test
def cycle_memory_with_a_busy_third():
    loaded(x=10, y=10, z=10)
    for name, owner in (("x", "a"), ("y", "b"), ("z", "c")):
        use(name, owner)
    use("t", "a", 10, code=3)
    use("u", "b", 10, code=3)
    told = change("x", "c", code=4)
    assert circle(told) == (["c change x", "a use t"], ["use z"]), told
    free("z", "c")
    loaded(x=10, y=10)
    use("t", "a", 10)


@test
def cycle_space():
    db("a", 30)
    db("b", 30)
    disk(60)  # both are filled, which counts twice
    db("a", 40, code=3)
    told = db("b", 40, code=4)
    assert circle(told) == (["b heavy-tmp-db", "a heavy-tmp-db"], ["heavy-tmp-db"]), told
    db("b", verb="release")
    disk(30)
    assert db("a", 40)["renewed"]


@test
def own_memory():
    loaded(x=20)
    use("x", "a")
    use("t", "a", 20, code=3)
    assert wait("a")["blocked_by"] == [], wait("a")
    change("x", "a")
    loaded()
    use("t", "a", 20)


@test
def own_emulators():
    for device in (5554, 5556, 5558):
        emu("a", device)
    told = emu("a", 5560, code=4)
    assert circle(told) == (["a emulator-5560"], ["emulator-5554", "emulator-5556", "emulator-5558"]), told
    assert "capacity 3" in told["error"] and "--device emulator-5554" in told["error"], told["error"]
    emu("a", 5554, verb="release")
    emu("a", 5560)
    assert waits() == []


@test
def busy_holder():
    """Chains that end at somebody who can go on are no deadlock."""
    loaded(x=10)
    release_lock("a")
    use("x", "b")
    change("x", "a", code=3)
    release_lock("c", code=3)
    migration("b")
    migration("c", code=3)
    assert {w["state"] for w in waits()} == {"waiting"}


@test
def circle_of_others():
    """Two others wait for each other. That is not for d to solve."""
    loaded(x=10)
    release_lock("a")
    use("x", "b")
    change("x", "a", code=3)
    release_lock("b", code=4)
    path = new.wait_path(new.ask_of_wait(wait("b")))  # as if both had asked when it was no circle yet
    Path(path).write_text(json.dumps({**wait("b"), "state": "waiting", "deadlock": None}))
    migration("b")
    migration("d", code=3)
    change("x", "a", code=4)


@test
def one_slot_busy():
    release_lock("a")
    for owner in ("a", "b", "c"):
        emu(owner)
    release_lock("b", code=3)
    emu("a", 5560)  # names the one that it has
    emu("a", 5562, code=3)
    assert names(wait("a")["blocked_by"]) == ["a", "b", "c"], wait("a")
    told = release_lock("c", code=4)
    assert circle(told) == (["c repo-release", "a emulator-5562"], ["emulators"]), told


@test
def pool_slot_busy():
    path = root / "pool_slot_busy/emu-pool/leases/slot-1.lock/lease.json"
    path.parent.mkdir(parents=True)
    doc = json.loads((fixtures / "emu-pool/leases/slot-1.lock/lease.json").read_text())
    path.write_text(json.dumps({**doc, "lastHeartbeatAt": "2099-01-01T00:00:00.000Z", "worktree": "/srv/a"}))
    emu("a", 5556)
    emu("a", 5558)
    emu("a", 5560, code=3)
    emu("a", 5554, code=3)
    assert names(wait("a")["blocked_by"]) == ["a"], "that of emu-pool, which has the same name"


@test
def directory_without_a_lease():
    (state / "agent-world/leases/emulators__0.lock").mkdir(parents=True)
    emu("a", 5554)
    emu("a", 5556)
    emu("a", 5558, code=3)


@test
def slot_taken_by_something_else():
    folder = state / "agent-world/leases"
    folder.mkdir(parents=True)
    (folder / "repo-release__example%2Fapp__0.lock").write_text("")
    assert "no free slot for repo-release:example/app (capacity 1)" in release_lock("a", code=3)["error"]
    assert (wait("a")["reason"], wait("a")["blocked_by"]) == ("full", [])


@test
def wait_expires():
    loaded(x=10)
    release_lock("a")
    use("x", "b")
    change("x", "a", ttl=5, code=3)
    later(6)
    release_lock("b", code=3)
    first = wait("b")
    later(11)
    assert waits() == []
    release_lock("b", code=3)
    assert wait("b")["since"] == new.format_iso(clock) > first["since"]
    later(11)
    folder = state / "agent-world/waits"
    (folder / "broken.json").write_text("{")
    assert gate("lease", "reap", "--dry-run")["waits_reaped"] and len(list(folder.iterdir())) == 3
    assert len(gate("lease", "reap")["waits_reaped"]) == 2
    assert [p.name for p in folder.iterdir()] == ["broken.json"], "it may be written right now"
    os.utime(folder / "broken.json", (time.time() - 90,) * 2)
    assert gate("lease", "reap")["waits_reaped"] == ["broken.json"]


@test
def old_pending():
    """A pending claim of the version without waits."""
    loaded(x=10)
    release_lock("a")
    use("x", "b")
    change("x", "a", code=3)
    for path in (state / "agent-world/waits").iterdir():
        path.unlink()
    asked = new.format_iso(clock)
    assert circle(release_lock("b", code=4)) == (["b repo-release", "a change x"], ["use x"])
    later(2)
    change("x", "a", code=3)
    assert wait("a")["since"] == asked, wait("a")


@test
def victim_not_twice():
    loaded(x=10)
    release_lock("a")
    use("x", "b")
    change("x", "a", code=3)
    release_lock("b", code=4)
    later(2)
    change("x", "a", code=3)
    migration("b")
    migration("a", code=3)
    assert wait("b")["state"] == "deadlock"


@test
def turn_slot():
    release_lock("a")
    release_lock("b", code=3)
    later(1)
    release_lock("c", code=3)
    release_lock("a", verb="release")
    turned_away(release_lock("c", code=3), "c", "b")
    turned_away(release_lock("d", code=3), "d", "b")
    assert release_lock("b")["renewed"] is False
    later(5)
    assert release_lock("b")["renewed"], "a renewal needs no turn"
    release_lock("c", code=3)
    release_lock("d", code=3)
    release_lock("b", verb="release")
    later(6)
    release_lock("d", code=3)
    later(5)
    release_lock("d")  # c stopped asking
    release_lock("x", WEB)


@test
def turn_one_of_two():
    for owner in ("a", "b", "c"):
        emu(owner)
    emu("d", code=3)
    emu("a", verb="release")
    emu("b", verb="release")
    emu("e")
    turned_away(emu("f", code=3), "f", "d")
    emu("d")


@test
def turn_device():
    emu("a", 5554)
    emu("b", 5554, code=3)
    emu("c", 5556)
    emu("d", 5558)
    assert waits("d") == [], "no slot is kept for one that waits for a device in use"
    emu("d", verb="release")
    emu("a", verb="release")
    turned_away(emu("e", 5554, code=3), "e", "b")
    emu("e", 5560)
    turned_away(emu("f", code=3), "f", "b")
    assert emu("b", 5554)["renewed"] is False


@test
def turn_space():
    db("a", 70)
    db("b", 20, code=3)
    db("c", 2)
    for _ in range(2):
        later(8)
        db("b", 20, code=3)
    data = db("d", 2, code=3)
    turned_away(data, "d", "b")
    assert (data["need_bytes"], data["reserved_bytes"], data["limit_bytes"]) == (2 * GIB, 72 * GIB, 80 * GIB), data
    assert db("c")["renewed"] and waits("c") == []
    db("a", verb="release")
    db("d", 2)  # there is room for both
    db("b", 20)
    # Files that nobody has a lease for: nobody knows when they go.
    disk(78)
    db("f", 20, code=3)
    for _ in range(2):
        later(8)
        db("f", 20, code=3)
    db("b", verb="release")
    db("c", verb="release")
    db("d", verb="release")
    db("e", 1)


@test
def turn_memory():
    loaded(x=26)
    use("x", "a")
    use("t", "b", 10, code=3)
    use("u", "c", 2)
    for _ in range(2):
        later(8)
        use("t", "b", 10, code=3)
    turned_away(use("v", "d", 2, code=3), "d", "b")
    use("x", "d")  # what is loaded already takes no room
    free("x", "a")
    free("x", "d")
    loaded(x=10)
    use("v", "d", 2)
    use("t", "b", 10)


@test
def turn_circle():
    """One that could not take its turn while the caller waits does not get it."""
    release_lock("a")
    migration("x")
    migration("p", code=3)
    release_lock("p", code=3)
    migration("x", verb="release")
    later(1)
    migration("a")
    migration("a", verb="release")
    release_lock("a", verb="release")
    migration("p")
    release_lock("p")


@test
def turn_circle_over_a_turn():
    release_lock("a")
    migration("x")
    migration("x", WEB)
    migration("q", WEB, code=3)
    release_lock("q", code=3)
    later(1)
    migration("p", WEB, code=3)
    migration("p", code=3)
    migration("x", verb="release")
    migration("x", WEB, verb="release")
    later(1)
    migration("p", WEB, code=3)
    assert sorted(w["reason"] for w in waits("p")) == ["full", "turn"], waits("p")
    migration("a")  # p waits for q, and q for a


@test
def turn_program():
    loaded(x=10)
    change("x", "a")
    use("x", "b", code=3)
    later(1)
    change("x", "c", code=3)
    later(1)
    change("x", "d", code=3)
    use("x", "e", code=3)
    free("x", "a")
    turned_away(change("x", "c", code=3), "c", "b")
    turned_away(change("x", "d", code=3), "d", "b", "c")
    assert claims() == [], "it would keep b out"
    use("x", "b")
    change("x", "d", code=3)
    assert claims() == ["b use x"], "d is behind c"
    turned_away(use("x", "e", code=3), "e", "c")  # d is behind c
    change("x", "c", code=3)
    assert claims() == ["b use x", "c change x pending"]
    free("x", "b")
    change("x", "c")
    free("x", "c")
    change("x", "d")
    free("x", "d")
    use("x", "e")


@test
def turn_before_a_pending_change():
    loaded(x=10, y=18)
    use("x", "a")
    use("y", "a")
    use("x", "b", 15, code=3)
    later(1)
    change("x", "c", code=3)
    later(1)
    use("x", "d", code=3)
    assert claims() == ["a use x", "a use y", "c change x pending"], claims()
    free("y", "a")
    loaded(x=10)
    free("x", "a")
    turned_away(change("x", "c", code=3), "c", "b")
    assert claims() == ["c change x pending"], "it still keeps others out"
    assert use("x", "b", 15)["change"]["owner"] == "c"
    use("x", "d", code=3)
    change("x", "c", code=3)
    free("x", "b")
    change("x", "c")


@test
def two_cards_turn():
    both = [(D, 4101, "x", 8), (E, 4101, "x", 8)]
    loaded(*both)
    change("x", "a")
    change("x", "b", pool=E, code=3)
    free("x", "a")
    turned_away(use("x", "c", code=3), "c", "b")
    loaded((D, 4101, "x", 8), (E, 4102, "x", 8))
    use("x", "c")  # those are two programs


@test
def no_room_flow():
    loaded(x=16, y=12)
    use("y", "b")
    use("u", "c", 20, code=3)  # asked first
    later(1)
    use("t", "a", 10, code=3)
    change("y", "a", ttl=40, code=3)
    free("y", "b")
    held = change("y", "a", ttl=40)
    assert (held["claim"]["state"], held["renewed"]) == ("held", False), held
    turned_away(use("v", "d", 3, code=3), "d", "a")
    loaded(x=16)
    later(30)  # longer than a wait lives without a change
    turned_away(use("v", "d", 7, code=3), "d", "a")
    use("v", "d", 6)
    use("t", "a", 10)
    assert waits("a") == []
    assert change("y", "a")["renewed"] is True


@test
def renewal_keeps_wait():
    loaded(x=10)
    emu("z", 5554)
    emu("a", 5556)
    emu("a", 5554, code=3)
    assert emu("a", 5556)["renewed"] and what(wait("a")["resource"]) == "emulator-5554"
    emu("z", verb="release")
    emu("a", 5554)
    assert waits() == []
    db("z", 60)
    db("b", 10)
    db("b", 30, code=3)
    assert db("b")["renewed"] and wait("b")["reason"] == "space"
    db("z", verb="release")
    db("b", 30)
    assert waits() == []
    use("x", "c")
    use("x", "d")
    change("x", "c", code=3)
    assert use("x", "c")["renewed"] and wait("c")["reason"] == "in-use"
    db("z", 35)
    db("e", 40, code=3)
    db("e", 10)
    assert waits("e") == [], "it took a smaller one instead"


@test
def give_up():
    loaded(x=30)
    release_lock("a")
    release_lock("b", code=3)
    assert release_lock("b", verb="release")["lease"] is None and waits() == []
    release_lock("b", verb="release", code=1)
    use("x", "a")
    use("x", "b")
    change("x", "b", code=3)
    use("t", "b", 10, code=3)
    assert len(free("x", "b")["released"]) == 2 and what(wait("b")["resource"]) == "use t"
    assert free("t", "b")["released"] == [] and waits() == []
    free("t", "b", code=1)
    emu("a", 5554)
    emu("a", 5556)
    emu("b", 5554, code=3)
    emu("b", 5556, verb="release", code=1)
    assert emu("b", 5554, verb="release")["lease"] is None and waits() == []
    emu("c")
    emu("b", code=3)
    emu("b", verb="release")
    assert waits() == []
    db("a", 50)
    db("b", 10)
    db("b", 40, code=3)
    assert db("b", verb="release")["lease"]["need_bytes"] == 10 * GIB and wait("b")["resource"]["need_bytes"] == 40 * GIB
    db("b", verb="release")
    assert waits() == []


@test
def hold_limit():
    loaded(x=10)
    migration("z")
    release_lock("a")
    db("a", 1)
    use("x", "a")
    migration("a", code=3)

    def minutes(count):
        for _ in range(count // 5):
            later(5)
            migration("a", code=3)
            release_lock("c", code=3)

    minutes(55)
    assert release_lock("a")["renewed"]
    use("x", "a")
    minutes(10)
    told = release_lock("a", code=4)
    assert told["deadlock"] is None and "repo-migration" in told["error"], told
    assert db("a")["renewed"] and use("x", "a")["renewed"], "nobody waits for these"
    change("x", "d", code=3)
    use("x", "a", code=4)
    minutes(60)
    db("a", code=4)
    assert len(gate("lease", "list")["leases"]) == 3, "what it holds stays"
    migration("a", verb="release")
    assert release_lock("a")["renewed"] and db("a")["renewed"]


@test
def identity():
    loaded(x=10)
    epic = ("--epic", "example-app-42")
    for owner, more, warns in (("child:43", epic, False), ("coordinator", epic, False), ("thread-1", (), False),
                               ("child:43", (), True), ("coordinator", (), True), ("thread-1", epic, True)):
        commands = [("lease", "acquire", "heavy-tmp-db", "--need", "1GiB")]
        commands += [("gpu", verb, "--pool", D, "--target", "x", *rest) for verb, rest in (
            ("use", ()), ("change", ("--reason", "wedged", "--note", "x")))]
        for command in commands:
            data = gate(*command, "--owner", owner, *more)
            assert bool(data.get("warnings")) is warns, (command, owner, more, data.get("warnings"))
        gate("gpu", "release", "--pool", D, "--target", "x", "--owner", owner, *more)
    release_lock("a")
    assert len(release_lock("coordinator", code=3)["warnings"]) == 1


@test
def release_does_not_measure():
    seen = host / "seen"
    script = host / "nvidia-smi"
    script.write_text(script.read_text().replace("set -eu", f"set -eu\ntouch '{seen}'"))
    loaded(x=30)
    release_lock("a")
    release_lock("b", code=3)
    release_lock("a", verb="release")
    release_lock("b")
    assert not seen.exists()
    use("x", "b")
    change("x", "c", code=3)
    seen.unlink()
    release_lock("c", code=3)
    assert not seen.exists(), "who uses what is known without"
    use("t", "d", 10, code=3)
    seen.unlink()
    release_lock("b")
    release_lock("d", WEB)
    release_lock("d", WEB, verb="release")
    assert not seen.exists()
    release_lock("d", code=3)
    assert seen.exists()


@test
def card_that_is_not_measured():
    """A lease command decides about a wait for a card that it did not measure and nobody claims then."""
    loaded(x=10)
    change("x", "a")
    use("x", "b", 12, code=3)
    release_lock("c")
    release_lock("b", code=3)
    release_lock("c", verb="release")
    release_lock("b")


@test
def hanging_measurement():
    loaded(x=30)
    use("x", "a")
    use("t", "b", 10, code=3)
    release_lock("b")
    (host / "nvidia-smi").write_text("#!/bin/sh\nexec sleep 20\n")
    new.NVIDIA_SMI_TIMEOUT_S = 0.3
    try:
        release_lock("a", code=3)  # b cannot be measured, so it can go on
    finally:
        new.NVIDIA_SMI_TIMEOUT_S = 5.0


@test
def one_answer_at_a_time():
    """Everybody closes the same circle at once: exactly one is told to release."""
    loaded(x=10)
    release_lock("a")
    use("x", "b")
    workers = []
    for ask in (lambda: change("x", "a"), lambda: release_lock("b")):
        pid = os.fork()
        if pid == 0:
            try:
                ask()
            except AssertionError as exc:
                os._exit(int(str(exc).split(": exit ")[1].split(",")[0]))
            os._exit(0)
        workers.append(pid)
    codes = sorted(os.WEXITSTATUS(os.waitpid(pid, 0)[1]) for pid in workers)
    assert codes == [3, 4], codes


@test
def old_and_new():
    if old is None:
        print("skip: old_and_new, the old version is not in this clone")
        return
    loaded(x=10)
    release_lock("a", by=old)
    use("x", "b")
    change("x", "a", by=old, code=3)
    assert circle(release_lock("b", code=4)) == (["b repo-release", "a change x"], ["use x"])
    release_lock("b", by=old, code=3)
    assert gate("lease", "list", by=old)["leases"] == gate("lease", "list")["leases"]
    assert gate("gpu", "status", by=old)["claims"] == gate("gpu", "status")["claims"]
    gate("lease", "reap", by=old)
    assert wait("b")["state"] == "deadlock"
    # Each renews and releases what the other wrote.
    assert release_lock("a")["renewed"] and release_lock("a", by=old)["renewed"]
    free("x", "b", by=old)
    assert change("x", "a")["claim"]["state"] == "held"
    assert change("x", "a", by=old)["renewed"] and use("x", "c", by=old, code=3)["change"]["owner"] == "a"
    free("x", "a", by=old)
    release_lock("a", verb="release", by=old)
    # The old version grants what a wait is for, and knows nothing of its place in the line.
    release_lock("y", WEB)
    release_lock("b", WEB, code=3)
    release_lock("y", WEB, verb="release", by=old)
    release_lock("b", WEB, by=old)
    release_lock("c", WEB, code=3)
    assert release_lock("b", WEB)["renewed"] and wait("b")["state"] == "deadlock", "only the other one is left"
    release_lock("b", WEB, verb="release", by=old)
    release_lock("c", WEB)
    emu("a", 5554)
    db("a", 3)
    assert emu("a", 5554, by=old)["renewed"] and db("a", by=old)["lease"]["need_bytes"] == 3 * GIB
    # A circle that the old version closed is found at the next request.
    loaded(x=10, y=10)
    use("x", "p")
    use("y", "q")
    change("y", "p", code=3)
    change("x", "q", by=old, code=3)
    assert circle(change("y", "p", code=4)) == (["p change y", "q change x"], ["use x"])


def as_waiting(owner):
    """As if an agent had asked when it closed no circle yet."""
    doc = wait(owner)
    Path(new.wait_path(new.ask_of_wait(doc))).write_text(json.dumps({**doc, "state": "waiting", "deadlock": None}))


def minutes_left(found):
    """How long a wait lives after it was asked for last."""
    asked, ends = (new.parse_iso_strict(found[key]) for key in ("asked_at", "expires_at"))
    return (ends - asked).total_seconds() / 60


@test
def change_held_on_the_other_card():
    """Who goes before a pending change on one card does not go before a held one on the other."""
    loaded((D, 4101, "x", 8), (D, 4103, "y", 10), (E, 4102, "x", 8))
    change("x", "h", pool=E)
    use("x", "u")
    use("x", "o", 30, code=3)
    change("x", "p", code=3)
    loaded((D, 4101, "x", 8), (E, 4101, "x", 8))  # now it is one program
    assert use("x", "o", 30, code=3)["change"]["owner"] == "h"
    assert (wait("o")["reason"], names(wait("o")["blocked_by"])) == ("change", ["h"]), wait("o")


@test
def loaded_since_the_claim():
    """Who has loaded a workload does not count as loading it, whatever the reason of a wait says."""
    loaded(x=10)
    release_lock("a")
    change("x", "b")
    use("x", "a", code=3)
    free("x", "b")
    loaded()
    use("x", "c", 10)
    loaded(x=10)
    release_lock("c", code=3)


@test
def turn_behind_one_that_gave_up():
    migration("t")
    migration("a", code=3)
    migration("t", verb="release")
    turned_away(migration("b", code=3), "b", "a")
    release_lock("c")
    migration("a", verb="release")
    release_lock("a", code=3)
    turned_away(migration("c", code=3), "c", "b")


@test
def turn_after_one_that_came_back():
    """A was before B, and waits behind B now. That is a line and no circle."""
    migration("t")
    migration("a", code=3)
    migration("t", verb="release")
    turned_away(migration("b", code=3), "b", "a")
    migration("a")
    migration("a", verb="release")
    turned_away(migration("a", code=3), "a", "b")
    assert migration("c", code=3)["error"].count("b asked before") == 1
    migration("b")


@test
def no_turn_for_what_is_never_granted():
    loaded(x=10)
    change("x", "b")
    use("x", "a", 40, code=3)  # larger than the card
    free("x", "b")
    change("x", "c")


@test
def no_turn_for_an_unclear_emulator():
    """A wait without a device of an agent that has two by now, as the version before leaves it."""
    for owner in ("x", "y", "z"):
        emu(owner)
    emu("b", code=3)
    doc = wait("b")
    for owner in ("x", "y", "z"):
        emu(owner, verb="release")
    emu("b", 5554)
    emu("b", 5556)
    Path(new.wait_path(new.ask_of_wait(doc))).write_text(json.dumps(doc))
    emu("c")


@test
def wait_ends_with_its_change():
    loaded(x=26, y=4)
    use("x", "b")
    use("t", "a", 10, code=3)
    change("y", "a")
    assert minutes_left(wait("a")) > 55, wait("a")
    free("y", "a")
    assert minutes_left(wait("a")) == 10, wait("a")
    later(15)
    use("v", "d", 2)


@test
def wait_ends_with_its_removed_change():
    loaded(x=26, y=4)
    release_lock("a")
    use("x", "b")
    use("y", "b")
    use("t", "a", 10, code=3)
    change("y", "a", code=3)
    release_lock("b", code=4)
    as_waiting("b")
    assert all(minutes_left(w) > 55 for w in waits("a")), waits("a")
    change("y", "a", code=4)
    assert [minutes_left(w) for w in waits("a")] == [10, 10], waits("a")


@test
def only_no_room_lives_with_a_change():
    loaded(x=10, y=10)
    change("x", "b")
    use("x", "a", 12, code=3)
    change("y", "a")
    assert (wait("a")["reason"], minutes_left(wait("a"))) == ("change", 10), wait("a")
    use("x", "a", 12, code=3)
    assert minutes_left(wait("a")) == 10, wait("a")


@test
def unknown_field_in_a_wait():
    release_lock("a")
    release_lock("b", code=3)
    doc = wait("b")
    path = Path(new.wait_path(new.ask_of_wait(doc)))
    path.write_text(json.dumps({**doc, "resource": {**doc["resource"], "pool": None}}))
    release_lock("c", code=3)
    release_lock("a", verb="release")
    turned_away(release_lock("c", code=3), "c", "b")
    release_lock("b")
    assert waits("b") == []


@test
def unknown_field_in_a_claim():
    loaded(x=10)
    use("x", "a")
    change("x", "b", code=3)
    path = Path(new.gpu_claim_path(next(c for c in gate("gpu", "status")["claims"] if c["type"] == "change")))
    path.write_text(json.dumps({**json.loads(path.read_text()), "kind": "lease"}))
    release_lock("c")
    release_lock("d", code=3)
    use("x", "a")
    free("x", "a")
    change("x", "b")


@test
def nested_too_deep():
    deep = "[" * 200_000 + "]" * 200_000
    try:
        json.loads(deep)
    except RecursionError:
        pass
    else:
        raise AssertionError("this is not deep enough for this version of Python")
    paths = [state / "agent-world" / name for name in
             ("waits/deep.json", "gpu/deep.json", "leases/emulators__0.lock/lease.json")]
    for path in paths:
        path.parent.mkdir(parents=True)
        path.write_text(deep)
        os.utime(path, (time.time() - 90,) * 2)
        os.utime(path.parent, (time.time() - 90,) * 2)
    release_lock("a")
    assert waits() == []
    data = gate("lease", "reap")
    assert [len(data[key]) for key in ("reaped", "gpu_reaped", "waits_reaped")] == [1, 1, 1], data


@test
def circle_of_the_other_holders():
    """An own emulator in the way is no deadlock while others hold the other slots."""
    for owner in ("a", "p", "q"):
        emu(owner)
    release_lock("p")
    migration("q")
    migration("p", code=3)
    release_lock("q", code=4)
    as_waiting("q")
    emu("a", 5560)  # names the one that it has
    emu("a", 5562, code=3)


@test
def hold_limit_way_out():
    """The offer to stop waiting never releases what runs."""
    loaded(x=10)
    db("z", 50)
    db("a", 10)
    migration("z")
    for owner in ("x", "y", "w"):
        emu(owner)
    release_lock("e")
    release_lock("m", WEB)
    for turn in range(26):
        if turn < 24:  # from then on it is too long
            use("x", "g")
        use("x", "z")
        change("x", "g", code=3)
        db("a", 40, code=3)
        emu("e", code=3)
        migration("m", code=3)
        later(5)
    for told in (db("a", code=4), release_lock("e", code=4)):
        assert "stop waiting" not in told["error"], told["error"]
        assert ". Or do not ask" in told["error"] and "ends by itself in 5 minutes" in told["error"], told["error"]
    told = use("x", "g", code=4)["error"]  # the claim ends before the wait does
    assert told.endswith("--target x --owner g`") and "ends by itself" not in told, told
    told = release_lock("m", WEB, code=4)["error"]
    assert "stop waiting" in told and "epic-gate lease release repo-migration" in told, told


only = os.environ.get("EG_ONLY", "").split()
failed = []
for function in tests:
    if only and function.__name__ not in only:
        continue
    setup(function.__name__)
    try:
        function()
    except Exception as exc:
        line = traceback.extract_tb(exc.__traceback__)
        where = next(f.lineno for f in line if f.name == function.__name__)
        failed.append(f"{function.__name__} (line {where}): {exc!r:.700}")
print(f"{len(tests)} cases, {len(failed)} failed", *failed, sep="\n  ")
sys.exit(bool(failed))
PY
pass "17: waits, deadlocks of two and three agents, turns, limits, and the version before"

printf 'all epic-gate tests passed (%d passed, 0 failed)\n' "$passed"
