# v0.9 time to first relevant source: plan (pre-registered before any scoring)

## Question

The MVP hypothesis (`design-pack/docs/00_PRODUCT_VISION.md`) asks StellarCode to cut the time to the first relevant source file by at least 50% without lowering task success. No campaign so far measured it: until BM-6 (`5f8c050`), source that prefetch or the hook delivered before the agent started was put on the agent clock at 0 ms, so `firstRelevantMs` was 0 whenever delivery covered an expected file. After BM-6, `firstRelevantMs` counts only the agent's own reads and is `null` when delivery covered the file, so it cannot answer the question either: it leaves out exactly the runs where StellarCode helps most.

This plan fixes one definition and measures it twice: first on runs already recorded (stage A, no agent cost), then in a new campaign (stage B) that decides the claim.

## Measure

**`T_avail`**: milliseconds from agent process spawn until the model has source of an expected file in its context. For each run:

- Delivered before start (hook or prefetch source covering an expected file): the time of the run's first model event (`firstModelEventMs`). The model sees the delivered source in its first request; this time includes the agent's startup, the hook and one model round trip.
- Otherwise: completion of the first tool call that read an expected file (`firstRelevantMs` as BM-6 defines it).
- Never available (neither delivered nor read): the run's `durationMs`, counted as censored. Censored runs are reported per condition.

The two cases are not symmetric, and on purpose against StellarCode: a delivered run is charged one model round trip that an agent read is not (the model call that processes a read comes after its completion time).

"Expected file" is the task's `expectedFiles`; ranges do not matter, any read of the file counts.

"Delivered before start" is a source read with `deliveredBeforeStart: true`; in rows recorded before BM-6, a read with `via: 'prefetch'` (those rows put it on the agent clock). A `stellar-context` read is the agent's own call to the context tool and counts as a read.

Also reported, not entering the reading:

- `T_read`: the agent's own first read of an expected file (BM-6 `firstRelevantMs`), with the share of runs where it is `null` because delivery covered the file.
- `durationMs`: time to the final answer, the time a user waits.
- Share of runs with an expected file delivered before start (`relevantSourceDelivered`).
- Model turns and tool calls before `T_avail`.

The scorer is a script in `validation/v0.9/` that reads only the recorded rows (`*.jsonl`) and their `diagnostics/`; it is committed before stage A is scored, and the same script scores stage B unchanged.

## Stage A: existing runs (exploratory)

Score these recorded campaigns, which were never read for this measure:

| Campaign | Comparison | Runs |
|---|---|---|
| `v0.7/holdout` | `baseline` vs `stellar` (pull) | 3 repositories, 36 pairs each |
| `v0.7/delivery` | `pull` vs `prefetch` | 4 repositories, 12 tasks each |
| `v0.7/hook` | `pull` vs `hook` | 4 repositories, 24 pairs each |
| `followup/campaign3` | `baseline` vs `hook`, turn 1 only | 2 repositories, 44 pairs |

Before reading: count non-zero exits per condition, confirm the pinned model in the raw events, and use only pairs where both runs completed (`../followup/RESULT3.md`, validity).

Stage A is exploratory: the tasks and runs were seen before for other measures, and its numbers do not make a claim. It decides only whether stage B is worth running: stage B runs if `baseline` vs `hook` in `followup/campaign3` shows a median `T_avail` reduction of at least 25%. Otherwise the result is written up and stage B is not run.

## Stage B: confirmatory campaign

| | |
|---|---|
| Repositories, tasks | the v0.7 holdout set: mac-kvm, serialwrap, vigorplus, motocam, 12 tasks each, frozen task sets (`TASKSET.sha256`, read from `TASKSETS_DIR`) |
| Conditions | `baseline` (no StellarCode), `hook` (the product hook with its shipped defaults) |
| Turns | turn 1 only: the measure is the first relevant source of a new task |
| Repetitions | 3 (`MIN_REPETITIONS`) |
| Runs | 48 tasks × 2 conditions × 3 repetitions = 288 agent invocations |
| Agent model | pinned with `MODEL`, verified in the raw events |
| Runtime | `main` at the commit that adds the scorer and this plan, `src`/`bin`/`package.json` clean |
| Order | seeded per-task order (BM-2), recorded in the manifest |

Wall-clock time depends on provider latency and machine load, so:

- Repositories run one after another, never in parallel, and not alongside another campaign.
- One repository per usage window (72 invocations): a 288-run campaign once hit the 5-hour usage limit and 79 runs ended at once with zero tokens.
- Each pair runs back to back, so both conditions see the same provider load.

Estimated cost: about $130 (v0.7 holdout: about $0.45 per run).

### Measures

Primary: the median `T_avail` per task (over three repetitions) in each condition; the reduction is pooled over the 48 tasks with a paired bootstrap over tasks (95%).

Correctness gate, per repository: answer success and grounded success of `hook` at least those of `baseline`, allowing one run of difference per repository (the v0.7 hook campaign missed by one run on noise).

### Reading fixed now

| Result | Reading |
|---|---|
| Gate met, pooled reduction ≥ 50% and interval lower bound ≥ 40% | The MVP time target is met for the hook |
| Gate met, interval lower bound > 0 | StellarCode reaches relevant source sooner, by the measured amount; the 50% target is not met |
| Gate missed, or interval includes 0 | No time claim |

Reported by repository and by task category, descriptively.

## Validity

A task counts only if all six of its invocations completed (`exitCode` 0, nonzero tokens). Before reading any number: non-zero exits per condition, the model in the raw events, `changedDuringCampaign=false`.

## Limits

- One model, one machine, one network; times are not portable to other setups, only the comparison is.
- `T_avail` for delivered runs includes the hook's run time; a slower index (larger repository) lengthens it.
- Answer keys are one person's reading of the code.
