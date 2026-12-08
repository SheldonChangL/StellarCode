import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const root = fileURLToPath(new URL('..', import.meta.url))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

// CL-1: without a `files` whitelist the npm package shipped validation results, agent and
// team settings (.claude, .team), tests and internal reports. Only the runtime and
// user-facing docs may be published, and the packed CLI must still run.

async function packedFiles() {
  const { stdout } = await run(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, maxBuffer: 20 * 1024 * 1024, shell: process.platform === 'win32' })
  return JSON.parse(stdout)[0].files.map(f => f.path)
}

test('CL-1: the package contains only runtime files and user docs', async () => {
  const files = await packedFiles()
  const top = new Set(files.map(f => f.split('/')[0]))
  for (const banned of ['validation', '.claude', '.team', '.github', 'tests', 'fixtures', 'design-pack', 'benchmark', 'scripts', 'AGENTS.md', 'CLAUDE.md', 'INVENTORY.md', 'SHA256SUMS.txt']) {
    assert.ok(!top.has(banned), `${banned} must not be published`)
  }
  for (const required of ['package.json', 'README.md', 'LICENSE', 'bin/stellar.js', 'src/cli.js', 'src/web/public/index.html']) {
    assert.ok(files.includes(required), `${required} must be published`)
  }
  const docs = files.filter(f => f.startsWith('docs/')).sort()
  assert.deepEqual(docs, ['docs/KNOWN_LIMITATIONS.md', 'docs/MCP_SETUP.md', 'docs/SECURITY.md'])
})

test('CL-1: every relative import in the package resolves inside the package', async () => {
  const files = new Set(await packedFiles())
  const missing = []
  for (const file of files) {
    if (!file.endsWith('.js')) continue
    const text = await fs.readFile(path.join(root, file), 'utf8')
    // Ignore comments (parser.js documents `export * from './m'` in one).
    const code = text.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
    for (const m of code.matchAll(/(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]))
      if (!files.has(target)) missing.push(`${file} -> ${m[1]}`)
    }
  }
  assert.deepEqual(missing, [])
})

test('CL-1: the packed CLI runs from an unpacked tarball', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cl1-'))
  try {
    const { stdout } = await run(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], { cwd: root, maxBuffer: 20 * 1024 * 1024, shell: process.platform === 'win32' })
    const tarball = path.join(dir, JSON.parse(stdout)[0].filename)
    await run('tar', ['-xzf', tarball, '-C', dir])
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package', 'package.json'), 'utf8'))
    const out = await run(process.execPath, [path.join(dir, 'package', 'bin', 'stellar.js'), '--version'])
    assert.match(out.stdout, new RegExp(pkg.version.replaceAll('.', '\\.')))
    const help = await run(process.execPath, [path.join(dir, 'package', 'bin', 'stellar.js'), 'init', '--help'])
    assert.match(help.stdout, /stellar init/)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
