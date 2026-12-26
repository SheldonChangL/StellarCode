#!/bin/sh
# IMPACT_AGENT_PLAN.md campaign for one repository.
# Usage: REPOS_DIR=<dir> TASKSETS_DIR=<dir> MODEL=<id> [MODES=...] [REPEAT=N] run-impact.sh <repo> <stage> <task-ids>
#        run-impact.sh <repo> index      (rebuild the index only)
set -eu
REPO="$1"; STAGE="$2"; IDS="${3:-}"; MODES="${MODES:-baseline,impact}"; REPEAT="${REPEAT:-1}"
# This StellarCode checkout (the script lives in validation/<version>/); override with STELLAR_ROOT.
STELLAR_ROOT="${STELLAR_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
REPOS="${REPOS_DIR:?set REPOS_DIR to the folder that holds the pinned checkouts}"
WT="$REPOS/$REPO"
export STELLAR_DATA_DIR="$REPOS/.stellar/impact-agent/data" STELLAR_CACHE_DIR="$REPOS/.stellar/impact-agent/cache" STELLAR_LOG_DIR="$REPOS/.stellar/impact-agent/logs"
test -z "$(git -C "$WT" status --porcelain | grep -v '^?? .stellar/$' || true)"
test -z "$(git -C "$STELLAR_ROOT" status --porcelain -- src bin package.json)"
if [ "$STAGE" = index ]; then
  node "$STELLAR_ROOT/bin/stellar.js" init "$WT"
  exec node "$STELLAR_ROOT/bin/stellar.js" sync "$WT" --json
fi
: "${MODEL:?MODEL must be set: the CLI default model can change between campaigns}" "${IDS:?task ids are required}"
# Task sets stay outside this repository until the experiment is over.
TASKS="${TASKSETS_DIR:?set TASKSETS_DIR to the private impact task-set folder}/$REPO/tasks.json"
(cd "$(dirname "$TASKS")" && shasum -a 256 -c TASKSET.sha256)
OUT="$STELLAR_ROOT/validation/v0.9/impact/$STAGE/$REPO/claude-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"
{
  echo "repo=$REPO stage=$STAGE taskIds=$IDS modes=$MODES repeat=$REPEAT model=$MODEL"
  echo "repoCommit=$(git -C "$WT" rev-parse HEAD)"
  echo "stellarCommit=$(git -C "$STELLAR_ROOT" rev-parse HEAD)"
} > "$OUT/campaign.env"
node "$STELLAR_ROOT/bin/stellar.js" benchmark run "$WT" --agent claude --mode "$MODES" --prompt-style list-users --exploratory \
  --model "$MODEL" --repeat "$REPEAT" --task-ids "$IDS" --tasks "$TASKS" --repository "$REPO" --out "$OUT" > "$OUT/run.log" 2>&1 || { tail -5 "$OUT/run.log"; exit 1; }
echo "$OUT"
