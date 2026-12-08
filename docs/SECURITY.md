# Security & Privacy

- StellarCode is local-first.
- `stellar ui` / `stellar serve` bind to `127.0.0.1` by default and only answer requests whose `Host` (and `Origin`, when present) is `localhost`, `127.0.0.1` or `[::1]` on the server's own port.
- MCP uses local stdio.
- Source bodies are not stored in the StellarCode database.
- Indexed data includes paths, hashes, line counts, symbols, short deterministic summaries, imports, graph edges and Git metadata.
- `.stellar/project.json` contains only a UUID and schema version; it never stores the absolute repo path.
- Indexing (`scan`, `sync`, queries) never modifies source files. The index itself lives outside the repository, in the OS application-data directory.
- M0–M3 makes no network/API/LLM calls.

## What writes inside a repository

Every file StellarCode creates or changes inside a repository, and the command that does it. Nothing else in the repository is written.

| Command | Files | What happens |
|---|---|---|
| `stellar init` | `.stellar/project.json` | Created once with a new project UUID. An existing valid file is kept; a corrupt one is reported, not replaced. |
| `stellar init --install-agent-rule` | `AGENTS.md`, `CLAUDE.md` | Adds or updates the StellarCode navigation rule between `<!-- stellarcode:agent-rule:start -->` and `<!-- stellarcode:agent-rule:end -->` in whichever of the two files exist; creates `AGENTS.md` when neither does. Text outside the markers is kept. |
| `stellar init --install-hook` | `CLAUDE.md`, `.claude/settings.json` | Everything `--install-agent-rule` does, plus `CLAUDE.md` is created if missing (Claude Code reads it, not `AGENTS.md`). Adds a `UserPromptSubmit` hook running `stellar preflight --hook` to `.claude/settings.json`, keeping existing settings. `.claude/settings.json` is usually committed, so teammates without `stellar` installed will also run the hook. |
| `stellar benchmark init` | `.stellar/benchmark/tasks.json` | Writes a starter task file; an existing one is kept unless `--force` is given. |
| `stellar benchmark run`, `stellar benchmark latency` | `.git/worktrees/` (Git metadata) | Runs against temporary detached Git worktrees of the project; Git records them under `.git/worktrees/` while they exist. Agent runs also use `.stellar-benchmark-cache/` in the run's worktree when `STELLAR_CACHE_DIR` is not set. |

`stellar preflight --hook` itself writes nothing in the repository: the per-session record of which files were already delivered lives in the application cache directory (`<cache>/preflight/`).

## Benchmark commands

`stellar benchmark run` starts the Claude Code or Codex CLI as a separate agent. Those agents send repository content to their model provider under the provider's own terms; the "no network calls" statement above covers indexing and queries, not benchmark runs.
