import test from 'node:test'
import assert from 'node:assert/strict'
import { codeOnly } from '../src/query/semantic-seed.js'

test('QS-3 comparisons between > and < are code, not JSX text', () => {
  const text = codeOnly('if (count > limit && retry < max) scheduleRetry(count)')
  assert.match(text, /limit/)
  assert.match(text, /retry/)
  assert.match(text, /scheduleRetry/)
  assert.match(codeOnly('return a > b ? clampValue(a) : b < c', 'src/x.jsx'), /clampValue/)
})

test('QS-3 JSX and HTML text nodes are still removed', () => {
  for (const [source, file] of [
    ['return <p className="x">Voucher expired</p>', 'src/Page.tsx'],
    ['return <>Voucher expired</>', 'src/Page.jsx'],
    ['<div><span>Voucher expired</span></div>', 'index.html'],
    ['return <Button onClick={go}>Voucher expired</Button>', null]
  ]) {
    const text = codeOnly(source, file)
    assert.ok(!/expired/i.test(text), `${file}: ${text}`)
  }
  assert.match(codeOnly('return <Button onClick={redeemVoucher}>Redeem</Button>', 'a.tsx'), /redeemVoucher/)
})

test('QS-3 files that cannot hold markup keep generics and comparisons', () => {
  const ts = codeOnly('const cache = new Map<string, number>(); if (size > maxEntries) evictOldest(cache)', 'src/cache.ts')
  assert.match(ts, /evictOldest/)
  assert.match(ts, /maxEntries/)
  assert.match(codeOnly('if total > limit and retry < max: back_off(retry)', 'svc/retry.py'), /back_off/)
})
