# v0.9 time to first relevant source, stage A: result (stage B not run)

Plan: `FIRST_RELEVANT_PLAN.md` (`1ac0e87`). Scorer: `first-relevant.mjs` (`8687233`), committed before any scoring and run unchanged:

```
node validation/v0.9/first-relevant.mjs --base <condition> --cond <condition> <run-dir>...
```

## Validity

- Model: every model event in the raw logs of `v0.7/delivery`, `v0.7/hook` and `followup/campaign3` is `claude-fable-5-2`. `v0.7/holdout` has 2,584 `claude-fable-5-2` events and 11 `claude-opus-5-5` events; the rows of that campaign do not record the model (216 of 288 have none), so the 11 events are not traced to runs here.
- Excluded runs (non-zero exit or no tokens): none, except `v0.7/delivery` (39 `pull`, 40 `prefetch`: the usage-limit failures of that campaign); only pairs where both runs completed are scored.

## Result

`T_avail`, median over tasks of the per-task medians; change from the first condition to the second, 95% interval over tasks:

| Campaign | Comparison | Tasks | Pairs | `T_avail` | Change [95%] | Tasks faster | Runs with delivery |
|---|---|---|---|---|---|---|---|
| `followup/campaign3`, turn 1 | `baseline` → `hook` | 11 | 44 | 3.8s → 4.1s | +6.2% [−18.6%, +44.0%] | 5 of 11 | 12 of 44 |
| `v0.7/holdout` | `baseline` → `stellar` (pull) | 48 | 144 | 4.6s → 5.1s | +10.4% [−3.6%, +31.0%] | 17 of 48 | 0 |
| `v0.7/delivery` | `pull` → `prefetch` | 48 | 104 | 5.4s → 3.8s | −28.7% [−38.2%, −16.4%] | 45 of 48 | 76 of 104 |
| `v0.7/hook` | `pull` → `hook` | 48 | 96 | 5.5s → 4.1s | −24.4% [−31.5%, −17.0%] | 43 of 48 | 70 of 96 |

No run of any condition was censored: every run read or received an expected file.

## Reading (fixed in the plan)

The gate for stage B was a median reduction of at least 25% for `baseline` → `hook` in `followup/campaign3`. It was +6.2% (slower), so **stage B is not run**.

Against an agent without StellarCode, neither the hook nor the context tool reaches relevant source sooner. Against the context tool (`pull`), delivering source before the agent starts saves a quarter of the time. The tool, not the agent, is what delivery is faster than.

## Why the 50% target is out of reach on these tasks (descriptive)

- `baseline` is already fast: a median of 3.8 to 4.6 seconds from spawn to the first expected file. Its first search usually lands on it: of 144 `v0.7/holdout` `baseline` runs, the first expected-file source came from a `Grep` result in 97, `Read` in 41, `Bash` in 6.
- A delivered run cannot be faster than its first model event, which includes agent startup, the hook and one model round trip; `hook` runs reach relevant source at 4.1s median here. A 50% cut of `baseline`'s 3.8 seconds would need 1.9 seconds.
- In `campaign3` the hook attached source in 12 of 44 turn-1 runs (all serialwrap; none in mac-kvm), so most `hook` runs found the file the way `pull` does.

Counting a `Grep` result as reading the file is the plan's definition ("any read of the file counts"). Not counting it (descriptive, not in the reading): `baseline` → `hook` in `campaign3` 4.5s → 4.1s (−9.0%), `baseline` → `stellar` in `v0.7/holdout` 6.8s → 5.1s (−25.7%), `pull` → `hook` −20.8%. Counted that way, `baseline` → `stellar` crosses 25%, but the gated comparison (`campaign3`, the shipped hook) stays at 9%.

## Limits

- Exploratory: these runs were seen before for other measures.
- Tasks are short (median time to answer about 18 to 25 seconds); on longer, vaguer tasks the first search may land less often.
- One model, one machine; times depend on provider latency at the time of each campaign.
