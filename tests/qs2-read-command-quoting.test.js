import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { shellArg } from '../src/query/query-service.js'

const execFileAsync = promisify(execFile)

test('QS-2 plain paths stay unquoted so the usual read command is unchanged', () => {
  for (const p of ['src/auth/AuthService.ts', 'lib/a-b_c.d.js', 'pkg/@scope/x.ts']) assert.equal(shellArg(p), p)
})

test('QS-2 paths with shell metacharacters are single-quoted', () => {
  assert.equal(shellArg('src/$lib/a.ts'), "'src/$lib/a.ts'")
  assert.equal(shellArg("it's.js"), "'it'\\''s.js'")
  assert.equal(shellArg('a b.js'), "'a b.js'")
})

// The command is meant to be pasted into a shell by an agent: the shell must hand the
// exact path back, with nothing expanded or executed.
test('QS-2 a POSIX shell receives the exact path back', { skip: process.platform === 'win32' }, async () => {
  const paths = ['src/$lib/a.ts', 'src/routes/+page.svelte', "it's.js", 'a b.js', 'x`touch /tmp/qs2-should-not-exist`.js', 'x$(id).js', 'x;echo hi.js', 'x"y".js', 'x\\y.js', '*.js']
  for (const p of paths) {
    const { stdout } = await execFileAsync('/bin/sh', ['-c', `printf '%s' ${shellArg(p)}`], { env: { PATH: '/usr/bin:/bin', lib: 'EXPANDED' } })
    assert.equal(stdout, p, p)
  }
})
