import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { registerProject, listProjects } from '../src/storage/registry.js'

const execFileAsync = promisify(execFile)
const registryModule = new URL('../src/storage/registry.js', import.meta.url).href

// Each child process registers the same repository path under its own project ID, the way
// two `stellar init` runs (or init racing the MCP server) can after .stellar was deleted.
const child = `
const { registerProject } = await import(process.argv[1])
const [root, dataDir, projectId] = process.argv.slice(2)
const dirs = { data: dataDir, cache: dataDir + '/cache', logs: dataDir + '/logs' }
for (let i = 0; i < 15; i++) await registerProject(root, { projectId }, { dirs })
`

test('QS-6 concurrent registrations of one path under different IDs all succeed', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'stellar-qs6-'))
  try {
    const root = path.join(base, 'repo')
    const data = path.join(base, 'data')
    await fs.mkdir(root)
    // Create the registry first so every child races on the same, already-migrated file.
    await registerProject(root, { projectId: 'seed' }, { dirs: { data, cache: path.join(data, 'cache'), logs: path.join(data, 'logs') } })
    const ids = Array.from({ length: 6 }, () => crypto.randomUUID())
    const results = await Promise.allSettled(ids.map(id =>
      execFileAsync(process.execPath, ['--no-warnings', '--input-type=module', '-e', child, registryModule, root, data, id])
    ))
    const failures = results.filter(r => r.status === 'rejected').map(r => r.reason.stderr || String(r.reason))
    assert.deepEqual(failures, [])
    const rows = (await listProjects({ dirs: { data, cache: path.join(data, 'cache'), logs: path.join(data, 'logs') } })).filter(r => r.repo_path === path.resolve(root))
    assert.equal(rows.length, 1)
    assert.ok(ids.includes(rows[0].project_id))
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})
