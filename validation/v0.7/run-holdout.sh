#!/bin/sh
# v0.7 holdout: one repository, baseline / stellar.
# Usage: HOLDOUT_DIR=<dir> [MODEL=<id>] run-holdout.sh <repo> <stage> <repeat> [task-ids]
# Set MODEL for any campaign meant to be compared with another: the CLI default can change.
set -eu
REPO="$1"; STAGE="$2"; REPEAT="$3"; IDS="${4:-}"; MODES="${MODES:-baseline,stellar}"
# This StellarCode checkout (the script lives in validation/<version>/); override with STELLAR_ROOT.
STELLAR_ROOT="${STELLAR_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
# Task sets are private (they describe private repositories) and are not in this repository.
# Set TASKSETS_DIR to the folder that holds them, laid out as validation/ was (<version>/...).
TASKSETS_DIR="${TASKSETS_DIR:?set TASKSETS_DIR to the private task-set folder}"
# The private holdout checkout is machine-specific: set HOLDOUT_DIR.
HOLDOUT="${HOLDOUT_DIR:?set HOLDOUT_DIR to the private holdout checkout (stellar-holdout-v07)}"
WT="$HOLDOUT/$REPO"
TASKS="$TASKSETS_DIR/v0.7/tasksets/$REPO/tasks.json"
STAMP=$(date +%Y%m%d-%H%M%S)
OUT="$STELLAR_ROOT/validation/v0.7/$STAGE/$REPO/claude-$STAMP"
export STELLAR_DATA_DIR="$HOLDOUT/data/$REPO-$STAMP"
export STELLAR_CACHE_DIR="$HOLDOUT/cache/$REPO-$STAMP"
export STELLAR_LOG_DIR="$HOLDOUT/logs/$REPO-$STAMP"
(cd "$(dirname "$TASKS")" && shasum -a 256 -c TASKSET.sha256)
test -z "$(git -C "$WT" status --porcelain | grep -v '^?? .stellar/$' || true)"
test -z "$(git -C "$STELLAR_ROOT" status --porcelain -- src bin package.json)"
mkdir -p "$OUT"
{
  echo "repo=$REPO stage=$STAGE repeat=$REPEAT taskIds=$IDS modes=$MODES"
  echo "repoCommit=$(git -C "$WT" rev-parse HEAD)"
  echo "stellarCommit=$(git -C "$STELLAR_ROOT" rev-parse HEAD)"
  echo "model=${MODEL:-unpinned}"
} > "$OUT/campaign.env"
node "$STELLAR_ROOT/bin/stellar.js" init "$WT" > "$OUT/index.log"
node "$STELLAR_ROOT/bin/stellar.js" sync "$WT" --json >> "$OUT/index.log"
node "$STELLAR_ROOT/bin/stellar.js" benchmark run "$WT" --agent claude --mode "$MODES" --repeat "$REPEAT" \
  ${MODEL:+--model "$MODEL"} ${IDS:+--task-ids "$IDS"} --tasks "$TASKS" --repository "$REPO" --out "$OUT" 2>&1 | tee "$OUT/run.log"
echo "$OUT"
