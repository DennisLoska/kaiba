#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOGO="${ROOT_DIR}/docs/assets/logo.svg"
FAVICON="${ROOT_DIR}/favicon.svg"
README="${ROOT_DIR}/README.md"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

check_svg() {
  local path="$1"
  [[ -f "$path" && ! -L "$path" ]] || fail "$path must exist as a regular file (not a symlink)"
  [[ -s "$path" ]] || fail "$path must be non-empty"
  grep -Eq '<svg([[:space:]>]|$)' "$path" || fail "$path must contain an <svg> root element"
  grep -q '</svg>' "$path" || fail "$path must contain a closing </svg> tag"
}

check_svg "$LOGO"
check_svg "$FAVICON"

cmp -s "$LOGO" "$FAVICON" || fail "favicon.svg must be byte-identical to docs/assets/logo.svg"

grep -q 'docs/assets/logo\.svg' "$README" || fail "README.md must display docs/assets/logo.svg"
grep -B1 'docs/assets/logo\.svg' "$README" | grep -q '<p align="center">' ||
  fail "README.md must center the logo"
grep -q '<img src="docs/assets/logo\.svg" alt="Kaiba logo"' "$README" || fail "README.md must name the logo"

# The title is a wordmark: a picture with one file per color scheme, and text for everyone who cannot see it.
for scheme in light dark; do
  wordmark="${ROOT_DIR}/docs/assets/wordmark-${scheme}.svg"
  check_svg "$wordmark"
  grep -q 'aria-label="Kaiba"' "$wordmark" || fail "$wordmark must be labelled Kaiba"
done
title="$(sed -n '/<h1 align="center">/,/<\/h1>/p' "$README")"
[[ -n "$title" ]] || fail "README.md must center the title"
grep -q '<source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark\.svg">' <<<"$title" ||
  fail "README.md must show the dark wordmark in dark mode"
grep -q '<img src="docs/assets/wordmark-light\.svg" alt="Kaiba"' <<<"$title" ||
  fail "README.md must show the light wordmark, with alt text"

echo "PASS: project icon checks succeeded"
