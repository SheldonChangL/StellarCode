# MCP Setup

StellarCode runs an MCP server over local stdio. It needs Node.js `^22.13.0 || >=23.4.0` (the versions where `node:sqlite` works without a flag); an older `node` on the MCP client's `PATH` fails at start-up.

## One global server (recommended)

```bash
stellar mcp
```

Without a path the server is global: every tool call picks a project with `project`, `projectId` or `projectPath`, and `stellar_projects` lists what is registered. Register repositories first with `stellar init` inside each one.

Claude Code:

```bash
claude mcp add stellarcode -- stellar mcp
```

Generic MCP client configuration:

```json
{
  "mcpServers": {
    "stellarcode": {
      "command": "stellar",
      "args": ["mcp"]
    }
  }
}
```

If `stellar` is not on the client's `PATH` (not installed with `npm link` / `npm install -g`), use `"command": "node"` with `"args": ["/absolute/path/to/stellarcode/bin/stellar.js", "mcp"]`, and make sure that `node` meets the version above.

## Default project

```bash
stellar mcp /absolute/path/to/repository
```

A path (or a registered project name or UUID) sets the default project for calls that do not name one. It is a default, not a limit: calls may still name any other registered project.

## Access scope

The server can read every project registered on this computer, under the same user account:

- `stellar_projects` returns each project's name, absolute path and status.
- `stellar_source`, and `stellar_context` with `withSource: true`, return live source excerpts from the working tree (bounded by line and byte limits). Source is read when asked for; it is not stored in the index.
- The other tools return index metadata: paths, symbols, imports, graph edges, short summaries and Git activity.

Only register repositories whose content you are willing to show to the agents that use this server.

## Exposed tools

Every tool except `stellar_projects` also accepts `project`, `projectId` or `projectPath` to choose the project.

| Tool | Required | Optional | Returns |
|---|---|---|---|
| `stellar_projects` | — | — | All registered projects with their lifecycle state (active, idle, missing, orphaned). |
| `stellar_search` | `query` | `limit` (1–50) | Matching files and symbols. Use before broad grep/find. |
| `stellar_file` | `path` | — | Purpose, symbols, imports, reverse dependencies and tests of one file. |
| `stellar_symbol` | `query` | `limit` (1–30) | Symbol name to file and line ranges. |
| `stellar_related` | `target` | `limit` (1–100) | Direct incoming and outgoing relationships of a file or symbol. |
| `stellar_impact` | `target` (`path`, `path#Name` or a name) | `depth` (1–6), `limit` (1–200, depth 2 and beyond) | Files that use the symbol, or any symbol of the file: every direct user, then importers of those. Calls matched only by a method's name are marked `confidence: "name"`. |
| `stellar_context` | `task` | `withSource`, `depth` (0–2) | Compact primary targets plus bounded grounded related evidence; `relatedHints` are metadata only. With `withSource: true`, includes source excerpts. |
| `stellar_source` | `path` | `lines` (`START:END`) | A bounded source excerpt of one file. |
| `stellar_architecture` | — | — | Application entries, structural core files, role counts and modules. |

The server's `initialize` instructions ask agents to prefer one `stellar_context` call with `withSource: true` before broad searching.

## Recommended agent rule

```bash
stellar init --install-agent-rule
```

Adds the short navigation rule to `AGENTS.md` / `CLAUDE.md` (or creates `AGENTS.md` when neither exists), between `<!-- stellarcode:agent-rule:start -->` and `<!-- stellarcode:agent-rule:end -->` markers. See `docs/SECURITY.md` for every file StellarCode may write inside a repository.
