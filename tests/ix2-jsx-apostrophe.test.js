import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseFile } from '../src/indexer/parser.js'

// IX-2: an apostrophe in JSX text (`Don't`) opened a quoted string that never closed,
// so every declaration after it disappeared. ' and " strings cannot span a raw newline.

async function parse(name, source, language = 'JavaScript') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ix2-'))
  const absPath = path.join(dir, path.basename(name))
  await fs.writeFile(absPath, source)
  try {
    return await parseFile({ absPath, path: name, fileId: name, language, isTest: false })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

const names = parsed => parsed.symbols.map(s => s.qualifiedName)

test('IX-2: JSX apostrophe does not hide later symbols', async () => {
  const src = [
    'export function Banner() {',
    '  return <p>Don\'t panic</p>',
    '}',
    '',
    'export function Footer() {',
    '  return <footer>It\'s here</footer>',
    '}',
    '',
    'export const helper = () => {',
    '  return 1',
    '}',
    ''
  ].join('\n')
  const parsed = await parse('src/Banner.jsx', src)
  assert.deepEqual(names(parsed).sort(), ['Banner', 'Footer', 'helper'])
  const byName = Object.fromEntries(parsed.symbols.map(s => [s.name, s]))
  assert.equal(byName.Banner.startLine, 1)
  assert.equal(byName.Banner.endLine, 3)
  assert.equal(byName.Footer.startLine, 5)
  assert.equal(byName.Footer.endLine, 7)
  assert.equal(byName.helper.startLine, 9)
  assert.equal(byName.helper.endLine, 11)
})

test('IX-2: double-quote in JSX text does not hide later symbols', async () => {
  const src = 'export function Q() {\n  return <p>6" tall</p>\n}\n\nexport function After() {\n  return 2\n}\n'
  assert.deepEqual(names(await parse('src/q.jsx', src)).sort(), ['After', 'Q'])
})

test('IX-2: real multi-line strings still mask their content', async () => {
  // Template literals and backslash-continued strings legitimately span lines.
  const src = [
    'const t = `',
    'function fakeInTemplate() {}',
    '`',
    'const s = "line one \\',
    'function fakeInContinuation() {}"',
    'export function real() {',
    '  return t + s',
    '}',
    ''
  ].join('\n')
  const parsed = await parse('src/t.js', src)
  assert.deepEqual(names(parsed), ['real'])
  assert.equal(parsed.symbols[0].startLine, 6)
  assert.equal(parsed.symbols[0].endLine, 8)
})

test('IX-2: CRLF files keep strings and line numbers right', async () => {
  const src = [
    'export function Banner() {',
    '  return <p>Don\'t panic</p>',
    '}',
    'const s = "one \\',
    'function fakeInContinuation() {}"',
    'export function last() {',
    '  return s',
    '}',
    ''
  ].join('\r\n')
  const parsed = await parse('src/crlf.jsx', src)
  assert.deepEqual(names(parsed), ['Banner', 'last'])
  assert.equal(parsed.symbols[1].startLine, 6)
  assert.equal(parsed.symbols[1].endLine, 8)
})
