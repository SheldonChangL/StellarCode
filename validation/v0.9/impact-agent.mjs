#!/usr/bin/env node
// Scorer of IMPACT_AGENT_PLAN.md. Committed before gate 1 and not changed after it.
//
//   node validation/v0.9/impact-agent.mjs gate0 <tasksets-dir> <repos-dir>
//   node validation/v0.9/impact-agent.mjs gate1|gate2|gate3 <tasksets-dir> <run-dir>...
//
// <tasksets-dir>/<repo>/{tasks,selection}.json; <repos-dir>/<repo> is the indexed checkout.
// A run dir is one `stellar benchmark run --prompt-style list-users` output. Pass every run dir
// that counts: a zero-token failure is dropped here, and its rerun is another run dir.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const MODEL = 'claude-fable-5-2'
const EPS = 1e-9
const mean = v => v.reduce((a, b) => a + b, 0) / v.length
export const median = v => { const s = [...v].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

export function loadTasks(dir) {
  const out = new Map()
  for (const repo of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, repo, 'tasks.json')
    if (!fs.existsSync(file)) continue
    const picked = new Map(JSON.parse(fs.readFileSync(path.join(dir, repo, 'selection.json'), 'utf8')).tasks.map(t => [t.id, t]))
    for (const task of JSON.parse(fs.readFileSync(file, 'utf8')).tasks) {
      const { symbol } = picked.get(task.id)
      out.set(task.id, { id: task.id, repo, phase: task.phase, stratum: task.stratum, symbol, key: task.affectedFiles, neutral: [symbol.file, ...task.ignoredReexports] })
    }
  }
  return out
}

