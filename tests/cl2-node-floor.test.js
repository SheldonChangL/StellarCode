import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { copyDatabase } from '../src/benchmark/snapshot.js'

// CL-2: engines said >=22.5, but node:sqlite needs a flag before 22.13, and the benchmark
// snapshot imported sqlite.backup, which 22.13 does not have: the whole CLI failed to load.

test('CL-2: engines starts at the first Node with unflagged node:sqlite', async () => {
  const pkg = JSON.parse(await fs.readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
  assert.equal(pkg.engines.node, '^22.13.0 || >=23.4.0')
  const ci = await fs.readFile(fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url)), 'utf8')
  assert.match(ci, /node: \['22\.13\.0'/, 'CI must test the oldest supported Node')
})

for (const [label, options] of [['backup()', {}], ['VACUUM INTO fallback', { backup: undefined }]]) {
  test(`CL-2: copyDatabase makes a consistent copy via ${label}`, async () => {
    if (label === 'backup()' && typeof (await import('node:sqlite')).backup !== 'function') return
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cl2-'))
    try {
      const sourceFile = path.join(dir, 'source.db'), copyFile = path.join(dir, 'copy.db')
      const writer = new DatabaseSync(sourceFile)
      writer.exec('PRAGMA journal_mode=WAL; CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t (v) VALUES (\'a\'), (\'b\'), (\'c\')')
      writer.close()
      const source = new DatabaseSync(sourceFile, { readOnly: true })
      try { await copyDatabase(source, copyFile, options) } finally { source.close() }
      const copy = new DatabaseSync(copyFile, { readOnly: true })
      try { assert.deepEqual(copy.prepare('SELECT v FROM t ORDER BY id').all().map(r => r.v), ['a', 'b', 'c']) } finally { copy.close() }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
}
