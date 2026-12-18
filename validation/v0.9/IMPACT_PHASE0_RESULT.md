# v0.9 impact tasks, phase 0: result (gate missed, phase 1 not run)

Plan: `IMPACT_PLAN.md`, amendments 1 and 2. Scorer: `impact-phase0.mjs` (`e082254`), run unchanged on the 12 pilot tasks. Runtime: this branch at `e082254`, `src`/`bin`/`package.json` unchanged from `main`. No agent was run.

## Tasks

36 tasks were drawn, described and frozen (`TASKSET.sha256` per repository) before phase 0. Each description was written by one agent and checked by another, which looked for a second symbol that fits it. Reviews: umami 7 ok and 5 fixed, pixijs 4 ok and 8 fixed, typescript-eslint 3 ok and 9 fixed, none unfixable. Ten descriptions had a second fitting symbol before review (umami 3, pixijs 1, typescript-eslint 6). A mechanical check then found one remaining word of a defining file's name: "rule" in a typescript-eslint task whose type lives in `Rule.ts`. It was kept: the word is unavoidable when describing a lint rule. Task sets stay private until phase 2 is over or abandoned.

## Result

Against each task's affected files (production files on both sides):

| Task | Stratum | Kind | Key files | Recall, depth 1 | Precision, depth 1 (files returned) | Recall, depth 3 | Name resolves to the defining file | Recall, `references` edges |
|---|---|---|---|---|---|---|---|---|
| pixijs-shared-01 | shared | method | 10 | 20% | 7% (30) | 20%, limit | no | 20% |
| pixijs-shared-02 | shared | method | 9 | 89% | 18% (45) | 89%, limit | no | 89% |
| pixijs-distinct-01 | distinct | class | 9 | 100% | 82% (11) | 100%, limit | yes | 100% |
| pixijs-distinct-02 | distinct | method | 10 | 80% | 16% (50) | 80%, limit | yes | 90% |
| typescript-eslint-shared-01 | shared | class | 6 | 67% | 67% (6) | 67%, limit | yes | 67% |
| typescript-eslint-distinct-01 | distinct | function | 6 | 17% | 50% (2) | 67%, limit | yes | 17% |
| typescript-eslint-distinct-02 | distinct | function | 6 | 0% | 0% (1) | 33%, limit | yes | 0% |
| typescript-eslint-distinct-03 | distinct | type | 7 | 14% | 17% (6) | 14% | no | 14% |
| umami-shared-01 | shared | function | 17 | 59% | 20% (50) | 59%, limit | yes | 100% |
| umami-distinct-01 | distinct | function | 10 | 0% | 0% (1) | 20%, limit | yes | 0% |
| umami-distinct-02 | distinct | type | 7 | 100% | 78% (9) | 100%, limit | yes | 100% |
| umami-distinct-03 | distinct | function | 13 | 0% | 0% (1) | 100% | yes | 0% |

"limit": the 50-file limit was reached.

| | Value |
|---|---|
| Median recall, depth 1 (the gate) | **39%** (gate: ≥ 80%) |
| Median precision, depth 1 | 17% |
| Median recall, depth 3 | 67%; the limit was reached in 10 of 12 |
| Symbol name resolves to the defining file | 9 of 12 |
| Median recall of the index's `references` edges | 43% |

## Reading (fixed in the plan)

Median recall at depth 1 is 39%, below 80%: **phase 1 is not run.** `stellar impact` cannot give an agent the affected files of a changed symbol; it misses more than half of them, and most of what it returns is not affected.

## Where the missing files go (descriptive)

The same 12 tasks with the depth and file limits raised (6 and 200), sorting the 110 affected files:

| | Files | Share |
|---|---|---|
| Import the defining file directly | 58 | 53% |
| Reached only through an `index.ts` that re-exports the defining file | 20 | 18% |
| Reached at depth 2 or more only beyond the 50-file limit | 13 | 12% |
| Not reached by any import chain | 19 | 17% |

