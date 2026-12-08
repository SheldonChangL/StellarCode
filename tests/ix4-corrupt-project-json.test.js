import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { initializeProject, readProjectMetadata } from '../src/core/project.js'

// IX-4: a corrupt .stellar/project.json made `init` return a fresh projectId that was never
// written (the `wx` write hit EEXIST and was ignored), so the index went under an ID that
// no later command could find. Corrupt metadata must fail loudly instead.

async function repoWith(contents) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ix4-'))
  if (contents !== undefined) {
    await fs.mkdir(path.join(root, '.stellar'))
    await fs.writeFile(path.join(root, '.stellar', 'project.json'), contents)
  }
  return root
}

const CORRUPT = {
  'truncated JSON': '{"projectId": "abc',
  'empty file': '',
  'JSON null': 'null',
  'array': '[]',
  'no projectId': '{"schemaVersion": 1}',
  'non-string projectId': '{"projectId": 42, "schemaVersion": 1}'
}

for (const [label, contents] of Object.entries(CORRUPT)) {
  test(`IX-4: init refuses a corrupt project.json (${label}) and leaves it untouched`, async () => {
    const root = await repoWith(contents)
    try {
      for (const dryRun of [false, true]) {
        await assert.rejects(initializeProject(root, { dryRun }), { code: 'PROJECT_METADATA_INVALID' })
      }
      assert.equal(await fs.readFile(path.join(root, '.stellar', 'project.json'), 'utf8'), contents)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  test(`IX-4: reading a corrupt project.json (${label}) is PROJECT_METADATA_INVALID`, async () => {
    const root = await repoWith(contents)
    try {
      await assert.rejects(readProjectMetadata(root), { code: 'PROJECT_METADATA_INVALID' })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
}

test('IX-4: init still creates metadata when none exists, and returns what is on disk', async () => {
  const root = await repoWith(undefined)
  try {
    const first = await initializeProject(root)
    assert.equal(first.created, true)
    const onDisk = JSON.parse(await fs.readFile(path.join(root, '.stellar', 'project.json'), 'utf8'))
    assert.equal(onDisk.projectId, first.metadata.projectId)
    const again = await initializeProject(root)
    assert.equal(again.created, false)
    assert.equal(again.metadata.projectId, first.metadata.projectId)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('IX-4: concurrent init calls agree on the projectId written to disk', async () => {
  const root = await repoWith(undefined)
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => initializeProject(root)))
    const onDisk = JSON.parse(await fs.readFile(path.join(root, '.stellar', 'project.json'), 'utf8'))
    for (const r of results) assert.equal(r.metadata.projectId, onDisk.projectId)
    assert.equal(results.filter(r => r.created).length, 1)
    assert.deepEqual(await fs.readdir(path.join(root, '.stellar')), ['project.json'])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
