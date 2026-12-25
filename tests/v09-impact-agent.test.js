import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { runBenchmark } from '../src/benchmark/runner.js'
import { benchmarkPrompt } from '../src/benchmark/agents.js'
import { semanticRepo } from './helpers-v06.js'
import { scoreAnswer, relativePath, stellarCommands, pairTasks, bootstrapInterval, gate0, gate1, gate2, gate3, isZeroTokenFailure, MODEL } from '../validation/v0.9/impact-agent.mjs'

const scorer = fileURLToPath(new URL('../validation/v0.9/impact-agent.mjs', import.meta.url))
const task = { id: 't', repo: 'r', key: ['a.ts', 'b.ts', 'c.ts', 'd.ts'], neutral: ['def.ts', 'index.ts'] }

test('v0.9 list-users prompt: conditions differ only by the tool note', () => {
  const prompt = mode => benchmarkPrompt({ prompt: 'Who uses it?' }, mode, { promptStyle: 'list-users' })
  assert.ok(prompt('impact').startsWith(prompt('baseline')))
  assert.doesNotMatch(prompt('baseline'), /stellar/i)
  assert.match(prompt('impact'), /stellar impact "<path>#<Symbol>" --depth 1/)
  assert.doesNotMatch(prompt('impact'), /must (run|use|be exactly)|first action/i)
  assert.throws(() => prompt('stellar'), /does not support/)
  assert.match(benchmarkPrompt({ prompt: 'x' }, 'baseline'), /unless you opened its source/)
})

test('v0.9 impact scorer: recall, precision and neutral files', () => {
  assert.deepEqual(scoreAnswer(['a.ts', 'b.ts', 'b.ts', 'x.ts', 'y.ts', 'def.ts', 'index.ts'], task), { recall: 0.5, precision: 0.5, complete: false, listed: 4 })
  assert.deepEqual(scoreAnswer(task.key, task), { recall: 1, precision: 1, complete: true, listed: 4 })
  assert.equal(scoreAnswer([], task).precision, 0)
  assert.deepEqual(scoreAnswer(task.key, task, false), { recall: 0, precision: 0, complete: false, listed: 0 })
  assert.equal(relativePath('./src/a.ts', null), 'src/a.ts')
  assert.equal(relativePath('/private/var/x/repo/src/a.ts', '/var/x/repo'), 'src/a.ts')
  assert.equal(relativePath('/var/x/repo/src/a.ts', '/private/var/x/repo'), 'src/a.ts')
})

test('v0.9 impact scorer: only stellar commands count as use', () => {
  assert.deepEqual(stellarCommands(['cd x && stellar impact "a#b" --depth 1', 'stellar context y; stellar impact z', '/tmp/bin/stellar impact q | head']), ['impact', 'context', 'impact', 'impact'])
  assert.deepEqual(stellarCommands(['ls /tmp/stellar-bench-1/repo', 'grep -rn "stellar impact" src', 'cat .stellar/project.json']), [])
})

test('v0.9 impact scorer: gates stop exactly where the plan says', () => {
  assert.equal(gate0([0.7, 0.8, 0.9]).verdict, 'pass')
  assert.equal(gate0([0.7, 0.79, 0.9]).verdict, 'stop')
  const g1 = (baseline, impact, impactUsed = 12) => gate1({ recall: { baseline, impact }, impactRuns: 12, impactUsed }).verdict
  assert.equal(g1(0.7, 0.8), 'pass')
  assert.equal(g1(0.9, 1), 'stop')
  assert.equal(g1(0.8, 0.8), 'stop')
  assert.equal(g1(0.7, 0.6, 7), 'low-use')
  assert.equal(g1(0.7, 0.8, 8), 'pass')
  const c = ({ tasks = 24, recall = 0.1, low = 0.01, precision = -0.05, ratio = 1.25, repos = { a: 0.1, b: 0.1, c: -0.1 } } = {}) => ({ tasks, recall: { difference: recall, interval: [low, 1] }, precision: { difference: precision }, recallDifferenceByRepository: repos, cost: { ratio } })
  assert.equal(gate2(c()).verdict, 'pass')
  for (const bad of [{ recall: 0.09 }, { low: 0 }, { precision: -0.06 }, { ratio: 1.26 }, { repos: { a: 0.3, b: 0, c: 0 } }]) assert.equal(gate2(c(bad)).verdict, 'stop')
  assert.equal(gate2(c({ tasks: 21 })).verdict, 'no-verdict')
  assert.equal(gate3(c({ recall: 0.05, ratio: 2 })).verdict, 'pass')
  assert.equal(gate3(c({ recall: -0.05, ratio: 0.8 })).verdict, 'pass')
  assert.equal(gate3(c({ recall: 0.04, ratio: 0.81 })).verdict, 'stop')
  assert.equal(gate3(c({ recall: 0.3, precision: -0.06, ratio: 0.5 })).verdict, 'stop')
})