- **Re-export files cut the chain.** An `index.ts` that re-exports a module counts as one more depth, so its importers sit at depth 2 next to everything that imports any other export of that `index.ts`. umami-distinct-03 scores 0% at depth 1 for this reason alone: all 13 of its files are behind an icon `index.ts`.
- **The 50-file limit cuts the rest.** With every level counted, the defining files of these tasks have 19 to 198 production importers. The command stops at 50, in importance order rather than by relevance to the symbol.
- **File-level imports cannot answer a symbol question.** Some affected files never import the defining file. They use a method through an instance they got from elsewhere (pixijs-shared-01) or a type through another type (typescript-eslint-distinct-03). Most files that do import the defining file use something else from it, hence the 17% precision.
- **The symbol `references` edges in the index do not fill the gap.** Their recall is 43%, about the same, so following them would not be enough without first resolving re-exports and member access.

## What this means for the product

On these repositories, impact estimation is the job least supported by the graph as it is. Three changes would be needed before an impact condition is worth an agent campaign, in this order:

1. Resolve re-exports, so a symbol's users are found through any `index.ts` in between.
2. Answer at symbol level: users of the changed export, not importers of its file.
3. No fixed cut-off: return all direct users, ranked, with a count.

Phase 0 can be rerun on the same frozen pilot tasks after such a change; the confirmatory tasks are still unseen by any tool run.

## Limits

- 12 tasks, three TypeScript repositories.
- The key counts direct references only; a reviewer might also call transitive users "affected".
- Shared-name and distinct-name tasks are too few per repository to compare.

## Rerun after the impact change (amendment 3)

Runtime `feat/v0.9-symbol-impact` at `69627db`, indexes rebuilt by it; target `path#Symbol`; the same frozen pilot tasks and scorer (`91c23d4`, `PHASE0_TARGET=symbol`).

| Task | Stratum | Kind | Key files | Recall, depth 1 | Precision, depth 1 (files returned) | Recall, depth 3 |
|---|---|---|---|---|---|---|
| pixijs-shared-01 | shared | method | 10 | 70% | 58% (12) | 70% |
| pixijs-shared-02 | shared | method | 9 | 89% | 20% (40) | 89% |
| pixijs-distinct-01 | distinct | class | 9 | 100% | 100% (9) | 100% |
| pixijs-distinct-02 | distinct | method | 10 | 100% | 100% (10) | 100% |
| typescript-eslint-shared-01 | shared | class | 6 | 83% | 83% (6) | 100% |
| typescript-eslint-distinct-01 | distinct | function | 6 | 100% | 100% (6) | 100% |
| typescript-eslint-distinct-02 | distinct | function | 6 | 83% | 100% (5) | 83% |
| typescript-eslint-distinct-03 | distinct | type | 7 | 29% | 100% (2) | 29% |
| umami-shared-01 | shared | function | 17 | 100% | 100% (17) | 100% |
| umami-distinct-01 | distinct | function | 10 | 100% | 100% (10) | 100% |
| umami-distinct-02 | distinct | type | 7 | 100% | 100% (7) | 100% |
| umami-distinct-03 | distinct | function | 13 | 92% | 100% (12) | 100% |

| | Before | After |
|---|---|---|
| Median recall, depth 1 (the gate, ≥ 80%) | 39% | **96%** |
| Median precision, depth 1 | 17% | 100% |
| Median recall, depth 3 | 67% | 100% |

**Gate met.** By the plan, phase 1 may run. This is weak evidence: the change was built while looking at these 12 tasks.

What is left:

- **Methods called on receivers of unknown type** (pixijs-shared-01 and -02) are found only by name. Every file that calls a member of that name is listed, so recall is 70% and 89% but precision 58% and 20%. Those files are marked `confidence: "name"`.
- **Members of a namespace re-export** (`TSESLint.RuleListener`, where `TSESLint` is `export * as TSESLint from './ts-eslint'`) are not linked, so typescript-eslint-distinct-03 stays at 29%. Following them would need a change to the semantic resolver.