// Paths as the agent wrote them, made relative to its worktree (macOS reports /var and /private/var).
export function relativePath(file, worktree) {
  let p = String(file).trim().replaceAll('\\', '/')
  if (worktree) for (const root of [worktree, `/private${worktree}`, worktree.replace(/^\/private/, '')]) if (p.startsWith(`${root}/`)) { p = p.slice(root.length + 1); break }
  return p.replace(/^\.\//, '')
}

// answered=false (no valid JSON answer, or the run failed): both are 0. Neutral files count neither way.
export function scoreAnswer(files, task, answered = true) {
  if (!answered) return { recall: 0, precision: 0, complete: false, listed: 0 }
  const listed = [...new Set(files)].filter(f => !task.neutral.includes(f))
  const hits = task.key.filter(f => listed.includes(f)).length
  return { recall: hits / task.key.length, precision: listed.length ? hits / listed.length : 0, complete: hits === task.key.length, listed: listed.length }
}

// A `stellar` command, not a path or word that contains the name.
const COMMAND = /(?:^|[\n;&|(`]|\$\()\s*(?:command\s+|exec\s+|time\s+)?(?:\S*\/)?stellar(?=\s|$)(?:\s+(\S+))?/g
export function stellarCommands(commands) {
  return (commands ?? []).flatMap(c => [...String(c).matchAll(COMMAND)].map(m => m[1] ?? ''))
}

function modelsIn(file) {
  const models = new Set()
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"assistant"')) continue
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.type === 'assistant' && event.message?.model && event.message.model !== '<synthetic>') models.add(event.message.model)
  }
  return [...models]
}

// Stopped by the usage limit: may be rerun. A timeout also reports no tokens, but it is a failure and scores 0.
export const isZeroTokenFailure = row => row.exitCode !== 0 && !row.timedOut && !row.inputTokens && !row.outputTokens

export function loadRuns(dirs, tasks) {
  const runs = [], problems = []
  for (const dir of dirs) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    if (manifest.runtime?.changedDuringCampaign !== false) problems.push(`${dir}: runtime changed during the campaign`)
    if (manifest.promptStyle !== 'list-users') problems.push(`${dir}: prompt style ${manifest.promptStyle}`)
    for (const mode of manifest.modes) {
      for (const line of fs.readFileSync(path.join(dir, `${mode}.jsonl`), 'utf8').split('\n').filter(Boolean)) {
        const row = JSON.parse(line), task = tasks.get(row.taskId)
        if (!task) { problems.push(`${dir}: unknown task ${row.taskId}`); continue }
        const at = path.join(dir, 'diagnostics', encodeURIComponent(row.taskId), `${mode}-${row.repetition}`)
        const diagnostic = JSON.parse(fs.readFileSync(path.join(at, 'diagnostic.json'), 'utf8'))
        const stellar = stellarCommands(diagnostic.commands), models = modelsIn(path.join(at, 'raw-events.jsonl'))
        const zeroToken = isZeroTokenFailure(row)
        const name = `${row.taskId} ${mode}-${row.repetition}`
        if (!zeroToken && models.some(m => m !== MODEL)) problems.push(`${name}: model ${models.join(', ')}`)
        if (!zeroToken && row.exitCode === 0 && !models.length) problems.push(`${name}: no model in the raw events`)
        if (mode === 'baseline' && stellar.length) problems.push(`${name}: baseline called stellar`)
        const answered = row.exitCode === 0 && Array.isArray(row.final?.files)
        const files = answered ? row.final.files.map(f => relativePath(f, diagnostic.worktreeRoot)) : []
        runs.push({ task, mode, zeroToken, exitCode: row.exitCode, timedOut: row.timedOut, answered, ...scoreAnswer(files, task, answered), missed: task.key.filter(f => !files.includes(f)),
          usedImpact: stellar.includes('impact'), costUsd: row.costUsd ?? 0, noCost: row.costUsd == null, inputTokens: row.inputTokens, outputTokens: row.outputTokens, toolCalls: row.toolCalls, durationMs: row.durationMs })
      }
    }
  }
  return { runs, problems }
}

// Per task and condition: the mean over its repetitions. A task is valid when every condition has
// all its repetitions after zero-token failures are dropped.
export function pairTasks(runs, tasks, conditions, repetitions) {
  const valid = [], invalid = []
  for (const task of tasks) {
    const by = {}
    for (const mode of conditions) {
      const list = runs.filter(r => r.task.id === task.id && r.mode === mode && !r.zeroToken)
      if (list.length > repetitions) throw new Error(`${task.id} ${mode}: ${list.length} runs, expected ${repetitions}`)
      if (list.length === repetitions) by[mode] = { recall: mean(list.map(r => r.recall)), precision: mean(list.map(r => r.precision)), cost: list.reduce((s, r) => s + r.costUsd, 0) }
    }
    if (conditions.every(mode => by[mode])) valid.push({ task, ...by })
    else invalid.push(task.id)
  }
  return { valid, invalid }
}

export function bootstrapInterval(differences, { samples = 10000, seed = 9 } = {}) {
  let state = seed >>> 0
  const random = () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const means = Array.from({ length: samples }, () => { let sum = 0; for (let i = 0; i < differences.length; i++) sum += differences[Math.floor(random() * differences.length)]; return sum / differences.length }).sort((a, b) => a - b)
  return [means[Math.floor(samples * 0.025)], means[Math.ceil(samples * 0.975) - 1]]
}

export function compare(valid, a, b) {
  const recall = valid.map(t => t[b].recall - t[a].recall), repos = {}
  for (const t of valid) (repos[t.task.repo] ??= []).push(t[b].recall - t[a].recall)
  const cost = mode => valid.reduce((s, t) => s + t[mode].cost, 0)
  return {
    tasks: valid.length, recall: { [a]: mean(valid.map(t => t[a].recall)), [b]: mean(valid.map(t => t[b].recall)), difference: mean(recall), interval: bootstrapInterval(recall) },
    precision: { [a]: mean(valid.map(t => t[a].precision)), [b]: mean(valid.map(t => t[b].precision)), difference: mean(valid.map(t => t[b].precision - t[a].precision)) },
    recallDifferenceByRepository: Object.fromEntries(Object.entries(repos).map(([k, v]) => [k, mean(v)])),
    cost: { [a]: cost(a), [b]: cost(b), ratio: cost(b) / cost(a) }
  }
}

export const gate0 = recalls => ({ medianRecall: median(recalls), verdict: median(recalls) >= 0.80 - EPS ? 'pass' : 'stop' })

export function gate1({ recall, impactRuns, impactUsed }) {
  if (recall.baseline >= 0.90 - EPS) return { verdict: 'stop', reason: 'baseline mean recall is 0.90 or more' }
  if (impactUsed < 8) return { verdict: 'low-use', reason: `stellar impact was called in ${impactUsed} of ${impactRuns} runs: the note may be reworded once` }
  if (recall.impact <= recall.baseline + EPS) return { verdict: 'stop', reason: 'impact mean recall is not above baseline' }
  return { verdict: 'pass', reason: null }
}

export function gate2(c) {
  if (c.tasks < 22) return { verdict: 'no-verdict', criteria: null }
  const criteria = {
    recallAtLeast10Points: c.recall.difference >= 0.10 - EPS, intervalAboveZero: c.recall.interval[0] > 0,
    twoRepositoriesUp: Object.values(c.recallDifferenceByRepository).filter(v => v > EPS).length >= 2,
    precisionKept: c.precision.difference >= -0.05 - EPS, costWithin25Percent: c.cost.ratio <= 1.25 + EPS
  }
  return { verdict: Object.values(criteria).every(Boolean) ? 'pass' : 'stop', criteria }
}

// c compares lsp (a) with impact (b).
export function gate3(c) {
  if (c.tasks < 22) return { verdict: 'no-verdict', criteria: null }
  const r = c.recall.difference, p = c.precision.difference
  const criteria = { better: r >= 0.05 - EPS && p >= -0.05 - EPS, similarAndCheaper: Math.abs(r) <= 0.05 + EPS && Math.abs(p) <= 0.05 + EPS && c.cost.ratio <= 0.80 + EPS }
  return { verdict: criteria.better || criteria.similarAndCheaper ? 'pass' : 'stop', criteria }
}

function runGate0(tasks, repos) {
  const stellar = fileURLToPath(new URL('../../bin/stellar.js', import.meta.url))
  const results = [...tasks.values()].filter(t => t.phase === 'confirmatory').map(task => {
    const target = `${task.symbol.file}#${task.symbol.label}`
    const out = JSON.parse(execFileSync(process.execPath, [stellar, 'impact', target, path.join(repos, task.repo), '--depth', '1', '--json'], { encoding: 'utf8', maxBuffer: 1 << 26 }))
    const files = (out?.nodes ?? []).filter(n => !n.isTest && n.depth === 1).map(n => n.path)
    return { id: task.id, stratum: task.stratum, kind: task.symbol.kind, keyFiles: task.key.length, resolved: out?.target === task.symbol.file, ...scoreAnswer(files, task) }
  })
  return { ...gate0(results.map(r => r.recall)), tasks: results.length, medianPrecision: median(results.map(r => r.precision)), results }
}

function describe(runs, conditions) {
  return Object.fromEntries(conditions.map(mode => {
    const all = runs.filter(r => r.mode === mode), list = all.filter(r => !r.zeroToken), avg = key => mean(list.map(r => r[key]))
    const strata = {}
    for (const r of list) (strata[r.task.stratum] ??= []).push(r.recall)
    return [mode, { runs: list.length, zeroTokenFailures: all.length - list.length, otherFailures: list.filter(r => r.exitCode !== 0).length, noValidAnswer: list.filter(r => !r.answered).length, withoutCost: list.filter(r => r.noCost).length,
      complete: list.filter(r => r.complete).length, usedImpact: list.filter(r => r.usedImpact).length, costUsd: avg('costUsd'), inputTokens: avg('inputTokens'), outputTokens: avg('outputTokens'), toolCalls: avg('toolCalls'), durationMs: avg('durationMs'),
      recallByStratum: Object.fromEntries(Object.entries(strata).map(([k, v]) => [k, mean(v)])) }]
  }))
}

function main([gate, tasksDir, ...rest]) {
  if (!['gate0', 'gate1', 'gate2', 'gate3'].includes(gate) || !tasksDir || !rest.length) { console.error('usage: impact-agent.mjs gate0 <tasksets-dir> <repos-dir> | gate1|gate2|gate3 <tasksets-dir> <run-dir>...'); process.exit(2) }
  const tasks = loadTasks(tasksDir)
  if (gate === 'gate0') return runGate0(tasks, rest[0])
  const phase = gate === 'gate1' ? 'pilot' : 'confirmatory', repetitions = gate === 'gate1' ? 1 : 3
  const conditions = gate === 'gate3' ? ['lsp', 'impact'] : ['baseline', 'impact']
  const loaded = loadRuns(rest, tasks)
  const runs = loaded.runs.filter(r => conditions.includes(r.mode)), problems = loaded.problems
  for (const r of runs) if (r.task.phase !== phase) problems.push(`${r.task.id}: not a ${phase} task`)
  const wanted = [...tasks.values()].filter(t => t.phase === phase)
  const { valid, invalid } = pairTasks(runs, wanted, conditions, repetitions)
  // The validity checks come before any number.
  if (problems.length || !valid.length || (gate === 'gate1' && invalid.length)) return { verdict: 'invalid', problems, incompleteTasks: invalid }
  const comparison = compare(valid, ...conditions), impact = runs.filter(r => r.mode === 'impact' && !r.zeroToken)
  const result = gate === 'gate1' ? gate1({ recall: comparison.recall, impactRuns: impact.length, impactUsed: impact.filter(r => r.usedImpact).length }) : gate === 'gate2' ? gate2(comparison) : gate3(comparison)
  return { ...result, incompleteTasks: invalid, comparison, descriptive: describe(runs, conditions),
    perTask: valid.map(t => ({ id: t.task.id, stratum: t.task.stratum, keyFiles: t.task.key.length, ...Object.fromEntries(conditions.map(m => [m, { ...t[m], used: runs.filter(r => r.task.id === t.task.id && r.mode === m && r.usedImpact).length, missed: runs.filter(r => r.task.id === t.task.id && r.mode === m && !r.zeroToken).map(r => r.missed) }])) })) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) console.log(JSON.stringify(main(process.argv.slice(2)), null, 2))
