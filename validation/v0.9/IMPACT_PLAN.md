# v0.9 impact tasks: plan (pre-registered before any task is written or run)

## Question

When a developer asks "what is affected if this changes?", does StellarCode give an agent a list that is as complete as it would find alone, for fewer input tokens? Or a more complete one?

This is the job in `design-pack/docs/00_PRODUCT_VISION.md`, "estimate impact scope before editing". No campaign so far tests it properly.

## What the recorded runs say

Recomputed from the local rows of the v0.6 and v0.7 holdouts, `impact` tasks only, `baseline` → `stellar`. These runs were seen before; the numbers motivate this plan and claim nothing.

| | Tasks | Input tokens [95% over tasks] | Cheaper in |
|---|---|---|---|
| v0.7 (4 repositories) | 12 | −20.8% [−33.1, −8.1] | 8 of 12 |
| v0.6 and v0.7 (7 repositories) | 21 | −15.5% [−24.0, −6.6] | 13 of 21 |

- **The effect is not uniform.** In motocam all three impact tasks used more input with `stellar`. `HOLDOUT_RESULT.md`'s category table covers the other three repositories only.
- **The hook does not share it.** In `v0.7/hook`, impact tasks gained least of all categories against `pull`: −6.9% input, and +9.9% cost.
- **There is no room to be more complete.** `baseline` named 100% of the expected files in all 63 runs. The answer keys hold 2 to 4 files.
- **The impact tool was never tested.** In 63 `stellar` runs the agents called `stellar context` 63 times, `stellar source` 3 times and `stellar impact` never. The benchmark prompt does not mention it.

So this experiment needs larger answers, and a condition that uses the impact tool.

## Prerequisites in the harness

Both are implemented, tested and merged before phase 1.

1. **An `affected` answer field.** The prompt lets `files` hold only files the agent read in the run. A complete impact list would force it to open every dependent. For tasks with category `impact` and an `affectedFiles` key, every condition is asked for a second list, `affected`: files that use the thing being changed, whether or not they were opened. `files` keeps its meaning.
2. **A `stellar-impact` condition.** It is `stellar`, plus one instruction: once the changed file or symbol is known, run `stellar impact <target> --depth 1 --json` and use its result as candidates to check.

`stellar impact` accepts a symbol but resolves it to its file and follows `imports` and `tests` edges. It therefore returns importers of the file, not users of the symbol. It is measured as it is; phase 0 shows what that costs.

## Repositories

Local repositories not yet used in a campaign have at most 142 source files, too few. Three public TypeScript repositories are used instead, chosen by rule, before StellarCode is run on any of them:

- 500 to 3,000 production TypeScript files, and an active history
- permissive licence; installs and type-checks with its documented commands
- different kinds of project: one application, one library or framework, one monorepo
- never used to develop StellarCode

Import style is recorded but is not a reason to exclude a repository. StellarCode reads path aliases only from a `tsconfig.json` or `jsconfig.json` at the root, so a monorepo may score badly; that is a finding.

The maintainer approves the three repositories before they are downloaded. Names and commits are added here as an amendment.

## Tasks

Pilot and confirmatory tasks are written and frozen together: 12 per repository, 36 in all. A seeded draw assigns 4 per repository to the pilot (12) and 8 to the confirmatory campaign (24). Confirmatory tasks are not run or inspected before phase 2.

**Answer key.** The TypeScript language service lists every reference to the changed symbol. `affectedFiles` is every production file with at least one, without the defining file. Files that only re-export the symbol are scored neither way. No StellarCode output and no agent judgement enters the key. Only direct users count, not transitive ones.

**Selection.** Exported functions, methods, classes and types with 6 to 20 affected files, drawn at random (seeded) within two strata, half each:

| Stratum | Rule |
|---|---|
| distinct name | files containing the name as a word ≤ 1.5 × files that reference the symbol |
| shared name | that ratio ≥ 2, so a text search returns many false matches |

**Prompt.** Written by a fresh agent that sees only the repository and `../v0.7/AUTHORING.md`. It describes the symbol in domain language, without its name or file. An independent agent checks that exactly one symbol fits the description.

