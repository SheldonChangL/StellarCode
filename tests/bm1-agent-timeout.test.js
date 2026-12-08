import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runAgent, commandVersion } from '../src/benchmark/agents.js'

// BM-1: a hung agent CLI blocked the whole campaign, and processes it started outlived it.
// runAgent now has a timeout that ends the agent's whole process tree.

const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
async function waitDead(pid, ms = 5000) {
  const until = Date.now() + ms
  while (alive(pid) && Date.now() < until) await new Promise(r => setTimeout(r, 50))
  return !alive(pid)
}

async function fakeAgent(dir, body) {
  const file = path.join(dir, 'fake-claude.mjs')
  await fs.writeFile(file, `import { spawn } from 'node:child_process'\nimport fs from 'node:fs'\n${body}\n`)
  return file
}

// Starts a grandchild that would live for a minute and records its pid.
const GRANDCHILD = `const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
fs.writeFileSync(process.env.PID_FILE, String(g.pid))`

const skipWin = process.platform === 'win32' ? 'process groups are POSIX-only; Windows uses taskkill /T' : false

test('BM-1: a hung agent times out and its whole process tree is ended', { skip: skipWin }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm1-'))
  try {
    const pidFile = path.join(dir, 'grandchild.pid')
    // Ignores SIGTERM, so ending it needs the SIGKILL escalation.
    const bin = await fakeAgent(dir, `${GRANDCHILD}\nprocess.on('SIGTERM', () => {})\nconsole.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' }))\nsetInterval(() => {}, 1000)`)
    const env = { ...process.env, STELLAR_BENCH_CLAUDE_BIN: bin, STELLAR_CACHE_DIR: path.join(dir, 'cache'), PID_FILE: pidFile }
    const started = Date.now()
    const result = await runAgent({ agent: 'claude', task: { prompt: 'Find login.' }, mode: 'baseline', cwd: dir, env, timeoutMs: 700, killGraceMs: 300 })
    assert.ok(Date.now() - started < 5000, 'runAgent must return soon after the timeout')
    assert.equal(result.timedOut, true)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.sessionId, 's1')
    const grandchild = Number(await fs.readFile(pidFile, 'utf8'))
    assert.ok(await waitDead(grandchild), 'grandchild must not be left running')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('BM-1: processes left behind by an agent that exits normally are cleaned up', { skip: skipWin }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm1-'))
  try {
    const pidFile = path.join(dir, 'grandchild.pid')
    const bin = await fakeAgent(dir, `${GRANDCHILD}\ng.unref()\nconsole.log(JSON.stringify({ type: 'result', result: 'done', usage: {} }))`)
    const env = { ...process.env, STELLAR_BENCH_CLAUDE_BIN: bin, STELLAR_CACHE_DIR: path.join(dir, 'cache'), PID_FILE: pidFile }
    const result = await runAgent({ agent: 'claude', task: { prompt: 'Find login.' }, mode: 'baseline', cwd: dir, env, timeoutMs: 10000 })
    assert.equal(result.timedOut, false)
    assert.equal(result.exitCode, 0)
    assert.equal(result.metrics.finalText, 'done')
    const grandchild = Number(await fs.readFile(pidFile, 'utf8'))
    assert.ok(await waitDead(grandchild), 'orphaned grandchild must be ended')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('BM-1: a hung --version probe does not block doctor', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm1-'))
  try {
    const bin = await fakeAgent(dir, 'setInterval(() => {}, 1000)')
    const started = Date.now()
    const info = await commandVersion('claude', { ...process.env, STELLAR_BENCH_CLAUDE_BIN: bin, STELLAR_BENCH_PROBE_TIMEOUT_MS: '500' })
    assert.ok(Date.now() - started < 5000)
    assert.equal(info.available, false)
    assert.match(info.error, /timed out/)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
