#!/usr/bin/env bash
# tools/replay-history.sh — score tools/demand.mjs against upstream's OWN history.
# For each commit we know to have shipped a user-visible defect (later fixed/reverted upstream) we expect a
# finding; for each commit that was correct we expect none. The point is to MEASURE the gate, not to trust it.
#   usage: bash tools/replay-history.sh [repo-path]
set -u
R=${1:-.}; D="$(cd "$(dirname "$0")" && pwd)/demand.mjs"
BUGS="v2.0 v2.1 v2.2 93676ad"
CLEAN="v2.2.1 v2.3 49b217d e45140b 6a5b22d c20fe80 b5baf67"
tp=0; fn=0; fp=0; tn=0
run() { # rev expect-bug(1/0)
  local out verdict
  out=$(node "$D" --repo "$R" "$1" 2>&1) || { echo "  ERROR running demand.mjs on $1"; return 2; }
  verdict=$(printf '%s\n' "$out" | grep -oE "VERDICT: (ERROR|WARN|PASS)" | tail -1 | cut -d' ' -f2)
  local flagged=0; [ "$verdict" = "ERROR" ] && flagged=1
  if [ "$2" = 1 ]; then [ $flagged = 1 ] && { tp=$((tp+1)); echo "  HIT      $1  ($verdict)"; } || { fn=$((fn+1)); echo "  MISSED   $1  ($verdict)"; }
  else                 [ $flagged = 1 ] && { fp=$((fp+1)); echo "  FALSE-POS $1  ($verdict)"; } || { tn=$((tn+1)); echo "  clean ok  $1  ($verdict)"; } fi
}
echo "expected-defect change-sets (upstream later fixed or reverted these):"
for r in $BUGS; do run "$r" 1; done
echo "clean change-sets (fixes and releases that needed no follow-up):"
for r in $CLEAN; do run "$r" 0; done
echo
echo "MEASURED  sensitivity = $tp/$((tp+fn))   specificity = $tn/$((tn+fp))   (ERROR-only counting; WARN is not a finding)"
echo "Baseline for the current tightened claim triggers: sensitivity 0/4, specificity 6/7."
echo "Looser (prose-mention) triggers reach 1/4 sensitivity but 4 false positives on clean commits -"
echo "a gate that cries wolf four times a release is not a usable gate, so the loose mode was dropped."