Task sets are frozen with `TASKSET.sha256` before phase 0 and published only after phase 2.

## Measures

- **Input tokens**: mean over repetitions per task and condition; the reduction is `1 − Σ condition / Σ baseline` over tasks.
- **Recall**: share of `affectedFiles` named in `affected`, averaged over tasks.
- **Precision**: share of `affected` that is in the key, averaged over tasks.

Intervals are 95%, from a paired bootstrap over tasks. Cost, tool calls, model turns, time to answer, calls to `stellar impact`, and results by stratum and repository are descriptive.

## Phase 0: can the graph answer? (no agent cost for the scoring)

For the 12 pilot tasks, run `stellar impact` on the true symbol and compare with the key.

| Median recall at depth 1 | Then |
|---|---|
| ≥ 80% | phase 1 runs |
| < 80% | stop. An agent cannot be helped by a list that is missing a fifth of the answer. Report which edges are missing; that is the next product task |

Precision, depth 3, and runs cut off by the 50-file limit are reported. Any product change after phase 0 uses pilot tasks only.

## Phase 1: pilot

| | |
|---|---|
| Conditions | `baseline`, `stellar`, `stellar-impact` |
| Runs | 12 tasks × 3 conditions × 2 repetitions = 72 |
| Estimated cost | $35 to $70: `baseline` impact runs cost $0.48 on average in v0.7, up to twice that assumed here for larger repositories |
| Stop | when spending reaches $90 |

The pilot makes no claim. One StellarCode condition goes on to phase 2 if it meets either row:

| Path | Rule, against `baseline` |
|---|---|
| Cheaper | input at least 15% lower, lower in at least 8 of 12 tasks, recall at most 5 points lower |
| More complete | recall at least 10 points higher, input at most 10% higher |

If both conditions qualify, the one with the larger input reduction goes on. If neither does, the experiment ends and is written up. If `baseline` recall is 95% or more, the second path is closed: the tasks are again too easy to show it.

## Phase 2: confirmatory

| | |
|---|---|
| Conditions | `baseline` and the condition chosen in phase 1 |
| Runs | 24 unseen tasks × 2 conditions × 3 repetitions = 144 |
| Estimated cost | $70 to $140, revised from the pilot |

Why 24: the input change per task had a standard deviation of 22 to 25 points in the recorded runs, which gives an interval of about ±10 points. If the pilot's is above 35 points, the number of tasks is raised by an amendment before phase 2.

### Reading fixed now

The gate is recall: the interval of the difference against `baseline` must stay above −5 points.

| Result | Reading |
|---|---|
| Gate met, input reduction ≥ 40%, lower bound ≥ 30% | the MVP token target is met for impact tasks |
| Gate met, lower bound of the input reduction > 0 | StellarCode lowers input tokens on impact tasks by the measured amount; the MVP target is not met |
| Lower bound of the recall difference > 0 | StellarCode finds affected files that the agent alone misses; stated with its input change |
| None of these | no claim for impact tasks |

The MVP target names discovery tokens; this measures all input tokens, which is stricter.

## Validity

- The model is pinned to `claude-fable-5-2` and checked in the raw events; `changedDuringCampaign=false`.
- Non-zero exits are counted per condition before any number is read. A task counts only if all its runs completed.
- Order is seeded per task (BM-2) and recorded. Repositories run one after another, within one usage window each.
- The scorer is committed before phase 1 and is not changed after it.

## Amendment 1: repositories (before any task was drawn or StellarCode run on them)

53 public repositories were screened by GitHub metadata. The maintainer approved:

| Kind | Repository | Commit | Production TypeScript files | Reserve |
|---|---|---|---|---|
| application | umami-software/umami | `71b7be542490e6b7b342e4cf6873af592fbc1833` | 1,272 | seerr-team/seerr |
| library | pixijs/pixijs | `279e1bbe570ed75f24371425715f4ec175f4f69f` | 764 | typeorm/typeorm |
| monorepo | typescript-eslint/typescript-eslint | `05c212380516fd1d20a0cbbbee95b5ae09e256f3` | 1,035 | open-telemetry/opentelemetry-js |

