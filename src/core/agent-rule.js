import fs from 'node:fs/promises'
import path from 'node:path'

export const AGENT_RULE = `## StellarCode repository navigation

Repository navigation: query StellarCode before broad find/tree/grep/rg searches.
Prefer one compact context call with source when implementation evidence is needed: \`stellar context "<task>" --compact --with-source --depth 1 --json\`.
When a \`<stellar-grounded-context>\` block is already attached to the message, that call has been made for you: do not repeat it, and start from its source.
Source embedded in a successful Stellar response counts as inspected repository source; do not re-read the same range.
\`relatedEvidence\` contains grounded related source that may be cited. \`relatedHints\` is navigation metadata only and must not be presented as inspected implementation.
StellarCode metadata is navigation evidence, not source-of-truth. If the returned source is insufficient, read only the specific missing range via native Read or \`stellar source <path> --lines START:END\`.
Do not answer from summaries, paths, symbol names, or related hints alone.
`

const HEADING = '## StellarCode repository navigation'
const START = '<!-- stellarcode:agent-rule:start -->'
const END = '<!-- stellarcode:agent-rule:end -->'
const BLOCK = `${START}\n${AGENT_RULE}${END}\n`

// [start, end) of the first StellarCode section in `text`, or null. A marked section runs
// from the start marker through the end marker and its newline. A legacy (pre-marker)
// section is the heading, blank lines, then one paragraph: the rule never contained a
// blank line or a heading, so whatever follows the paragraph belongs to the user.
function findSection(text) {
  const s = text.indexOf(START)
  if (s >= 0) {
    const e = text.indexOf(END, s)
    if (e >= 0) {
      let end = e + END.length
      if (text[end] === '\n') end++
      return { start: s, end }
    }
  }
  let h
  if (text.startsWith(HEADING + '\n') || text === HEADING) h = 0
  else if (text.includes('\n' + HEADING + '\n')) h = text.indexOf('\n' + HEADING + '\n') + 1
  else if (text.endsWith('\n' + HEADING)) h = text.length - HEADING.length
  else return null
  let i = text.indexOf('\n', h)
  if (i < 0) return { start: h, end: text.length }
  i++
  while (text[i] === '\n') i++
  while (i < text.length && text[i] !== '\n' && text[i] !== '#') {
    const nl = text.indexOf('\n', i)
    i = nl < 0 ? text.length : nl + 1
  }
  return { start: h, end: i }
}

// Text with every StellarCode section removed (used to give benchmark baselines a clean
// repository). Content outside the sections is kept.
export function stripAgentRule(text) {
  let out = text
  for (let found = findSection(out); found; found = findSection(out)) {
    const before = out.slice(0, found.start).replace(/\n+$/, '\n')
    const after = out.slice(found.end).replace(/^\n+/, '')
    out = before + (before.trim() && after ? '\n' : '') + after
  }
  return out.trim() ? out.trimEnd() + '\n' : ''
}

function withRule(current) {
  const found = findSection(current)
  if (found) return current.slice(0, found.start) + BLOCK + current.slice(found.end)
  return current.trim() ? `${current.trimEnd()}\n\n${BLOCK}` : BLOCK
}

// `ensure`: a file that must carry the rule even if it does not exist yet. Claude Code
// reads CLAUDE.md, not AGENTS.md.
export async function installAgentRule(root, { ensure = null } = {}) {
  const candidates = ['AGENTS.md', 'CLAUDE.md']
  const existing = new Set()
  const installed = []
  for (const name of candidates) {
    const file = path.join(root, name)
    let current
    try {
      current = await fs.readFile(file, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    existing.add(name)
    const next = withRule(current)
    if (next !== current) {
      await fs.writeFile(file, next)
      installed.push(name)
    }
  }
  if (!existing.size) {
    await fs.writeFile(path.join(root, 'AGENTS.md'), BLOCK)
    installed.push('AGENTS.md')
    existing.add('AGENTS.md')
  }
  if (ensure && !existing.has(ensure)) {
    await fs.writeFile(path.join(root, ensure), BLOCK)
    installed.push(ensure)
  }
  return installed
}
