import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runBenchmark } from '../src/benchmark/runner.js'
import { writeBenchmarkReport } from '../src/benchmark/report.js'
import { portablePath, resolvePortablePath } from '../src/benchmark/portable-path.js'
import { initializeProject } from '../src/core/project.js'
import { syncProject } from '../src/indexer/sync.js'
import { makeWorkspace } from './helpers.js'

// DC-3: manifest.json and report.json recorded absolute local paths (naming the user) and
// were committed under validation/. They now hold run-relative or ~/ paths.

const FAKE_CODEX = `#!/usr/bin/env node
const a = process.argv.slice(2)
if (a.includes('--version')) { console.log('codex fake 1.0'); process.exit(0) }
if (a.includes('--help')) { console.log('--json --sandbox --ephemeral --ignore-user-config --ignore-rules'); process.exit(0) }
const emit = o => console.log(JSON.stringify(o))
emit({ type: 'thread.started', thread_id: 'x' })
emit({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: JSON.stringify({ summary: 'x', files: ['src/auth/AuthService.ts'], symbols: [] }) } })
emit({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 } })
`

test('DC-3: portablePath round-trips run-relative and home paths', () => {
  const home = process.env.HOME
  try {
    process.env.HOME = '/home/someone'
    assert.equal(portablePath('/runs/r1/baseline.jsonl', '/runs/r1'), 'baseline.jsonl')
    assert.equal(portablePath('/home/someone/repo/tasks.json', '/runs/r1'), '~/repo/tasks.json')
    assert.equal(portablePath('/tmp/x/tasks.json'), '/tmp/x/tasks.json')
    assert.equal(resolvePortablePath('~/repo/tasks.json'), '/home/someone/repo/tasks.json')
    assert.equal(resolvePortablePath('baseline.jsonl', '/runs/r1'), '/runs/r1/baseline.jsonl')
    assert.equal(resolvePortablePath('/abs/old.json', '/runs/r1'), '/abs/old.json')
  } finally {
    process.env.HOME = home
  }
})

test('DC-3: campaign output files carry no absolute local path and stay readable', async () => {
  const w = await makeWorkspace()
  const home = process.env.HOME
  try {
    await initializeProject(w.repo)
    await syncProject(w.repo, { dirs: w.dirs })
    const tasksFile = path.join(w.base, 'tasks.json')
    await fs.writeFile(tasksFile, JSON.stringify({ version: 1, tasks: [{ id: 'auth', enabled: true, category: 'navigation', prompt: 'Find login.', expectedFiles: ['src/auth/AuthService.ts'], expectedMatch: 'any' }] }))
    const fake = path.join(w.base, 'fake-codex.mjs')
    await fs.writeFile(fake, FAKE_CODEX)
    // Everything (project, task file, run) lives under this "home directory".
    process.env.HOME = w.base
    const outDir = path.join(w.base, 'runs', 'r1')
    const result = await runBenchmark({ projectRoot: w.repo, tasksFile, agent: 'codex', mode: 'both', outDir, stellarBin: path.resolve('bin/stellar.js'), env: { ...process.env, STELLAR_DATA_DIR: w.dirs.data, STELLAR_BENCH_CODEX_BIN: fake }, seed: '1' })
    await writeBenchmarkReport(result.files.baseline, result.files.stellar, { jsonFile: path.join(outDir, 'report.json') })

    for (const name of ['manifest.json', 'report.json']) {
      const text = await fs.readFile(path.join(outDir, name), 'utf8')
      assert.ok(!text.includes(w.base), `${name} must not contain the absolute path ${w.base}`)
    }
    const manifest = JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8'))
    assert.deepEqual(manifest.files, { baseline: 'baseline.jsonl', stellar: 'stellar.jsonl' })
    assert.equal(manifest.tasksFile, '~/tasks.json')
    assert.equal(manifest.projectRoot, '~/repo')
    const report = JSON.parse(await fs.readFile(path.join(outDir, 'report.json'), 'utf8'))
    assert.equal(report.baselineFile, 'baseline.jsonl')
    // Readers resolve the recorded paths back.
    assert.equal(resolvePortablePath(manifest.tasksFile, outDir), tasksFile)
    for (const file of Object.values(manifest.files)) await fs.access(resolvePortablePath(file, outDir))
  } finally {
    process.env.HOME = home
    await w.cleanup()
  }
})
