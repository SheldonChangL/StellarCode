import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { benchmarkReport, MIN_REPETITIONS } from '../src/benchmark/report.js'

const run = promisify(execFile)

// BM-3: efficiency gates compared point estimates, so one lucky run could pass. Gates now
// use the lower bound of a 95% bootstrap interval and need MIN_REPETITIONS per task.

function row(taskId, repetition, overrides = {}) {
  return {
    schemaVersion: 2, taskId, repetition, category: 'navigation', exitCode: 0,
    inputTokens: 100, outputTokens: 10, toolCalls: 10, searchCalls: 2, filesOpened: 4, sourceBytesRead: 4000, firstRelevantMs: 1000,
    verified: true, success: true, discoveryVerified: true, discoverySuccess: true,
    sourceGroundingVerified: true, sourceGrounded: true, answerVerified: true, answerSuccess: true,
    ...overrides
  }
}

async function report(baseline, stellar) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm3-'))
  try {
    const b = path.join(dir, 'baseline.jsonl'), s = path.join(dir, 'stellar.jsonl')
    await fs.writeFile(b, baseline.map(r => JSON.stringify(r)).join('\n') + '\n')
    await fs.writeFile(s, stellar.map(r => JSON.stringify(r)).join('\n') + '\n')
    return await benchmarkReport(b, s)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

const better = { inputTokens: 30, toolCalls: 2, firstRelevantMs: 200 }

test('BM-3: too few repetitions cannot pass, however large the gain', async () => {
  const reps = [1, 2]
  const r = await report(reps.map(i => row('t', i)), reps.map(i => row('t', i, better)))
  assert.ok(r.delta.inputTokenReductionPct >= 20)
  assert.equal(r.acceptance.minimumRepetitions, false)
  assert.deepEqual(r.repetitions, { minimumRequired: MIN_REPETITIONS, minimumObserved: 2, perTask: { t: 2 }, met: false })
  assert.equal(r.efficiencyPass, false)
  assert.equal(r.overallPass, false)
})

test('BM-3: a gain whose interval reaches below the threshold does not pass', async () => {
  // Point estimate ~ 27% (passes 20%), but one task regresses and one barely improves.
  const stellarTokens = { a: [10, 15, 20], b: [115, 120, 125], c: [80, 75, 85] }
  const baseline = [], stellar = []
  for (const [task, tokens] of Object.entries(stellarTokens)) tokens.forEach((t, i) => {
    baseline.push(row(task, i + 1)); stellar.push(row(task, i + 1, { ...better, inputTokens: t }))
  })
  const r = await report(baseline, stellar)
  assert.ok(r.delta.inputTokenReductionPct >= 20, `point estimate ${r.delta.inputTokenReductionPct}`)
  const interval = r.confidence.intervals.overallInputTokens
  assert.ok(interval.low < 20 && interval.high > interval.low)
  assert.equal(r.acceptance.overallInputTokens, false)
  assert.equal(r.efficiencyPass, false)
  // The consistent gains still pass their own gates.
  assert.equal(r.acceptance.toolCalls, true)
  assert.equal(r.acceptance.minimumRepetitions, true)
})

test('BM-3: a consistent gain over enough repetitions passes, and the report is deterministic', async () => {
  const baseline = [], stellar = []
  for (const task of ['a', 'b', 'c']) for (const rep of [1, 2, 3]) {
    baseline.push(row(task, rep)); stellar.push(row(task, rep, { ...better, inputTokens: 28 + rep }))
  }
  const first = await report(baseline, stellar)
  assert.equal(first.efficiencyPass, true)
  assert.equal(first.overallPass, true)
  for (const gate of ['overallInputTokens', 'navigationInputTokens', 'toolCalls', 'firstRelevantTime']) assert.ok(first.confidence.intervals[gate].low != null)
  const second = await report(baseline, stellar)
  assert.deepEqual(second.confidence, first.confidence)
})

test('BM-3: benchmark run defaults to 3 repetitions and needs --exploratory for fewer', async () => {
  const bin = fileURLToPath(new URL('../bin/stellar.js', import.meta.url))
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm3-cli-'))
  try {
    const env = { ...process.env, STELLAR_DATA_DIR: path.join(dir, 'data') }
    await assert.rejects(run(process.execPath, [bin, 'benchmark', 'run', dir, '--agent', 'codex', '--repeat', '1'], { env }),
      err => err.code === 2 && /below the 3 repetitions/.test(err.stderr) && /--exploratory/.test(err.stderr))
    await assert.rejects(run(process.execPath, [bin, 'benchmark', 'run', dir, '--agent', 'codex', '--repeat', '0'], { env }), err => /positive integer/.test(err.stderr))
    // With --exploratory the repeat check passes; it then fails later, on the missing project.
    await assert.rejects(run(process.execPath, [bin, 'benchmark', 'run', dir, '--agent', 'codex', '--repeat', '1', '--exploratory'], { env }), err => !/repetitions/.test(err.stderr))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