test('v0.9 impact scorer: pairing and the bootstrap', () => {
  const run = (mode, recall, zeroToken = false) => ({ task, mode, recall, precision: 1, costUsd: 1, zeroToken })
  const modes = ['baseline', 'impact']
  assert.equal(pairTasks([run('baseline', 1), run('impact', 0, true)], [task], modes, 1).invalid.length, 1)
  assert.equal(pairTasks([run('baseline', 0.5), run('impact', 0, true), run('impact', 1)], [task], modes, 1).valid[0].impact.recall, 1)
  assert.throws(() => pairTasks([run('baseline', 1), run('baseline', 1)], [task], modes, 1), /expected 1/)
  assert.equal(isZeroTokenFailure({ exitCode: 1, timedOut: false, inputTokens: 0, outputTokens: 0 }), true)
  assert.equal(isZeroTokenFailure({ exitCode: null, timedOut: true, inputTokens: 0, outputTokens: 0 }), false)
  assert.equal(isZeroTokenFailure({ exitCode: 1, timedOut: false, inputTokens: 5, outputTokens: 0 }), false)
  const [low, high] = bootstrapInterval([0, 0.1, 0.2, 0.3, 0.1, 0.2])
  assert.ok(low > 0 && low < 0.15 && high > 0.15 && high < 0.3)
  assert.deepEqual(bootstrapInterval([0.2, 0.2]).map(v => Number(v.toFixed(6))), [0.2, 0.2])
})

// The fake agent calls `stellar impact` when its prompt offers it and answers with what it got.
const FAKE = `#!/usr/bin/env node
import {execSync} from 'node:child_process'
const a=process.argv.slice(2)
if(a.includes('--version')){console.log('claude fake 3.0');process.exit(0)}
if(a.includes('--help')){console.log('--output-format --permission-mode --allowedTools --setting-sources --strict-mcp-config --mcp-config');process.exit(0)}
const emit=o=>console.log(JSON.stringify({...o,session_id:'s'}))
const model=process.env.FAKE_MODEL
let files=['src/a.js']
const command=a[a.indexOf('-p')+1].includes('stellar impact')?'stellar impact "src/def.js#shared" --depth 1':'grep -rl shared src'
const out=execSync(command,{encoding:'utf8'})
if(command.startsWith('stellar'))files=JSON.parse(out).nodes.map(n=>process.cwd()+'/'+n.path)
emit({type:'assistant',message:{id:'m1',model,content:[{type:'tool_use',id:'t1',name:'Bash',input:{command}}],usage:{input_tokens:1,output_tokens:1}}})
emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:out}]}})
const answer=JSON.stringify({summary:'x',files,symbols:[]})
emit({type:'assistant',message:{id:'m2',model,content:[{type:'text',text:answer}],usage:{input_tokens:1,output_tokens:1}}})
emit({type:'result',num_turns:2,result:answer,total_cost_usd:0.02,usage:{input_tokens:2,output_tokens:2}})
`

test('v0.9 impact condition: runs end to end and is scored at gate 1', { skip: process.platform === 'win32' ? 'POSIX shell commands' : false }, async () => {
  const user = n => `import { shared } from './def.js'\nexport function ${n}() { return shared() }\n`
  const w = await semanticRepo({ 'src/def.js': 'export function shared() { return 1 }\n', 'src/a.js': user('a'), 'src/b.js': user('b') })
  try {
    const sets = path.join(w.base, 'sets', 'demo'), fake = path.join(w.base, 'fake.mjs'), tasksFile = path.join(sets, 'tasks.json')
    await fs.mkdir(sets, { recursive: true })
    await fs.writeFile(fake, FAKE, { mode: 0o755 })
    const key = ['src/a.js', 'src/b.js']
    await fs.writeFile(tasksFile, JSON.stringify({ version: 1, tasks: [{ id: 'd-1', category: 'impact', phase: 'pilot', stratum: 'distinct', prompt: 'Who uses the shared helper?', affectedFiles: key, ignoredReexports: [], expectedFiles: key, expectedMatch: 'all' }] }))
    await fs.writeFile(path.join(sets, 'selection.json'), JSON.stringify({ tasks: [{ id: 'd-1', symbol: { label: 'shared', file: 'src/def.js', kind: 'function' } }] }))
    const env = { ...process.env, STELLAR_DATA_DIR: w.dirs.data, STELLAR_CACHE_DIR: w.dirs.cache, STELLAR_LOG_DIR: w.dirs.logs, STELLAR_BENCH_CLAUDE_BIN: fake, FAKE_MODEL: MODEL }
    const options = { projectRoot: w.repo, tasksFile, agent: 'claude', mode: 'baseline,impact', repeat: 1, model: MODEL, promptStyle: 'list-users', env }
    await assert.rejects(runBenchmark({ ...options, promptStyle: 'default', outDir: path.join(w.base, 'no') }), /needs --prompt-style list-users/)
    await assert.rejects(runBenchmark({ ...options, mode: 'baseline,stellar', outDir: path.join(w.base, 'no') }), /supports only/)
    const score = dir => JSON.parse(execFileSync(process.execPath, [scorer, 'gate1', path.join(w.base, 'sets'), dir], { encoding: 'utf8' }))

    const good = await runBenchmark({ ...options, outDir: path.join(w.base, 'good') })
    assert.equal(good.manifest.promptStyle, 'list-users')
    const result = score(good.outDir)
    assert.equal(result.comparison.recall.baseline, 0.5)
    assert.equal(result.comparison.recall.impact, 1)
    assert.equal(result.descriptive.impact.usedImpact, 1)
    assert.equal(result.descriptive.baseline.usedImpact, 0)
    assert.equal(result.verdict, 'low-use')

    const wrong = await runBenchmark({ ...options, env: { ...env, FAKE_MODEL: 'other-model' }, outDir: path.join(w.base, 'wrong') })
    const invalid = score(wrong.outDir)
    assert.equal(invalid.verdict, 'invalid')
    assert.equal(invalid.comparison, undefined)
  } finally { await w.cleanup() }
})
