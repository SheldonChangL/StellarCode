import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { seededTaskOrder, latinSquareOrder, DELIVERY_MODES } from '../src/benchmark/delivery.js'
import { conditionOrder, runBenchmark } from '../src/benchmark/runner.js'
import { initializeProject } from '../src/core/project.js'
import { syncProject } from '../src/indexer/sync.js'
import { makeWorkspace } from './helpers.js'

// BM-2: the Latin square rotated by repetition only, so within a repetition every task ran
// the conditions in the same order. Order is now shuffled per task from a recorded seed.

const modes = [...DELIVERY_MODES]
const taskIds = Array.from({ length: 30 }, (_, i) => `task-${i}`)

test('BM-2: the per-task order is a reproducible permutation', () => {
  for (const id of taskIds) {
    const order = seededTaskOrder(modes, '1234', id)
    assert.deepEqual([...order].sort(), [...modes].sort())
    assert.deepEqual(seededTaskOrder(modes, '1234', id), order)
  }
  assert.notDeepEqual(taskIds.map(id => seededTaskOrder(modes, '1', id)), taskIds.map(id => seededTaskOrder(modes, '2', id)))
})

test('BM-2: within one repetition, tasks do not all share the same first condition', () => {
  for (const r of [1, 2, 3]) {
    const firsts = new Set(taskIds.map((id, i) => conditionOrder(modes, 'delivery', i, r, { seed: '99', taskId: id })[0]))
    assert.equal(firsts.size, modes.length, `repetition ${r}: every condition should lead some task`)
  }
  const pair = ['baseline', 'stellar']
  const pairFirsts = new Set(taskIds.map((id, i) => conditionOrder(pair, 'both', i, 1, { seed: '99', taskId: id })[0]))
  assert.equal(pairFirsts.size, 2)
})

test('BM-2: across repetitions each condition takes each position once per task', () => {
  for (const [i, id] of taskIds.entries()) {
    const orders = [1, 2, 3].map(r => conditionOrder(modes, 'delivery', i, r, { seed: '7', taskId: id }))
    for (const mode of modes) assert.deepEqual(orders.map(o => o.indexOf(mode)).sort(), [0, 1, 2])
  }
})

test('BM-2: without a seed the previous schedule is unchanged', () => {
  assert.deepEqual(conditionOrder(modes, 'delivery', 5, 2), latinSquareOrder(modes, 2))
  assert.deepEqual(conditionOrder(['baseline', 'stellar'], 'both', 0, 1), ['stellar', 'baseline'])
  assert.deepEqual(conditionOrder(['baseline', 'stellar'], 'both', 1, 1), ['baseline', 'stellar'])
})

// Answers at once with the expected file and no tool use: enough for a campaign to run.
const FAKE_CODEX = `#!/usr/bin/env node
const a = process.argv.slice(2)
if (a.includes('--version')) { console.log('codex fake 1.0'); process.exit(0) }
if (a.includes('--help')) { console.log('--json --sandbox --ephemeral --ignore-user-config --ignore-rules'); process.exit(0) }
const emit = o => console.log(JSON.stringify(o))
emit({ type: 'thread.started', thread_id: 'x' })
emit({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: JSON.stringify({ summary: 'x', files: ['src/auth/AuthService.ts'], symbols: [] }) } })
emit({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 } })
`

async function readRows(files) {
  const rows = []
  for (const file of Object.values(files)) {
    for (const line of (await fs.readFile(file, 'utf8')).split('\n')) if (line.trim()) rows.push(JSON.parse(line))
  }
  return rows
}

test('BM-2: a campaign records its seed and replays the same schedule from it', async () => {
  const w = await makeWorkspace()
  try {
    await initializeProject(w.repo)
    await syncProject(w.repo, { dirs: w.dirs })
    const tasksFile = path.join(w.base, 'tasks.json')
    const tasks = ['a', 'b', 'c', 'd'].map(id => ({ id, enabled: true, category: 'navigation', prompt: `Find login ${id}.`, expectedFiles: ['src/auth/AuthService.ts'], expectedMatch: 'any' }))
    await fs.writeFile(tasksFile, JSON.stringify({ version: 1, tasks }, null, 2))
    const fake = path.join(w.base, 'fake-codex.mjs')
    await fs.writeFile(fake, FAKE_CODEX)
    const env = { ...process.env, STELLAR_DATA_DIR: w.dirs.data, STELLAR_BENCH_CODEX_BIN: fake }
    const run = async (name, seed) => runBenchmark({ projectRoot: w.repo, tasksFile, agent: 'codex', mode: 'both', outDir: path.join(w.base, name), stellarBin: path.resolve('bin/stellar.js'), env, seed })

    const first = await run('first', null)
    assert.match(first.manifest.orderSeed, /^\d+$/)
    const rows = await readRows(first.files)
    assert.equal(rows.length, 8)
    assert.ok(rows.every(row => row.orderSeed === first.manifest.orderSeed))
    const schedule = rs => Object.fromEntries(rs.map(row => [`${row.taskId}/${row.mode}`, row.conditionOrder]))
    for (const task of tasks) {
      const expected = conditionOrder(['baseline', 'stellar'], 'both', 0, 1, { seed: first.manifest.orderSeed, taskId: task.id })
      assert.equal(schedule(rows)[`${task.id}/${expected[0]}`], 1)
      assert.equal(schedule(rows)[`${task.id}/${expected[1]}`], 2)
    }

    const replay = await run('replay', first.manifest.orderSeed)
    assert.equal(replay.manifest.orderSeed, first.manifest.orderSeed)
    assert.deepEqual(schedule(await readRows(replay.files)), schedule(rows))
  } finally {
    await w.cleanup()
  }
})
