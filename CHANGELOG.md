# Changelog

Versions before 0.9.0 were not tagged consistently (only `v0.5.3` and `v0.5.5` exist as tags). The entries below are reconstructed from the merge history; each names the merge or release commit so it can be found with `git show`.

## 0.9.0 — 2026-12-08

The package version jumps from 0.5.6 to 0.9.0 so it matches the features already on `main` (the v0.6–v0.8.8 work below never bumped `package.json`).

Fixes from the 32-item review:

- Indexing: JavaScript parsing uses a line-start index, so large files no longer take quadratic time; other indexer correctness fixes (IX-1..IX-4).
- Query: an action file no longer replaces the only primary target; `read.command` quotes paths with POSIX single quotes; `codeOnly` no longer drops `a > b && c < d` or JS private fields `#x`; project registration is one transaction; read-only queries do not write to the registry (QS-1..QS-6).
- Web/MCP: the local UI rejects requests whose `Host` or `Origin` is not the bound loopback address (DNS rebinding); the MCP server answers malformed JSON-RPC with proper error codes and never answers notifications (WM-1, WM-2).
- Packaging and CLI: `package.json` has a `files` allow-list so the npm package ships only `bin/`, `src/`, three user docs, `README.md` and `LICENSE` (CL-1..CL-5).
- Benchmark: agent CLI runs have a timeout; acceptance gates use confidence intervals and a minimum repeat count; generated files no longer record absolute local paths (BM-1..BM-6).
- Docs: `docs/SECURITY.md` lists every flag that writes into a repository; `docs/MCP_SETUP.md` covers all nine tools, access scope and the Node version; validation scripts read paths from environment variables (DC-2, DC-3, DC-8, DC-9).

## 0.8.x — 2026-11-16 to 2026-12-01 (package still said 0.5.6)

First-turn delivery through a Claude Code hook.

- 0.8: `stellar preflight` and `stellar preflight --hook` attach task context to the first turn through a `UserPromptSubmit` hook, with the benchmarked guidance (`2c8d9ee`).
- 0.8.1: the hook attaches automatically only when the prompt names code (`--gate strict`) (`2e36613`).
- Benchmark runs no longer share a prompt cache; delivery cost results corrected (`180df84`).
- Retrieval evaluation set built from real sessions (`cc63edc`); delivery leaves out files the conversation already has (`db7a8a2`).
- 0.8.3: session hints from files that history ties to the session's files (`d79250c`).
- 0.8.4: dependency-graph session hints (`18dc777`).
- 0.8.5: two-turn follow-up benchmark (`c8cbba6`, campaign `ee28a80`).
- 0.8.6: test files left out of session hints (`4ad8957`, campaign `dcc3701`).
- 0.8.7: session hints off by default (`--session-hints off|on`) (`cf6e69d`, baseline campaign `0ff8edf`).
- 0.8.8: follow-up code-name gate measured and not kept (`4d2bdf3`).

## 0.7.x — 2026-11-12 to 2026-11-16

- 0.7: Rust, Kotlin and Swift indexed at the lexical tier (`a5a55b8`).
- 0.7.1: Swift files linked by the types they mention (`901ebed`).
- 0.7.2: Kotlin files in the same package linked without an import (`e46fdc4`).
- Holdout and first-turn delivery validation runs (`fa323a7`, `f9aa63a`, `149f694`).

## 0.6.x — 2026-11-11 to 2026-11-12

- 0.6.1: semantic entry points and slice admission; Python absolute imports resolved from a nested source root; admitted relations beyond the edge budget reported as hints (`7f69090`).
- Windows: test suite and benchmark runner made portable (`8776139`).
- 0.6.2: context excerpts, a response size limit, and files ranked by task terms found in their bodies (`000b294`).
- Design notes: `docs/V0.6_SEMANTIC_BEHAVIOR_GRAPH.md`, `docs/V0.6_PARSER_DECISION.md`, `docs/V0.6_CURRENT_GRAPH_GAPS.md`.

## 0.5.6 — 2026-11-04

- Cross-repository benchmark generalization with holdout task sets.
- New benchmark subcommands: `compare`, `latency`, `lint-tasks`, `first-relevant`.

## 0.5.5 — 2026-11-04 (tag `v0.5.5`)

- Intent model and context precision; benchmark task categories, per-task medians, expected-file source precision. See `docs/V0.5.5_CONTEXT_PRECISION.md`.
- The version is read from `package.json` in one place (`src/core/version.js`) for the CLI and MCP.

## 0.5.4 — 2026-11-03

Grounded related evidence (`55329a0`; replaces the former root `StellarCode_v0.5.4_grounded_related_evidence_PATCH_NOTES.md`):

- JS/TS named import bindings and aliases become imported-symbol `references` edges.
- More accurate arrow-function and Python symbol ranges; `INDEXER_VERSION` rebuilds stale indexes on the next sync or query.
- Related neighbours are ranked before limiting and keep their direction.
- Compact context separates `targets`, `relatedEvidence`, `relatedHints` and `groundedFiles`; related evidence is emitted only when the imported binding is used inside the selected symbol, and never at `depth=0`.
- Benchmark aggregates only comparable paired runs and reports `correctnessPass`, `efficiencyPass` and `overallPass`.

## 0.5.3 — 2026-11-02 (tag `v0.5.3`)

- Progressive context and token attribution (`0f45fc9`); fewer agent round-trips and fixed grounding detection (`24ca31e`).

## 0.5.2 — 2026-11-02

- Source-grounded benchmark: StellarCode locates code, but the agent must read repository source before an answer counts as correct. The report separates Discovery, Source Grounding, Answer Correctness and Grounded Success. See `docs/V0.5.2_SOURCE_GROUNDED_BENCHMARK.md` and `docs/V0.5.2_RELEASE.md`.
- Measured about 21.6% faster time to first relevant source, without a token reduction yet.

## 0.5.1 — 2026-11-02

- Controlled Claude/Codex A/B benchmark harness (`stellar benchmark init|doctor|run|report`). See `docs/V0.5.1_TOKEN_BENCHMARK.md` and `docs/V0.5.1_RELEASE.md`.

## 0.5.0 — 2026-11-02

StellarCode changed from a per-repository web server into a multi-project local knowledge service:

- A global registry plus one index database per project in the OS application-data directory; the repository only receives `.stellar/project.json`.
- One global UI (`stellar ui`) and one global MCP server (`stellar mcp`) for every registered project, with lazy sync instead of file watchers.
- Project lifecycle `ACTIVE -> IDLE -> MISSING -> ORPHANED`; moved repositories are re-found by their UUID; `index.db` is never purged automatically (`stellar gc`, `stellar remove --purge`).
- See `docs/V0.5_RELEASE.md` and `docs/V0.5_ARCHITECTURE.md`.

## 0.4.0 and earlier — 2026-10-30

- 0.0.1 first version, hotfixes 0.3.1, 0.3.2 and 0.4.0. See `docs/HOTFIX_0.3.1.md`, `docs/HOTFIX_0.3.2.md` and `docs/V0.4_RELEASE.md`.
