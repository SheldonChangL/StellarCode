import test from 'node:test'
import assert from 'node:assert/strict'
import { codeOnly } from '../src/query/semantic-seed.js'

const CLASS = 'class Tokenizer { #secret = 1; refreshToken() { return this.#rotate(this.#secret) && validateSession() } }'

test('QS-4 JS/TS private fields and methods are code, not comments', () => {
  for (const file of ['src/auth/Tokenizer.ts', 'src/auth/Tokenizer.js', 'src/auth/Tokenizer.tsx', null]) {
    const text = codeOnly(CLASS, file)
    assert.match(text, /refreshToken/, String(file))
    assert.match(text, /validateSession/, String(file))
    assert.match(text, /#rotate/, String(file))
  }
})

test('QS-4 hash comments are still removed where they are comments', () => {
  assert.ok(!/voucher/.test(codeOnly('return redeem(x)  #voucher note', 'svc/redeem.py')))
  assert.match(codeOnly('return redeem(x)  # voucher note', 'svc/redeem.py'), /redeem/)
  assert.ok(!/expired/.test(codeOnly('run_job  # expired tokens', 'scripts/cron.sh')))
  // Unknown file: only `# ` comments go.
  const unknown = codeOnly('call_api(x)  # voucher note\nthis.#keep()', null)
  assert.ok(!/voucher/.test(unknown), unknown)
  assert.match(unknown, /#keep/)
})
