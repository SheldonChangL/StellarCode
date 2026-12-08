import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const root = fileURLToPath(new URL('..', import.meta.url))

// DC-2: the validation scripts hard-coded one developer's home directory. The repo root is
// now derived from the script location (or STELLAR_ROOT) and the private holdout checkout
// comes from HOLDOUT_DIR, with a clear stop when it is not set.

async function scripts() {
  const out = []
  for (const dir of await fs.readdir(path.join(root, 'validation'))) {
    let names = []
    try { names = await fs.readdir(path.join(root, 'validation', dir)) } catch { continue }
    for (const name of names) if (/^run.*\.sh$/.test(name)) out.push(path.join(root, 'validation', dir, name))
  }
  return out
}

const skip = process.platform === 'win32' ? 'POSIX sh scripts' : false

test('DC-2: validation scripts contain no home-directory path', async () => {
  const files = await scripts()
  assert.ok(files.length >= 5)
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8')
    assert.doesNotMatch(text, /\/Users\/[\w.-]+|\/home\/[\w.-]+/, path.relative(root, file))
  }
})

test('DC-2: scripts stop with a clear message when HOLDOUT_DIR is unset', { skip }, async () => {
  for (const file of await scripts()) {
    const text = await fs.readFile(file, 'utf8')
    if (!text.includes('HOLDOUT_DIR')) continue
    await run('sh', ['-n', file])
    // MODEL: followup/run.sh requires it before reaching HOLDOUT_DIR.
    const env = { ...process.env, MODEL: 'test-model' }; delete env.HOLDOUT_DIR
    await assert.rejects(run('sh', [file, 'repo', 'stage', '3', ''], { env }), err => {
      assert.match(err.stderr, /set HOLDOUT_DIR to the private holdout checkout/, path.relative(root, file))
      return true
    })
  }
})

test('DC-2: STELLAR_ROOT defaults to this checkout and can be overridden', { skip }, async () => {
  for (const file of await scripts()) {
    const line = (await fs.readFile(file, 'utf8')).split('\n').find(l => l.startsWith('STELLAR_ROOT='))
    assert.ok(line, path.relative(root, file))
    const evaluate = env => run('sh', ['-c', `${line}\necho "$STELLAR_ROOT"`, file], { env }).then(r => r.stdout.trim())
    const env = { ...process.env }; delete env.STELLAR_ROOT
    assert.equal(await fs.realpath(await evaluate(env)), await fs.realpath(root))
    assert.equal(await evaluate({ ...env, STELLAR_ROOT: '/opt/stellar' }), '/opt/stellar')
  }
})
