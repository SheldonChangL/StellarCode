import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadBenchmarkTasks } from '../src/benchmark/tasks.js'

// BM-5: benchmark/tasks.json was a pre-v1 array (signals only, no expectedFiles) that the
// runner could not load. Every bundled task file must be a loadable v1 file whose answer
// keys exist in the sample fixture it is written for.

const root = fileURLToPath(new URL('..', import.meta.url))
const benchmarkDir = path.join(root, 'benchmark')
const fixture = path.join(root, 'fixtures', 'sample')

test('BM-5: bundled benchmark task files are v1 and their answer keys exist', async () => {
  const files = (await fs.readdir(benchmarkDir)).filter(name => /^tasks.*\.json$/.test(name))
  assert.ok(files.length > 0, 'at least one example task file is bundled')
  assert.ok(!files.includes('tasks.json'), 'the pre-v1 tasks.json must stay removed')
  for (const name of files) {
    const raw = JSON.parse(await fs.readFile(path.join(benchmarkDir, name), 'utf8'))
    assert.equal(raw.version, 1, `${name} must declare version 1`)
    const { tasks } = await loadBenchmarkTasks(path.join(benchmarkDir, name))
    assert.ok(tasks.length > 0, `${name} has enabled tasks`)
    for (const task of tasks) {
      assert.ok(task.expectedFiles.length > 0, `${name} ${task.id} has an answer key`)
      for (const file of task.expectedFiles) await fs.access(path.join(fixture, file))
    }
  }
})
