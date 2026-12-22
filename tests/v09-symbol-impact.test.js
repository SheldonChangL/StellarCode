import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { initializeProject } from '../src/core/project.js'
import { syncProject } from '../src/indexer/sync.js'
import { impact } from '../src/query/query-service.js'

const run = promisify(execFile)

// v0.9: `stellar impact` answered "who imports this file" with a 50-file cut-off, so a symbol
// behind an index.ts re-export, a workspace package import or a long user list was missed
// (validation/v0.9/IMPACT_PHASE0_RESULT.md). It now lists the users of the symbol itself.

const USERS = 60
const files = {
  'packages/core/package.json': JSON.stringify({ name: '@demo/core', exports: { '.': { types: './dist/index.d.ts' }, './util': { types: './dist/util/index.d.ts' } } }),
  'packages/core/src/index.ts': "export * from './format'\nexport { default as Banner } from './Banner'\nexport { Box } from './Box'\n",
  'packages/core/src/format.ts': 'export function formatDate(d: Date): string { return d.toISOString() }\nexport function formatName(n: string): string { return n.trim() }\n',
  'packages/core/src/Banner.tsx': 'const Banner = () => null\nexport default Banner\n',
  'packages/core/src/util/index.ts': 'export function clamp(n: number): number { return Math.max(0, n) }\n',
  'packages/core/src/Box.ts': 'export class Box {\n  width = 0\n  copyFrom(other: Box): Box { this.width = other.width; return this }\n}\n',
  'packages/app/package.json': JSON.stringify({ name: '@demo/app' }),
  'packages/app/src/a.ts': "import { formatDate } from '@demo/core'\nexport const stamp = () => formatDate(new Date())\n",
  'packages/app/src/b.ts': "import { formatName } from '@demo/core'\nexport const label = () => formatName(' a ')\n",
  'packages/app/src/c.ts': "import { clamp } from '@demo/core/util'\nexport const bound = () => clamp(-1)\n",
  'packages/app/src/d.tsx': "import { Banner } from '@demo/core'\nexport const Page = () => Banner()\n",
  'packages/app/src/e.ts': 'export function copyAll(target: any, source: any) { target.copyFrom(source) }\n',
  'packages/app/src/legacy.ts': 'function formatDate(value: string) { return value }\nexport const old = () => formatDate("x")\n',
  'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } })
}
for (let i = 0; i < USERS; i++) files[`packages/app/src/many/u${i}.ts`] = `import { formatDate } from '@demo/core'\nexport const f${i} = () => formatDate(new Date(${i}))\n`

async function workspace() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'stellar-impact-'))
  const repo = path.join(base, 'repo')
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true })
    await fs.writeFile(path.join(repo, file), text)
  }
  await run('git', ['-C', repo, 'init', '-q'])
  await run('git', ['-C', repo, 'add', '.'])
  await run('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'fixture'])
  const dirs = { data: path.join(base, 'data'), cache: path.join(base, 'cache'), logs: path.join(base, 'logs') }
  await initializeProject(repo, { dirs })
  await syncProject(repo, { dirs, force: true })
  return { repo, dirs, cleanup: () => fs.rm(base, { recursive: true, force: true }) }
}

const direct = result => result.nodes.filter(n => n.depth === 1).map(n => n.path)

test('v0.9 impact: users of a symbol through a workspace package and an index re-export, none cut off', async () => {
  const w = await workspace()
  try {
    const result = await impact(w.repo, 'packages/core/src/format.ts#formatDate', { dirs: w.dirs, depth: 1 })
    assert.equal(result.mode, 'symbol')
    assert.equal(result.symbol.name, 'formatDate')
    const users = direct(result)
    assert.ok(users.includes('packages/app/src/a.ts'))
    assert.equal(users.filter(p => p.startsWith('packages/app/src/many/')).length, USERS)
    assert.ok(!users.includes('packages/app/src/b.ts'), 'a file that imports another export of the same module is not a user')
    assert.equal(result.truncated, false)
  } finally { await w.cleanup() }
})

test('v0.9 impact: a bare name prefers the exported declaration and lists the others', async () => {
  const w = await workspace()
  try {
    const result = await impact(w.repo, 'formatDate', { dirs: w.dirs, depth: 1 })
    assert.equal(result.target, 'packages/core/src/format.ts')
    assert.deepEqual(result.alternatives.map(a => a.target), ['packages/app/src/legacy.ts#formatDate'])
  } finally { await w.cleanup() }
})

test('v0.9 impact: a workspace subpath import and a default re-export resolve to source', async () => {
  const w = await workspace()
  try {
    assert.ok(direct(await impact(w.repo, 'packages/core/src/util/index.ts#clamp', { dirs: w.dirs, depth: 1 })).includes('packages/app/src/c.ts'))
    // Whole-file mode reaches users behind the index.ts re-export too.
    assert.ok(direct(await impact(w.repo, 'packages/core/src/Banner.tsx', { dirs: w.dirs, depth: 1 })).includes('packages/app/src/d.tsx'))
  } finally { await w.cleanup() }
})

test('v0.9 impact: a method call on an untyped receiver is listed by name and marked', async () => {
  const w = await workspace()
  try {
    const result = await impact(w.repo, 'packages/core/src/Box.ts#Box.copyFrom', { dirs: w.dirs, depth: 1 })
    const byName = result.nodes.find(n => n.path === 'packages/app/src/e.ts')
    assert.ok(byName, 'the untyped call site is listed')
    assert.equal(byName.confidence, 'name')
    assert.deepEqual(byName.via, ['member-name'])
    assert.equal(result.directByNameOnly >= 1, true)
  } finally { await w.cleanup() }
})
