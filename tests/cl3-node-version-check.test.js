import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { isSupportedNode, unsupportedNodeMessage } from '../src/core/node-version.js'

const run = promisify(execFile)
const bin = fileURLToPath(new URL('../bin/stellar.js', import.meta.url))

// CL-3: on an unsupported Node the CLI died with ERR_UNKNOWN_BUILTIN_MODULE and an internal
// stack trace. It now checks the version first and says what to upgrade to.

test('CL-3: version floor matches package.json engines', async () => {
  for (const v of ['v22.13.0', 'v22.20.1', 'v23.4.0', 'v24.0.0', 'v25.2.1']) assert.equal(isSupportedNode(v), true, v)
  for (const v of ['v18.20.0', 'v20.10.0', 'v22.5.0', 'v22.12.0', 'v23.0.0', 'v23.3.0', 'garbage']) assert.equal(isSupportedNode(v), false, v)
  const pkg = JSON.parse(await fs.readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
  assert.equal(pkg.engines.node, '^22.13.0 || >=23.4.0', 'update src/core/node-version.js together with engines')
  const message = unsupportedNodeMessage('v20.10.0')
  assert.match(message, /22\.13\+/)
  assert.match(message, /v20\.10\.0/)
})

test('CL-3: the supported runtime starts normally', async () => {
  const { stdout } = await run(process.execPath, [bin, '--version'])
  assert.match(stdout, /StellarCode \d+\.\d+\.\d+/)
})

// Runs the real CLI under an older Node when the machine has one (set STELLAR_TEST_OLD_NODE
// or rely on a node binary on PATH whose version is below the floor).
test('CL-3: an unsupported Node gets an upgrade message, not a stack trace', async t => {
  const candidates = [process.env.STELLAR_TEST_OLD_NODE, '/usr/local/bin/node', '/usr/bin/node'].filter(Boolean)
  let oldNode = null
  for (const candidate of candidates) {
    try {
      const { stdout } = await run(candidate, ['--version'])
      if (!isSupportedNode(stdout.trim())) { oldNode = candidate; break }
    } catch {}
  }
  if (!oldNode) return t.skip('no unsupported Node available on this machine')
  await assert.rejects(run(oldNode, [bin, '--version']), err => {
    assert.equal(err.code, 1)
    assert.match(err.stderr, /StellarCode needs Node\.js 22\.13\+/)
    assert.doesNotMatch(err.stderr, /ERR_UNKNOWN_BUILTIN_MODULE|\n\s+at /)
    return true
  })
})
