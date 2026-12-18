#!/usr/bin/env node
// Phase 0 of IMPACT_PLAN.md: can `stellar impact` return a task's affected files? Pilot tasks
// only; confirmatory tasks are skipped without being read past their phase field.
//
// Usage: STELLAR_DATA_DIR=... [STELLAR_BIN=...] [PHASE0_TARGET=file|symbol] node validation/v0.9/impact-phase0.mjs <tasks-dir> <repos-dir> [--json]
//   <tasks-dir>/<repo>/selection.json   from impact-draw.mjs
//   <repos-dir>/<repo>                  the pinned checkout, already `stellar init`/`sync`ed
//
// Per task, against affectedFiles (production files only on both sides):
//   gate   `stellar impact <defining file> --depth 1` (amendment 2), or with PHASE0_TARGET=symbol
//          `stellar impact <defining file>#<symbol> --depth 1` (amendment 3)
//   also   depth 3; the symbol name as target; whether the 50-file limit was reached;
//          the index's own symbol `references` edges into the defining file (not used by
//          `stellar impact`; shows whether the graph holds what the command leaves out)
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const [tasksDir, reposDir] = args.filter(a => a !== '--json')
if (!tasksDir || !reposDir) { console.error('usage: impact-phase0.mjs <tasks-dir> <repos-dir> [--json]'); process.exit(2) }
const stellar = process.env.STELLAR_BIN ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../bin/stellar.js')
const symbolTarget = process.env.PHASE0_TARGET === 'symbol'

const impactFiles = (repo, target, depth) => {
  const out = execFileSync(process.execPath, [stellar, 'impact', target, repo, '--depth', String(depth), '--json'], { encoding: 'utf8', maxBuffer: 1 << 26 })
  const result = JSON.parse(out)
  if (!result) return { resolved: null, files: [], nodes: 0 }
  // Direct users only at depth 1, as returned (a newer runtime may return more than 50).
  return { resolved: result.target, files: result.nodes.filter(n => !n.isTest && (depth > 1 || (n.depth ?? 1) === 1)).map(n => n.path), nodes: result.nodes.length }
}
const median = v => { const s = [...v].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const recall = (got, key) => key.filter(f => got.includes(f)).length / key.length
const precision = (got, key) => got.length ? got.filter(f => key.includes(f)).length / got.length : null

function referenceEdges(repo, file) {
  const projects = JSON.parse(execFileSync(process.execPath, [stellar, 'projects', '--json'], { encoding: 'utf8' }))
  const list = Array.isArray(projects) ? projects : projects.projects
  const row = list.find(p => path.resolve(p.repo_path ?? p.repoPath ?? p.path) === path.resolve(repo))
  const db = new DatabaseSync(row.db_path ?? row.dbPath, { readOnly: true })
  const rows = db.prepare(`SELECT DISTINCT src.path FROM edges e JOIN symbols s ON s.symbol_id=e.target_id
    JOIN files tgt ON tgt.file_id=s.file_id JOIN files src ON src.file_id=e.source_id
    WHERE e.edge_type='references' AND tgt.path=? AND src.path<>? AND src.is_test=0`).all(file, file)
  db.close()
  return rows.map(r => r.path)
}

const results = []
for (const repoName of fs.readdirSync(tasksDir).sort()) {
  const selectionFile = path.join(tasksDir, repoName, 'selection.json')
  if (!fs.existsSync(selectionFile)) continue
  const repo = path.join(reposDir, repoName)
  for (const task of JSON.parse(fs.readFileSync(selectionFile, 'utf8')).tasks) {
    if (task.phase !== 'pilot') continue
    const key = task.affectedFiles
    const gateTarget = symbolTarget ? `${task.symbol.file}#${task.symbol.label}` : task.symbol.file
    const d1 = impactFiles(repo, gateTarget, 1), d3 = impactFiles(repo, gateTarget, 3)
    const byName = impactFiles(repo, task.symbol.name, 1)
    const refs = referenceEdges(repo, task.symbol.file)
    results.push({
      id: task.id, stratum: task.stratum, kind: task.symbol.kind, keyFiles: key.length,
      depth1: { recall: recall(d1.files, key), precision: precision(d1.files, key), returned: d1.files.length, limitReached: d1.nodes >= 50 },
      depth3: { recall: recall(d3.files, key), precision: precision(d3.files, key), returned: d3.files.length, limitReached: d3.nodes >= 50 },
      symbolNameTarget: { resolvedToDefiningFile: byName.resolved === task.symbol.file, recall: recall(byName.files, key) },
      referenceEdges: { recall: recall(refs, key), precision: precision(refs, key), returned: refs.length },
      missedAtDepth1: key.filter(f => !d1.files.includes(f))
    })
  }
}
const summary = {
  tasks: results.length,
  medianRecallDepth1: median(results.map(r => r.depth1.recall)),
  gate: median(results.map(r => r.depth1.recall)) >= 0.8 ? 'met: phase 1 runs' : 'missed: stop',
  medianPrecisionDepth1: median(results.filter(r => r.depth1.precision != null).map(r => r.depth1.precision)),
  medianRecallDepth3: median(results.map(r => r.depth3.recall)),
  limitReachedDepth3: results.filter(r => r.depth3.limitReached).length,
  symbolNameResolvesToDefiningFile: results.filter(r => r.symbolNameTarget.resolvedToDefiningFile).length,
  medianRecallReferenceEdges: median(results.map(r => r.referenceEdges.recall))
}
if (asJson) console.log(JSON.stringify({ summary, results }, null, 2))
else {
  const pct = v => v == null ? 'n/a' : `${Math.round(v * 100)}%`
  console.log('| Task | Stratum | Kind | Key | Recall d1 | Precision d1 | Recall d3 | Name resolves | Recall refs |')
  console.log('|---|---|---|---|---|---|---|---|---|')
  for (const r of results) console.log(`| ${r.id} | ${r.stratum} | ${r.kind} | ${r.keyFiles} | ${pct(r.depth1.recall)} | ${pct(r.depth1.precision)} | ${pct(r.depth3.recall)}${r.depth3.limitReached ? ' (limit)' : ''} | ${r.symbolNameTarget.resolvedToDefiningFile ? 'yes' : 'no'} | ${pct(r.referenceEdges.recall)} |`)
  console.log('\n' + JSON.stringify(summary, null, 2))
}
