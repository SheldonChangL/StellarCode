import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AGENT_RULE, installAgentRule, stripAgentRule } from '../src/core/agent-rule.js'

// CL-4: the rule section used to run "until the next `## ` heading or end of file", so
// anything a user wrote below it (paragraphs, `###` headings) was deleted on reinstall.
// The section is now delimited by start/end markers.

const START = '<!-- stellarcode:agent-rule:start -->'
const END = '<!-- stellarcode:agent-rule:end -->'

async function withFile(name, contents, fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cl4-'))
  try {
    if (contents !== null) await fs.writeFile(path.join(root, name), contents)
    await fn(root, () => fs.readFile(path.join(root, name), 'utf8'))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

test('CL-4: user content after the section survives reinstall', async () => {
  await withFile('AGENTS.md', '# Project\n', async (root, read) => {
    await installAgentRule(root)
    await fs.appendFile(path.join(root, 'AGENTS.md'), '\nMy own note right after the rule.\n\n### Team checklist\n- run tests\n')
    const before = await read()
    assert.deepEqual(await installAgentRule(root), [])
    assert.equal(await read(), before)
    assert.match(before, /My own note right after the rule\./)
    assert.match(before, /### Team checklist\n- run tests/)
  })
})

test('CL-4: new install is wrapped in markers and idempotent', async () => {
  await withFile('AGENTS.md', null, async (root, read) => {
    assert.deepEqual(await installAgentRule(root), ['AGENTS.md'])
    const text = await read()
    assert.equal(text, `${START}\n${AGENT_RULE}${END}\n`)
    assert.deepEqual(await installAgentRule(root), [])
  })
})

test('CL-4: an outdated marked section is replaced, surroundings kept byte-for-byte', async () => {
  const head = '# Project\n\nIntro.\n\n'
  const tail = '\nAfter text.\n### Sub\nmore\n'
  await withFile('CLAUDE.md', `${head}${START}\n## StellarCode repository navigation\n\nOld rule.\n${END}\n${tail}`, async (root, read) => {
    assert.deepEqual(await installAgentRule(root), ['CLAUDE.md'])
    assert.equal(await read(), `${head}${START}\n${AGENT_RULE}${END}\n${tail}`)
  })
})

test('CL-4: a legacy unmarked section is upgraded without eating what follows it', async () => {
  const legacy = '## StellarCode repository navigation\n\nRepository navigation: query StellarCode before broad find/tree/grep/rg searches.\nRead source only after StellarCode narrows the target set.\n'
  await withFile('AGENTS.md', `# Project\n\n${legacy}\nUser paragraph after the legacy rule.\n\n### Notes\nkeep\n`, async (root, read) => {
    assert.deepEqual(await installAgentRule(root), ['AGENTS.md'])
    const text = await read()
    assert.equal(text, `# Project\n\n${START}\n${AGENT_RULE}${END}\n\nUser paragraph after the legacy rule.\n\n### Notes\nkeep\n`)
    assert.deepEqual(await installAgentRule(root), [])
  })
})

test('CL-4: stripAgentRule removes marked and legacy sections only', () => {
  const marked = `# P\n\n${START}\n${AGENT_RULE}${END}\n\nMine.\n`
  assert.equal(stripAgentRule(marked), '# P\n\nMine.\n')
  const legacy = '# P\n\n## StellarCode repository navigation\nOld rule.\n\n### Mine\nkeep\n'
  assert.equal(stripAgentRule(legacy), '# P\n\n### Mine\nkeep\n')
  assert.equal(stripAgentRule('# P\n\nNothing here.\n'), '# P\n\nNothing here.\n')
})
