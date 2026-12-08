import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseFile } from '../src/indexer/parser.js'

// IX-1: lineAt counted newlines from the start of the file for every symbol and import,
// and every symbol split the whole file again for its signature: quadratic on big files.

async function parse(name, source) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ix1-'))
  const absPath = path.join(dir, name)
  await fs.writeFile(absPath, source)
  try {
    return await parseFile({ absPath, path: name, fileId: name, language: 'JavaScript', isTest: false })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

test('IX-1: line numbers and signatures stay exact (LF, CRLF, no trailing newline)', async () => {
  for (const eol of ['\n', '\r\n']) {
    const src = [
      "import { a } from './a'",
      '',
      'export function first(x) {',
      '  return x',
      '}',
      'class Box {',
      '  open() {',
      '    return 1',
      '  }',
      '}',
      'export const n = 1',
      'export const last = () => {',
      '  return 2',
      '}'
    ].join(eol)
    const parsed = await parse('lines.js', src)
    const got = Object.fromEntries(parsed.symbols.map(s => [s.qualifiedName, [s.startLine, s.endLine, s.signature]]))
    assert.deepEqual(got.first, [3, 5, 'export function first(x) {'])
    assert.deepEqual(got.Box, [6, 10, 'class Box {'])
    assert.deepEqual(got['Box.open'], [7, 9, 'open() {'])
    assert.deepEqual(got.n, [11, 11, 'export const n = 1'])
    assert.deepEqual(got.last, [12, 14, 'export const last = () => {'])
    assert.equal(parsed.imports[0].line, 1)
  }
})

test('IX-1: a large file parses in roughly linear time', async () => {
  let src = ''
  const blocks = 2000
  for (let i = 0; i < blocks; i++) {
    src += `export function f${i}(a) {\n  return a + ${i}\n}\nclass C${i} {\n  m${i}() {\n    return 1\n  }\n}\nexport const v${i} = 1\n`
  }
  const started = performance.now()
  const parsed = await parse('big.js', src)
  const elapsed = performance.now() - started
  assert.equal(parsed.symbols.filter(s => s.kind === 'function').length, blocks)
  const last = parsed.symbols.find(s => s.name === `f${blocks - 1}`)
  assert.equal(last.startLine, (blocks - 1) * 9 + 1)
  // Quadratic code took ~6 s here; linear-ish code takes a few hundred ms.
  assert.ok(elapsed < 3000, `parse took ${elapsed.toFixed(0)} ms`)
})
