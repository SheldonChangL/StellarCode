import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { initializeProject } from '../src/core/project.js'
import { syncProject } from '../src/indexer/sync.js'
import { contextForTask } from '../src/query/query-service.js'
import { makeWorkspace } from './helpers.js'

async function fixture(files) {
  const w = await makeWorkspace()
  for (const dir of ['src', 'tests', 'python']) await fs.rm(path.join(w.repo, dir), { recursive: true, force: true })
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(w.repo, file)), { recursive: true })
    await fs.writeFile(path.join(w.repo, file), text)
  }
  await initializeProject(w.repo)
  await syncProject(w.repo, { dirs: w.dirs, force: true })
  return w
}

// One clearly best file that imports a server action, and nothing else that matches: the
// action used to replace that single primary instead of joining it.
const FILES = {
  'src/components/InvoiceApprovalPanel.tsx': `import { persistRecord } from '../actions/persist'
export function InvoiceApprovalPanel({ invoiceId }) {
  const onApprove = () => persistRecord(invoiceId)
  return <button onClick={onApprove}>Approve invoice</button>
}
`,
  'src/actions/persist.ts': `export async function persistRecord(id) {
  return { id, saved: true }
}
`,
  'src/util/format.ts': `export function formatDate(d) { return d.toISOString() }
`
}

for (const options of [{ sync: false }, { sync: false, compact: true, depth: 1, withSource: true, maxFiles: 6, maxLines: 160, maxBytes: 12000 }]) {
  test(`QS-1 the top match stays primary when its action is added (${options.compact ? 'compact' : 'full'})`, async () => {
    const w = await fixture(FILES)
    try {
      const ctx = await contextForTask(w.repo, 'invoice approval panel approve button', { ...options, dirs: w.dirs, limit: 8 })
      const primaries = (ctx.primary ?? ctx.targets ?? []).map(entry => entry.path)
      assert.equal(primaries[0], 'src/components/InvoiceApprovalPanel.tsx', JSON.stringify(primaries))
      assert.ok(primaries.includes('src/actions/persist.ts'), JSON.stringify(primaries))
    } finally {
      await w.cleanup()
    }
  })
}
