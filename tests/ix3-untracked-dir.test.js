import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { initializeProject, readProjectMetadata } from '../src/core/project.js'
import { openProjectStore } from '../src/storage/project-store.js'
import { syncProject } from '../src/indexer/sync.js'
import { makeWorkspace } from './helpers.js'

const run = promisify(execFile)

// IX-3: `git status` collapses a new untracked folder to `?? newdir/` (no extension), so the
// git-clean fast path decided nothing changed and files in the new folder never got indexed.

async function indexedPaths(w) {
  const { db } = await openProjectStore(w.repo, await readProjectMetadata(w.repo), { dirs: w.dirs })
  const rows = db.prepare('SELECT path FROM files').all().map(r => r.path)
  db.close()
  return rows
}

for (const showUntracked of [null, 'no']) {
  test(`IX-3: files in a new untracked folder are indexed (status.showUntrackedFiles=${showUntracked ?? 'default'})`, async () => {
    const w = await makeWorkspace()
    try {
      if (showUntracked) await run('git', ['-C', w.repo, 'config', 'status.showUntrackedFiles', showUntracked])
      await initializeProject(w.repo, { dirs: w.dirs })
      await syncProject(w.repo, { dirs: w.dirs, force: true })
      await fs.mkdir(path.join(w.repo, 'src', 'brand', 'new'), { recursive: true })
      await fs.writeFile(path.join(w.repo, 'src', 'brand', 'new', 'feature.js'), 'export function brandNewFeature() {\n  return 1\n}\n')
      const result = await syncProject(w.repo, { dirs: w.dirs })
      assert.notEqual(result.fastPath, 'git-clean')
      assert.equal(result.added, 1)
      assert.ok((await indexedPaths(w)).includes('src/brand/new/feature.js'))
    } finally {
      await w.cleanup()
    }
  })
}

test('IX-3: an untracked folder with no source files still takes the fast path', async () => {
  const w = await makeWorkspace()
  try {
    await initializeProject(w.repo, { dirs: w.dirs })
    await syncProject(w.repo, { dirs: w.dirs, force: true })
    await fs.mkdir(path.join(w.repo, 'notes'), { recursive: true })
    await fs.writeFile(path.join(w.repo, 'notes', 'todo.txt'), 'nothing to index\n')
    const result = await syncProject(w.repo, { dirs: w.dirs })
    assert.equal(result.fastPath, 'git-clean')
  } finally {
    await w.cleanup()
  }
})
