import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initializeProject } from '../src/core/project.js'
import { syncProject } from '../src/indexer/sync.js'
import { searchProject } from '../src/query/query-service.js'
import { listProjects } from '../src/storage/registry.js'
import { makeWorkspace } from './helpers.js'

// Another process (the MCP server indexing, `stellar init`, the UI) holding the registry's
// write lock must not make a plain query wait for it and fail with "database is locked".
test('QS-5 a query succeeds while another connection holds the registry write lock', async () => {
  const w = await makeWorkspace()
  let other = null
  try {
    await initializeProject(w.repo)
    await syncProject(w.repo, { dirs: w.dirs, force: true })
    other = new DatabaseSync(path.join(w.dirs.data, 'registry.db'), { timeout: 0 })
    other.exec('BEGIN IMMEDIATE')
    const started = Date.now()
    const hits = await searchProject(w.repo, 'login', { dirs: w.dirs, sync: false, limit: 5 })
    assert.ok(hits.length > 0)
    assert.ok(Date.now() - started < 2000, 'the query waited for the registry lock')
  } finally {
    try { other?.exec('ROLLBACK') } catch {}
    other?.close()
    await w.cleanup()
  }
})

test('QS-5 queries leave the registry row untouched', async () => {
  const w = await makeWorkspace()
  try {
    await initializeProject(w.repo)
    await syncProject(w.repo, { dirs: w.dirs, force: true })
    const before = (await listProjects({ dirs: w.dirs }))[0]
    await new Promise(resolve => setTimeout(resolve, 20))
    await searchProject(w.repo, 'login', { dirs: w.dirs, sync: false, limit: 5 })
    const after = (await listProjects({ dirs: w.dirs }))[0]
    assert.equal(after.last_seen_at, before.last_seen_at)
  } finally {
    await w.cleanup()
  }
})
