# StellarCode 0.9.0

**A living map of your codebases for humans and AI agents.**

StellarCode is a local, multi-project code index. Register each repository once with `stellar init`; StellarCode keeps a symbol and dependency graph for it outside the repository and answers "where is this and what does it touch" questions from the command line, a local web UI, an MCP server, or a Claude Code hook that attaches the relevant code to an agent's first turn.

StellarCode narrows where to read. Repository source stays the evidence: answers and benchmark results only count when the agent actually read the code.

What is in this version:

- **Indexing** of JavaScript/TypeScript and Python with symbol-level edges, and Rust, Kotlin and Swift at a lexical tier (Kotlin same-package and Swift type-mention links).
- **Queries**: `search`, `symbol`, `related`, `impact`, `context` (task-shaped context with source excerpts and a response size limit), `source`, `architecture`.
- **One global UI and one global MCP server** for every registered project, with lazy sync instead of file watchers.
- **First-turn delivery**: `stellar preflight --hook` runs as a Claude Code `UserPromptSubmit` hook and attaches context only when the prompt names code.
- **Benchmark harness** for paired Claude/Codex A/B runs, with source-grounding checks and confidence-interval acceptance gates.

Version history is in [CHANGELOG.md](CHANGELOG.md).

## Requirements

- Node.js `^22.13.0 || >=23.4.0` (the first releases where `node:sqlite` works without a flag)
- Git recommended
- macOS, Linux, or Windows

No npm runtime dependencies.

## Install locally

```bash
npm install
npm link
```

## Register a project

Inside each repository:

```bash
stellar init
stellar scan
```

By default `stellar init` writes only `.stellar/project.json` into the repository. The index lives outside the repository (see [Storage](#storage)). Optional flags write more: `--install-agent-rule` adds an agent rule to `AGENTS.md`/`CLAUDE.md`, and `--install-hook` adds the preflight hook to `.claude/settings.json`. [docs/SECURITY.md](docs/SECURITY.md) lists every file each flag writes.

## Use it

List registered projects and open the UI from anywhere:

```bash
stellar projects
stellar ui            # http://127.0.0.1:7432
```

Selecting a project in the UI syncs it before returning graph or query data. Idle projects have no background watcher.

Query from inside a registered repository:

```bash
stellar search login
stellar context "modify the login flow"
stellar source src/auth/session.ts --lines 47:116
stellar impact src/auth/session.ts
stellar architecture
```

Or from anywhere, naming the project:

```bash
stellar context "modify the login flow" --project my-app
```

A project selector may be a display name, a UUID or UUID prefix, or a repository path. Add `--json` to any query for machine-readable output. `stellar help` prints every command and flag.

## MCP

```bash
stellar mcp
```

One stdio MCP server serves every registered project. Agents call `stellar_projects` first, then pass `project` to the other tools. Setup for Claude Code and the full tool list are in [docs/MCP_SETUP.md](docs/MCP_SETUP.md).

## Project lifecycle

Registered projects move through:

```text
ACTIVE -> IDLE -> MISSING -> ORPHANED
```

- **ACTIVE**: recently accessed through UI/MCP/query.
- **IDLE**: registered and available, but not recently used.
- **MISSING**: the repository root or its project UUID is unavailable.
- **ORPHANED**: missing for the grace period (default 30 days).

StellarCode never scans your home directory; it checks only paths already in the registry. A moved repository carries its `.stellar/project.json` UUID, so the next command at the new location updates the registry and reuses the index. A deleted repository is marked missing; rebuildable cache of an orphaned project may be reclaimed, but **`index.db` is never purged automatically**:

```bash
stellar gc
stellar remove my-app
stellar remove my-app --purge
stellar gc --purge-orphaned
```

## Benchmark

```bash
stellar benchmark init                  # creates .stellar/benchmark/tasks.json
stellar benchmark doctor --agent all
stellar benchmark run --agent claude --mode both --repeat 3
```

Each run writes `baseline.jsonl`, `stellar.jsonl`, `manifest.json`, `report.json` and `report.html` under `.stellar/benchmark/runs/`. An answer that names the right file without reading its source fails. Fewer than three repeats requires `--exploratory` and cannot pass acceptance. Task authoring: [docs/BENCHMARK_TASK_AUTHORING.md](docs/BENCHMARK_TASK_AUTHORING.md). Benchmark runs call external agent CLIs; see [docs/SECURITY.md](docs/SECURITY.md).

## Storage

| OS | Location |
| --- | --- |
| macOS | `~/Library/Application Support/StellarCode/` |
| Linux | `~/.local/share/stellarcode/` |
| Windows | `%LOCALAPPDATA%\StellarCode\` |

```text
StellarCode/
├── registry.db
└── projects/
    ├── <uuid-A>/index.db
    └── <uuid-B>/index.db
```

Each project has its own index database. Source files are never copied into StellarCode.

## Design constraints

1. One global service, not one watcher or server per repository.
2. Lazy synchronization instead of always-on watchers.
3. Zero-token maintenance: indexing, lifecycle and relation updates are deterministic.
4. Moving or deleting a repository needs no manual step.
5. No home-directory crawling; only registered paths are checked.
6. The repository is the source of truth; StellarCode stores graph metadata, not source snapshots.
7. Conservative deletion: rebuildable cache may be reclaimed, durable indexes need an explicit purge.
8. Source-grounded answers: metadata narrows where to read; source is the evidence.

## Development

```bash
npm test
```

Known limitations: [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md). Older release notes and design documents are under `docs/` and indexed by version in [CHANGELOG.md](CHANGELOG.md).
