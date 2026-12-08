import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { initializeProject } from '../src/core/project.js'

const noLinks = code => async () => { throw Object.assign(new Error(`link: ${code}`), { code }) }

test('IX-6: init works on a filesystem without hard links', async () => {
  for (const code of ['EPERM', 'ENOTSUP', 'EXDEV']) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stellar-ix6-'))
    try {
      const first = await initializeProject(root, { link: noLinks(code) })
      assert.equal(first.created, true, code)
      const onDisk = JSON.parse(await fs.readFile(path.join(root, '.stellar', 'project.json'), 'utf8'))
      assert.equal(onDisk.projectId, first.metadata.projectId, code)
      assert.deepEqual((await fs.readdir(path.join(root, '.stellar'))).filter(f => f.endsWith('.tmp')), [], code)
      const again = await initializeProject(root, { link: noLinks(code) })
      assert.equal(again.created, false, code)
      assert.equal(again.metadata.projectId, first.metadata.projectId, code)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  }
})

test('IX-6: without hard links, a concurrent init that lost the race reports the ID on disk', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stellar-ix6-'))
  try {
    const results = await Promise.all(Array.from({ length: 6 }, () => initializeProject(root, { link: noLinks('EPERM') })))
    const onDisk = JSON.parse(await fs.readFile(path.join(root, '.stellar', 'project.json'), 'utf8'))
    assert.equal(results.filter(r => r.created).length, 1)
    for (const r of results) assert.equal(r.metadata.projectId, onDisk.projectId)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('IX-6: other link errors are still reported', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stellar-ix6-'))
  try {
    await assert.rejects(initializeProject(root, { link: noLinks('EIO') }), { code: 'EIO' })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
