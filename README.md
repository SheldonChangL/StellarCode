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

## Claude Code hook (first-turn context)

`stellar preflight` finds the code a task is about and attaches it to the prompt before the agent starts, so the agent does not spend its first turn searching for it.

Install it in a registered repository:

```bash
stellar init --install-hook
```

This adds a `UserPromptSubmit` hook running `stellar preflight --hook` to `.claude/settings.json` (existing settings are kept) and the StellarCode rule to `CLAUDE.md`. Because `.claude/settings.json` is usually committed, teammates get the hook too; see [docs/SECURITY.md](docs/SECURITY.md).

On each prompt the hook decides whether to attach anything:

- Skipped: empty prompts, slash/shell commands, prompts with fewer than four distinct words (or eight CJK characters), and prompts that already carry an attachment.
- With the default `--gate strict`, context is attached only when the prompt names an attached file or symbol and matches at least four distinct terms. `--gate any` attaches on any match.
- Attached: up to six files and 160 lines of live source excerpts, capped at 9,800 characters, with guidance on how to treat them (`--guidance full`, the default, or `brief`). Excerpts already sent in the session, and files the conversation already has, are not sent again.
- `--session-hints on` additionally names up to five files that git history or imports tie to files already in the conversation. It is off by default.

To see what the hook would attach for a task without running Claude Code:

```bash
stellar preflight "fix the session timeout in the login flow" --claude
```

Without `--claude`, `stellar preflight` prints the context with no character limit or gate.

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

## Commands

Every command below is from `stellar help`. Query commands accept `--project NAME_OR_ID` to work from outside the repository and `--json` for machine-readable output. `stellar --version` prints the version.

**Projects**

| Command | What it does |
| --- | --- |
| `stellar init [path] [--dry-run] [--install-agent-rule] [--install-hook]` | Register a repository (writes `.stellar/project.json`; flags write more, see [docs/SECURITY.md](docs/SECURITY.md)) |
| `stellar projects` | List registered projects and their lifecycle state |
| `stellar scan [path]` | Full index of a repository |
| `stellar sync [path]` | Incremental update of the index |
| `stellar status [path]` | Index status of one project |
| `stellar remove <project> [--purge]` | Unregister a project; `--purge` also deletes its index |
| `stellar gc [--purge-orphaned]` | Check registered paths, drop cache of missing/orphaned projects and compact indexes; `--purge-orphaned` also removes orphaned projects and their indexes |

**Queries**

| Command | What it does |
| --- | --- |
| `stellar search <query> [path]` | Rank files and symbols for a query (`stellar find` is an alias) |
| `stellar file <relative-path> [project-path]` | One file's symbols and relations |
| `stellar symbol <query> [project-path]` | Find symbols by name |
| `stellar related <path-or-symbol> [project-path]` | Direct neighbours of a file or symbol |
| `stellar impact <path\|path#Symbol\|Symbol> [project-path] [--depth N]` | Files that use a symbol (or any symbol of a file): all direct users, then their importers |
| `stellar context <task> [project-path] [--compact] [--with-source] [--max-files N] [--max-lines N] [--max-bytes N]` | Task-shaped context: targets, related evidence and source excerpts |
| `stellar source <relative-path> [project-path] [--lines START:END]` | Print source lines from the working tree |
| `stellar architecture [project-path]` | Module-level overview of a project |

**Agents**

| Command | What it does |
| --- | --- |
| `stellar preflight <task> [project-path] [--claude] [--guidance full\|brief] [--gate strict\|any]` | The context a first turn would ask for |
| `stellar preflight --hook [--guidance full\|brief] [--gate strict\|any] [--session-hints off\|on]` | Claude Code `UserPromptSubmit` hook (reads the event JSON on stdin) |
| `stellar mcp [project-path]` | MCP stdio server for every registered project |
| `stellar agent-rule` | Print the agent rule that `--install-agent-rule` writes |

**UI**

| Command | What it does |
| --- | --- |
| `stellar ui [--port 7432]` | Global web UI on `127.0.0.1` |
| `stellar serve [project-path] [--port 7432]` | Legacy single-project UI when a path is given; otherwise the global UI |

**Benchmark**

| Command | What it does |
| --- | --- |
| `stellar benchmark init [project-path] [--force]` | Create `.stellar/benchmark/tasks.json` |
| `stellar benchmark doctor [--agent claude\|codex\|all]` | Check that the agent CLIs can run |
| `stellar benchmark run [project-path] --agent claude\|codex [--mode ...] [--repeat N] ...` | Paired A/B runs; `stellar help` lists every option |
| `stellar benchmark report <baseline.jsonl> <stellar.jsonl> [--html FILE] [--json-out FILE]` | Report for one baseline/Stellar pair |
| `stellar benchmark compare [NAME=]<report.json>...` | Compare several reports |
| `stellar benchmark delivery-report [NAME=]<run-dir>...` | Report for first-turn delivery runs |
| `stellar benchmark semantic-slice [project-path] --tasks FILE` | Score semantic slices against a task file |
| `stellar benchmark semantic-report [NAME=]<run-dir>... [--md FILE]` | Report for semantic-slice runs |
| `stellar benchmark latency [project-path] --tasks FILE [--repeat N]` | Query latency per task |
| `stellar benchmark lint-tasks <tasks.json> [--repo PATH] [--commit REV]` | Validate a task file against a repository |
| `stellar benchmark first-relevant <run-dir>` | Time to the first relevant source read in a run |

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
