import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseFile } from '../src/indexer/parser.js'

// IX-5: semantic extraction re-sliced the file from each class to the end, scanned every
// symbol per class and per module declaration, and scanned every function barrier per
// `this.` call: quadratic on big files.

async function parse(name, source) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ix5-'))
  const absPath = path.join(dir, name)
  await fs.writeFile(absPath, source)
  try {
    return await parseFile({ absPath, path: name, fileId: name, language: 'JavaScript', isTest: false })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function block(i) {
  return [
    `export function f${i}(a) {`,
    `  const x = g${i}(a)`,
    '  const t = new Thing()',
    `  return x.y(a) + helper.k + ${i}`,
    '}',
    `class C${i} extends B {`,
    '  field = new D()',
    '  constructor(p) { this.p = p }',
    `  m${i}(p) {`,
    '    this.q = p',
    '    const cb = function () { return this.nope() }',
    '    const o = { run() { return this.also() } }',
    `    return this.field.run(p) + this.m${i}(p)`,
    '  }',
    '  arrow = (z) => { return this.p.go(z) }',
    '}',
    `export const v${i} = () => f${i}(1)`,
    `let w${i} = 0`,
    `w${i} = 2`,
    `const repo${i} = { save(x) { return x }, find: async (id) => { return helper(id) } }`,
    ''
  ].join('\n')
}

test('IX-5: class facts, barriers and module values stay exact', async () => {
  const src = "import { helper, Thing } from './dep.js'\n" + block(0) + block(1)
  const { semantic, symbols } = await parse('small.js', src)
  const c1 = semantic.classes.find(c => c.name === 'C1')
  assert.deepEqual(c1.extends, ['B'])
  assert.deepEqual(c1.ctorParams, [{ name: 'p', type: null, index: 0 }])
  assert.deepEqual(c1.fields.map(f => f.name).sort(), ['arrow', 'field', 'p', 'q'])
  assert.equal(c1.fields.find(f => f.name === 'field').newClass, 'D')
  // Only direct methods of a class feed its fields.
  assert.ok(symbols.some(s => s.qualifiedName === 'repo1.save'))
  const calls = semantic.calls.map(c => `${c.caller}:${c.chain.join('.')}`)
  assert.ok(calls.includes('C1.m1:this.field.run'))
  assert.ok(calls.includes('C1.m1:this.m1'))
  // `this` inside an object-literal method is not the class instance.
  assert.ok(!calls.includes('C1.m1:this.also'))
  // An indexed module symbol binds itself; any other untyped module value is unknown.
  assert.ok(!semantic.values.some(v => v.name === 'v1'))
  assert.ok(semantic.values.some(v => v.name === 'w1' && v.unknown))
  assert.ok(semantic.reassigned.includes('w1'))
  assert.ok(semantic.refs.some(r => r.local === 'helper' && r.member === 'k' && r.caller === 'f1'))
})

test('IX-5: semantic extraction of a large file takes roughly linear time', async () => {
  const blocks = 3000
  let src = "import { helper, Thing } from './dep.js'\n"
  for (let i = 0; i < blocks; i++) src += block(i)
  const started = performance.now()
  const { semantic } = await parse('big.js', src)
  const elapsed = performance.now() - started
  assert.equal(semantic.classes.length, blocks)
  assert.equal(semantic.classes.at(-1).name, `C${blocks - 1}`)
  // Quadratic code took ~3.3 s here; linear code takes ~0.5 s.
  assert.ok(elapsed < 1800, `parse took ${elapsed.toFixed(0)} ms`)
})
