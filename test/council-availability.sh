#!/usr/bin/env bash
# Regression tests for council availability and reviewer eligibility.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
python3 - "$ROOT" <<'PY'
from pathlib import Path
import re
import sys

root = Path(sys.argv[1])
docs = {
    "root contract": (root / "AGENTS.md").read_text(),
    "council": (root / "skills/council/SKILL.md").read_text(),
    "oneshot": (root / "skills/oneshot/SKILL.md").read_text(),
    "land": (root / "skills/land/SKILL.md").read_text(),
}
docs.update({f"profile {path.stem}": path.read_text()
             for path in sorted((root / "providers").glob("*.md"))})

def require(condition, message):
    if not condition:
        raise AssertionError(message)

def normalized(text):
    return re.sub(r"\s+", " ", text).lower()

# Author history remains useful for attribution, but cannot make a configured
# reviewer ineligible in either council or per-task review routing.
for name, document in docs.items():
    text = normalized(document)
    require(not re.search(r"author[- /a-z]{0,40}exclusions\s+enforced", text),
            f"{name}: author exclusions remain enforced")
    require(not re.search(r"(?:skip|exclude|demote|never|outside|non-author)[^.\n]{0,100}author_models", text),
            f"{name}: author_models still filters reviewer eligibility")
    require(not re.search(r"task-reviewer[^.\n]{0,120}(?:authoring family|author_models)", text),
            f"{name}: per-task reviewer still has an author-family exclusion")

# Quorum is the number of usable configured reviewers, not provider count or
# an audited single-provider mode. A real one-reviewer PASS remains review.
council = normalized(docs["council"])
oneshot = normalized(docs["oneshot"])
require(re.search(r"one (?:available|healthy|eligible) reviewer[^.\n]{0,120}pass", council + " " + oneshot),
        "one available reviewer must be able to satisfy review with a real PASS")
require(not re.search(r"(?:0|zero|unknown) (?:eligible )?providers?[^.\n]{0,80}(?:stop|halt|block)", council + " " + oneshot),
        "provider count must not independently block a review with an available reviewer")

# No available reviewers is explicitly a skipped review, never a fabricated
# PASS; with verification green, the merge contract must handle that state.
all_text = normalized(" ".join(docs.values()))
require(re.search(r"(?:no|zero) (?:available|eligible|healthy) reviewers?[^.\n]{0,100}(?:skip|skipped)", all_text),
        "zero reviewers must be recorded as a skipped review")
require(re.search(r"skip(?:ped)?[^.\n]{0,100}(?:not|never) (?:a )?(?:council )?pass", all_text),
        "a skipped review must not be represented as PASS")
require(re.search(r"(?:skip(?:ped)? review|review skipped)[^.\n]{0,180}(?:green|checks?)[^.\n]{0,120}(?:merge|land)", all_text),
        "merge handling must allow an explicitly skipped review when verification is green")

# A rate limit is an availability event, never a reason to wait or to stop.
# Every document that seats, watches or orchestrates reviewers says so verbatim.
headline = "A rate-limited or exhausted council member NEVER blocks the council."
for path in ("AGENTS.md", "skills/council/SKILL.md", "skills/babysit/SKILL.md", "skills/kaiba/SKILL.md"):
    require(headline in (root / path).read_text(), f"{path}: missing headline invariant: {headline}")

rule = next(line for line in docs["council"].splitlines() if headline in line)
position = -1
for step in ("skip it at once", "use an eligible fallback", "continue with a single reviewer", "or record `SKIPPED`"):
    found = rule.lower().find(step.lower(), position + 1)
    require(found > position, f"council: progression step missing or out of order: {step}")
    position = found
require(re.search(r"record each step in `council_member:` with its reason", rule, re.I),
        "council: each progression step must be recorded in council_member with its reason")
require("nobody waits for a quota reset to finish a review" in rule.lower(),
        "council: must forbid waiting for a quota reset")
require("`SKIPPED` is never PASS" in rule and "FAIL votes and unresolved accepted findings still block" in rule,
        "council: progression must keep SKIPPED, FAIL and accepted-finding gates")

for path in ("AGENTS.md", "skills/babysit/SKILL.md", "skills/kaiba/SKILL.md"):
    line = next(line for line in (root / path).read_text().splitlines() if headline in line)
    require(re.search(r"(?:never|nobody) waits? for a quota reset", line, re.I), f"{path}: must forbid waiting for a quota reset")
PY
