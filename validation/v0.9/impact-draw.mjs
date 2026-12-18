#!/usr/bin/env node
// Draws the impact tasks from impact-candidates.mjs output, as IMPACT_PLAN.md (amendment 1)
// allocates them: per repository and stratum, pilot and confirmatory counts, at most one task
// per defining file, seeded. The scarcer shared stratum is drawn first, so a distinct-name
// task cannot take the only file a shared-name candidate lives in. Writes selection.json (answer keys included) into a private
// folder; nothing it writes belongs in this repository.
//
// Usage: node validation/v0.9/impact-draw.mjs <candidates-dir> <out-dir> [--seed TEXT]
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const ALLOCATION = {
  umami: { shared: [1, 3], distinct: [3, 5] },
  pixijs: { shared: [2, 4], distinct: [2, 4] },
  'typescript-eslint': { shared: [1, 1], distinct: [3, 7] }
}
const args = process.argv.slice(2)
const seedAt = args.indexOf('--seed')
const seed = seedAt >= 0 ? args.splice(seedAt, 2)[1] : 'stellarcode-v0.9-impact'
const [candidatesDir, outDir] = args
if (!candidatesDir || !outDir) { console.error('usage: impact-draw.mjs <candidates-dir> <out-dir> [--seed TEXT]'); process.exit(2) }

// Deterministic order: sort by a seeded hash of a stable key.
const rank = key => crypto.createHash('sha256').update(`${seed}\0${key}`).digest('hex')

for (const [repo, strata] of Object.entries(ALLOCATION)) {
  const { summary, candidates } = JSON.parse(fs.readFileSync(path.join(candidatesDir, `${repo}.json`), 'utf8'))
  const usedFiles = new Set(), tasks = []
  for (const [stratum, [pilot, confirm]] of Object.entries(strata)) {
    const pool = candidates.filter(c => c.stratum === stratum)
      .map(c => ({ ...c, order: rank(`${repo}\0${c.file}\0${c.label}\0${c.pos}`) }))
      .sort((a, b) => a.order.localeCompare(b.order))
    const picked = []
    for (const c of pool) {
      if (picked.length === pilot + confirm) break
      if (usedFiles.has(c.file)) continue
      usedFiles.add(c.file); picked.push(c)
    }
    if (picked.length < pilot + confirm) throw new Error(`${repo} ${stratum}: ${picked.length} of ${pilot + confirm} available`)
    // The first `pilot` in seeded order go to the pilot.
    picked.forEach((c, i) => tasks.push({
      id: `${repo}-${stratum}-${String(i + 1).padStart(2, '0')}`, phase: i < pilot ? 'pilot' : 'confirmatory', stratum,
      symbol: { label: c.label, name: c.name, kind: c.kind, file: c.file, pos: c.pos },
      affectedFiles: c.affectedFiles, ignoredReexports: c.ignoredReexports, nameRatio: c.nameRatio
    }))
  }
  const dir = path.join(outDir, repo)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'selection.json'), JSON.stringify({ repository: repo, commit: summary.commit, seed, tasks }, null, 2) + '\n')
  console.log(`${repo}: ${tasks.filter(t => t.phase === 'pilot').length} pilot, ${tasks.filter(t => t.phase === 'confirmatory').length} confirmatory; affected files per task ${tasks.map(t => t.affectedFiles.length).join(' ')}`)
}