All three are MIT and type-check with no errors: pixijs with the build configuration its `test:types` script uses, umami with `tsc` once its database client and its two own packages are generated (it has no separate type-check command), typescript-eslint with its `build` and `typecheck` commands (`website` and `website-eslint` left out).

`impact-candidates.mjs` counted the symbols that fit the selection rule:

| | distinct name | shared name | in between |
|---|---|---|---|
| umami | 89 | 5 | 1 |
| pixijs | 90 | 45 | 9 |
| typescript-eslint, after the exclusion below | 33 | 3 | 2 |

Changes that follow from the counts:

- **Shared names are a third of the tasks, not half.** umami and typescript-eslint do not have six each.

| Tasks (pilot + confirmatory) | distinct name | shared name |
|---|---|---|
| umami | 3 + 5 | 1 + 3 |
| pixijs | 2 + 4 | 2 + 4 |
| typescript-eslint | 3 + 7 | 1 + 1 |
| Total | 8 + 16 | 4 + 8 |

- **At most one task per defining file.**
- **No task is drawn from typescript-eslint's `packages/ast-spec` or `packages/website`.** The build copies the `ast-spec` types into an untracked file that the other packages import, so the compiler does not connect them to the tracked definition and the key would miss files. `packages/website` is left out for a similar reason: 12 imports through its own `@site` alias do not resolve.

Shared-name results rest mostly on pixijs and stay descriptive.

## Amendment 2: drawing the tasks and scoring phase 0 (before any task prompt was frozen or any `stellar impact` was run)

- **Draw.** `impact-draw.mjs` (seed `stellarcode-v0.9-impact`) drew the 36 symbols. Its first run stopped before writing anything: drawing the distinct stratum first took a file that umami's only fourth shared-name candidate lives in. The shared stratum is now drawn first (`d68ecd9`). The selection, with the answer keys, is kept outside this repository.
- **Seen.** The draw printed every task's symbol, defining file and number of affected files, confirmatory tasks included. Nothing has been run on any task.
- **Phase 0 target.** The gate runs `stellar impact` on the symbol's defining file. `stellar impact` turns a symbol name into the first file that declares that name, so a name that several files declare would test that lookup rather than the graph. The name as target is reported beside it.
- **Phase 0 scorer.** `impact-phase0.mjs` reads pilot tasks only. Next to the gate it reports depth 3, whether the 50-file limit was reached, and the recall of the index's own symbol `references` edges, which `stellar impact` does not follow.

## Amendment 3: phase 0 rerun after the impact change (before it was run)

Phase 0 missed its gate (`IMPACT_PHASE0_RESULT.md`), and `stellar impact` was changed in response (`feat/v0.9-symbol-impact`, `69627db`): it lists the users of a symbol from import references and semantic edges, resolves workspace package imports, never cuts off direct users, and marks method calls matched only by name. The change was developed against the 12 pilot tasks only, as this plan allows; the 24 confirmatory tasks were not run by any tool.

The rerun keeps the frozen pilot tasks, the key and the gate (median recall at depth 1 ≥ 80%). Two things change, both fixed now:

- **Target.** `path#Symbol`, the defining file and the symbol's qualified name. The command now accepts it, and it names the symbol without the name lookup that amendment 2 avoided.
- **Runtime.** `69627db`, given to the scorer as `STELLAR_BIN`, with indexes rebuilt by it (indexer version 9).

Because the pilot tasks shaped the change, a met gate on them is weak evidence. Phase 1 still runs only if it is met, and its result is only a pilot; the claim rests on phase 2's unseen tasks.

## Limits

- TypeScript only, because the compiler gives an objective key. Other languages need their own.
- The model may know public repositories from training. That affects all conditions alike, but can shrink the differences.
- Prompts do not name the symbol. A developer who does gives `baseline` an easier search.
- A reference is not always a break. The key answers "who uses this", not "who must change".
