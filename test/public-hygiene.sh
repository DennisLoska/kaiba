#!/usr/bin/env bash
# Keeps private hosts, private paths and emdashes out of this public repo.
# docs/ is not scanned: older specs in it already contain such strings.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCAN_PATHS=(bin contracts kaiba skills agents README.md)
EMDASH="$(printf '\342\200\224')"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Prints "<rule>: <file>:<line>:<match>" for every match that the allow pattern does not cover.
report() {
  local rule="$1" pattern="$2" allowed="$3"
  shift 3
  local matches status=0
  # The matches are cut out first, so an allowed string cannot hide a private one on the same line.
  matches="$(LC_ALL=C grep -HnIoEi -e "$pattern" -- "$@")" || status=$?
  ((status <= 1)) || fail "grep failed while checking for: $rule"
  [[ -n "$matches" ]] || return 0
  if [[ -n "$allowed" ]]; then
    status=0
    matches="$(LC_ALL=C grep -vEi -e "$allowed" <<<"$matches")" || status=$?
    ((status <= 1)) || fail "grep failed while checking for: $rule"
    [[ -n "$matches" ]] || return 0
  fi
  awk -v rule="$rule" '{ print rule ": " $0 }' <<<"$matches"
}

scan() {
  # Tailscale assigns 100.64.0.0/10 and fd7a:115c:a1e0::/48. The ranges themselves name no host.
  # 100.64.0.1 and 100.64.0.2 are the example addresses of this repo.
  report 'Tailscale IPv4 address' \
    '(^|[^0-9.])100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}(/[0-9]+)?' \
    '[^0-9.]100\.64\.0\.(0/10|1|2)$' "$@"
  report 'Tailscale IPv6 address' \
    'fd7a:115c:a1e0:[0-9a-f:]*(/[0-9]+)?' \
    ':fd7a:115c:a1e0::/48$' "$@"
  report 'tailnet hostname' \
    '([a-z0-9_-]+\.)+ts\.net' \
    '[:.]example\.ts\.net$' "$@"
  report 'home directory of a user' \
    '/home/[a-z0-9_][a-z0-9._-]*' \
    ':/home/(user|example)$' "$@"
  report 'emdash (U+2014)' "$EMDASH" '' "$@"
}

# The check must find what it is for, and nothing else, before its result means anything.
self_test() {
  local dir found clean
  local expected="1 2 3 4 5 6 7 8 9 10 11 12 "
  dir="$(mktemp -d)"
  cat >"$dir/bad" <<EOF
host=100.64.1.2
100.127.255.254
net 100.64.0.0/10 and 100.100.1.1
[FD7A:115C:A1E0::1]
https://box.tail0000.ts.net/ next to box.example.ts.net
notexample.ts.net
/home/alice/work
file:///home/bob
one ${EMDASH} two
100.64.0.3
100.64.0.12
100.64.0.1/24
EOF
  cat >"$dir/good" <<'EOF'
100.63.1.1 100.128.0.1 1100.64.1.1 10.100.64.1 100.64.0.0/10
"100.64.0.1" for=100.64.0.2
fd7a:115c:a1e0::/48
box.example.ts.net example.ts.net <tailnet>.ts.net *.ts.net
/home/<user>/work /home/$USER /home/user/work ~/work
a hyphen - and an en dash –
EOF
  found="$(scan "$dir/bad" | sed -E 's/^.*\/bad:([0-9]+):.*$/\1/' | sort -n | tr '\n' ' ')"
  clean="$(scan "$dir/good")"
  rm "$dir/bad" "$dir/good"
  rmdir "$dir"
  [[ "$found" == "$expected" ]] || fail "self-test: expected lines $expected, found $found"
  [[ -z "$clean" ]] || fail "self-test: allowed strings were reported: $clean"
}

self_test

cd "$ROOT_DIR"
# Untracked files count too, so the check works before a commit. Ignored files do not. With -z, git
# prints every name as it is. Without it, "café.md" would come out quoted and look like a missing file.
files=()
while IFS= read -r -d '' file; do
  # Skips files that are deleted but not committed yet, and links to directories.
  [[ -f "$file" ]] && files+=("$file")
done < <(git ls-files -z --cached --others --exclude-standard -- "${SCAN_PATHS[@]}")
((${#files[@]} > 0)) || fail "found no files to scan"

violations="$(scan "${files[@]}")"
if [[ -n "$violations" ]]; then
  echo "$violations" >&2
  fail "private or forbidden strings found"
fi

echo "PASS: public hygiene checks succeeded (${#files[@]} files)"
