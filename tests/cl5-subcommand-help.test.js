import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const bin = fileURLToPath(new URL('../bin/stellar.js', import.meta.url))

// CL-5: `stellar init --help` initialized the current directory, because positional()
// treats an unknown `--flag` as taking a value. `--help`/`-h` after any command must only
// print that command's usage and touch nothing.

async function stellar(cwd, dataDir, ...args) {
  return run(process.execPath, [bin, ...args], { cwd, env: { ...process.env, STELLAR_DATA_DIR: dataDir } })
}

async function sandbox() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cl5-'))
  const repo = path.join(base, 'repo')
  const data = path.join(base, 'data')
  await fs.mkdir(repo)
  return { base, repo, data, cleanup: () => fs.rm(base, { recursive: true, force: true }) }
}

const exists = p => fs.access(p).then(() => true, () => false)

for (const flag of ['--help', '-h']) {
  test(`CL-5: init ${flag} prints init usage and does not initialize`, async () => {
    const s = await sandbox()
    try {
      const { stdout } = await stellar(s.repo, s.data, 'init', flag)
      assert.match(stdout, /stellar init \[path\]/)
      assert.doesNotMatch(stdout, /stellar benchmark/)
      assert.doesNotMatch(stdout, /Initialized/)
      assert.equal(await exists(path.join(s.repo, '.stellar')), false)
      assert.equal(await exists(s.data), false)
    } finally {
      await s.cleanup()
    }
  })
}

test('CL-5: init <path> --help does not initialize that path either', async () => {
  const s = await sandbox()
  try {
    const target = path.join(s.repo, 'sub')
    await fs.mkdir(target)
    const { stdout } = await stellar(s.repo, s.data, 'init', target, '--help')
    assert.match(stdout, /stellar init \[path\]/)
    assert.equal(await exists(path.join(target, '.stellar')), false)
  } finally {
    await s.cleanup()
  }
})

test('CL-5: other commands show only their own usage lines', async () => {
  const s = await sandbox()
  try {
    const search = (await stellar(s.repo, s.data, 'search', '--help')).stdout
    assert.match(search, /stellar search <query>/)
    assert.doesNotMatch(search, /stellar init/)
    const bench = (await stellar(s.repo, s.data, 'benchmark', 'run', '-h')).stdout
    assert.match(bench, /stellar benchmark run /)
    assert.doesNotMatch(bench, /stellar benchmark report/)
    const benchAll = (await stellar(s.repo, s.data, 'benchmark', '--help')).stdout
    assert.match(benchAll, /stellar benchmark run /)
    assert.match(benchAll, /stellar benchmark report /)
    assert.equal(await exists(s.data), false)
  } finally {
    await s.cleanup()
  }
})

test('CL-5: unknown command with --help still reports the unknown command', async () => {
  const s = await sandbox()
  try {
    await assert.rejects(stellar(s.repo, s.data, 'nope', '--help'), err => err.code === 2 && /Unknown command: nope/.test(err.stderr))
  } finally {
    await s.cleanup()
  }
})
