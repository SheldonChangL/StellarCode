#!/usr/bin/env node
// Scores time to first relevant source (T_avail) as FIRST_RELEVANT_PLAN.md defines it.
// Reads only recorded rows (<run-dir>/<condition>.jsonl); never starts an agent.
//
// Usage: node validation/v0.9/first-relevant.mjs --base <condition> --cond <condition> [--json] <run-dir>...
//
// Per run:
//   delivered  = an expected file among reads with deliveredBeforeStart, or via 'prefetch' (rows before BM-6)
//   T_read     = earliest atMs of any other read of an expected file (BM-6 firstRelevantMs)
//   T_avail    = delivered ? firstModelEventMs : T_read ?? durationMs (censored)
// Per task: median over repetitions in each condition. Reduction: median over tasks of the
// base task medians against the same for cond; 95% interval from a paired bootstrap that
// resamples tasks, then repetitions within each task (seeded, 2000 resamples).
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = name => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v }
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true }
const base = opt('--base'), cond = opt('--cond'), asJson = flag('--json')
if (!base || !cond || !args.length) {
  console.error('usage: first-relevant.mjs --base <condition> --cond <condition> [--json] <run-dir>...')
  process.exit(2)
}

const readRows = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const num = v => v == null || !Number.isFinite(Number(v)) ? null : Number(v)

export function scoreRun(row) {
  const expected = new Set([...(row.matchedExpectedFiles ?? []), ...(row.missingExpectedFiles ?? [])])
  const reads = (row.sourceReads ?? []).filter(r => expected.has(r.path))
  const isDelivered = r => r.deliveredBeforeStart === true || r.via === 'prefetch'
  const delivered = reads.some(isDelivered)
  const own = reads.filter(r => !isDelivered(r)).map(r => num(r.atMs)).filter(v => v != null)
  const tRead = own.length ? Math.min(...own) : null
  const firstModel = num(row.firstModelEventMs)
  let tAvail, censored = false
  if (delivered && firstModel != null) tAvail = firstModel
  else if (tRead != null) tAvail = tRead
  else { tAvail = num(row.durationMs); censored = true }
  return { taskId: row.taskId, repetition: row.repetition ?? 1, delivered, tRead, tAvail, censored, durationMs: num(row.durationMs), model: row.model ?? null, expectedCount: expected.size }
}

const valid = row => row.exitCode === 0 && Number(row.inputTokens) > 0

function median(values) {
  const v = values.filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return null
  const m = Math.floor(v.length / 2)
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}
const pctReduction = (a, b) => a == null || b == null || a === 0 ? null : (a - b) / a * 100

function seededRandom(seed) {
  let state = seed >>> 0 || 1
  return () => { state = (state ^ (state << 13)) >>> 0; state = (state ^ (state >>> 17)) >>> 0; state = (state ^ (state << 5)) >>> 0; return state / 0x100000000 }
}
function quantile(sorted, q) {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

// tasks: [{ pairs: [{ base, cond }] }]
function reduction(tasks, field) {
  const b = median(tasks.map(t => median(t.pairs.map(p => p.base[field]))))
  const c = median(tasks.map(t => median(t.pairs.map(p => p.cond[field]))))
  return pctReduction(b, c)
}
function interval(tasks, field) {
  const random = seededRandom(0x5eed1234), values = []
  for (let i = 0; i < 2000; i++) {
    const sample = []
    for (let t = 0; t < tasks.length; t++) {
      const task = tasks[Math.floor(random() * tasks.length)]
      sample.push({ pairs: task.pairs.map(() => task.pairs[Math.floor(random() * task.pairs.length)]) })
    }
    const v = reduction(sample, field)
    if (v != null && Number.isFinite(v)) values.push(v)
  }
  values.sort((a, b) => a - b)
  return { low: quantile(values, 0.025), high: quantile(values, 0.975) }
}

function summarize(label, pairs) {
  const byTask = new Map()
  for (const p of pairs) { const list = byTask.get(p.key) ?? []; list.push(p); byTask.set(p.key, list) }
  const tasks = [...byTask.values()].map(list => ({ pairs: list }))
  const side = s => ({
    medianTAvailMs: median(tasks.map(t => median(t.pairs.map(p => p[s].tAvail)))),
    censored: pairs.filter(p => p[s].censored).length,
    delivered: pairs.filter(p => p[s].delivered).length,
    tReadNull: pairs.filter(p => p[s].tRead == null).length,
    medianDurationMs: median(tasks.map(t => median(t.pairs.map(p => p[s].durationMs))))
  })
  const faster = tasks.filter(t => median(t.pairs.map(p => p.cond.tAvail)) < median(t.pairs.map(p => p.base.tAvail))).length
  return {
    label, tasks: tasks.length, pairs: pairs.length,
    base: side('base'), cond: side('cond'),
    tAvailReductionPct: reduction(tasks, 'tAvail'), tAvailInterval: interval(tasks, 'tAvail'),
    durationReductionPct: reduction(tasks, 'durationMs'),
    tasksFaster: faster
  }
}

const excluded = { base: 0, cond: 0 }, models = new Set(), groups = []
const allPairs = []
for (const dir of args) {
  const baseRows = readRows(path.join(dir, `${base}.jsonl`)), condRows = readRows(path.join(dir, `${cond}.jsonl`))
  if (!baseRows.length || !condRows.length) { console.error(`skip ${dir}: missing ${base}.jsonl or ${cond}.jsonl`); continue }
  const index = new Map(condRows.map(r => [`${r.taskId}#${r.repetition ?? 1}`, r]))
  const pairs = []
  for (const b of baseRows) {
    const c = index.get(`${b.taskId}#${b.repetition ?? 1}`)
    if (!c) continue
    if (!valid(b)) excluded.base++
    if (!valid(c)) excluded.cond++
    if (!valid(b) || !valid(c)) continue
    const pair = { key: `${dir}::${b.taskId}`, base: scoreRun(b), cond: scoreRun(c) }
    models.add(pair.base.model); models.add(pair.cond.model)
    pairs.push(pair); allPairs.push(pair)
  }
  groups.push(summarize(path.relative(process.cwd(), dir), pairs))
}
const result = { base, cond, models: [...models], excludedRuns: excluded, groups, pooled: summarize('pooled', allPairs) }

if (asJson) console.log(JSON.stringify(result, null, 2))
else {
  const s = v => v == null ? 'n/a' : (v / 1000).toFixed(1) + 's'
  const p = v => v == null ? 'n/a' : (v >= 0 ? '−' : '+') + Math.abs(v).toFixed(1) + '%'
  console.log(`${base} → ${cond}; models: ${result.models.join(', ')}; excluded runs (non-zero exit or no tokens): ${base} ${excluded.base}, ${cond} ${excluded.cond}`)
  console.log('| Run dir | Tasks | Pairs | T_avail median | Change [95%] | Tasks faster | Delivered | Censored | Time to answer |')
  console.log('|---|---|---|---|---|---|---|---|---|')
  for (const g of [...groups, result.pooled]) {
    console.log(`| ${g.label} | ${g.tasks} | ${g.pairs} | ${s(g.base.medianTAvailMs)} → ${s(g.cond.medianTAvailMs)} | ${p(g.tAvailReductionPct)} [${p(g.tAvailInterval.low)}, ${p(g.tAvailInterval.high)}] | ${g.tasksFaster} of ${g.tasks} | ${g.base.delivered} / ${g.cond.delivered} | ${g.base.censored} / ${g.cond.censored} | ${p(g.durationReductionPct)} |`)
  }
}
