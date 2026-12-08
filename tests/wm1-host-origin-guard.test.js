import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { rejectForeignRequest } from '../src/web/request-guard.js'
import { createGlobalWebServer } from '../src/web/global-server.js'
import { createWebServer } from '../src/web/server.js'
import { makeWorkspace } from './helpers.js'

const req = headers => ({ headers })

test('WM-1 guard accepts loopback names on the server port only', () => {
  const opts = { port: 7432, bindHost: '127.0.0.1' }
  for (const host of ['127.0.0.1:7432', 'localhost:7432', 'LOCALHOST:7432', '[::1]:7432']) {
    assert.equal(rejectForeignRequest(req({ host }), opts), null, host)
  }
  for (const host of ['attacker.example:7432', 'attacker.example', '127.0.0.1:8080', '127.0.0.1', '127.0.0.1.attacker.example:7432', '', undefined, 'localhost:7432:1']) {
    assert.equal(rejectForeignRequest(req({ host }), opts), 'FORBIDDEN_HOST', String(host))
  }
  // Port 80 is the only case where a browser leaves the port out.
  assert.equal(rejectForeignRequest(req({ host: 'localhost' }), { port: 80, bindHost: '127.0.0.1' }), null)
})

test('WM-1 guard refuses a foreign or opaque Origin even with a loopback Host', () => {
  const opts = { port: 7432, bindHost: '127.0.0.1' }
  const host = '127.0.0.1:7432'
  assert.equal(rejectForeignRequest(req({ host, origin: 'http://127.0.0.1:7432' }), opts), null)
  assert.equal(rejectForeignRequest(req({ host, origin: 'http://localhost:7432' }), opts), null)
  for (const origin of ['http://attacker.example', 'http://attacker.example:7432', 'null', 'https://127.0.0.1:7432', 'http://127.0.0.1:9999', 'not a url']) {
    assert.equal(rejectForeignRequest(req({ host, origin }), opts), 'FORBIDDEN_ORIGIN', origin)
  }
})

test('WM-1 guard honours a specific bind address and configured extra hosts', () => {
  assert.equal(rejectForeignRequest(req({ host: '192.168.1.5:7432' }), { port: 7432, bindHost: '192.168.1.5' }), null)
  assert.equal(rejectForeignRequest(req({ host: '192.168.1.5:7432' }), { port: 7432, bindHost: '0.0.0.0' }), 'FORBIDDEN_HOST')
  assert.equal(rejectForeignRequest(req({ host: 'devbox.local:7432' }), { port: 7432, bindHost: '0.0.0.0', allowedHosts: ['devbox.local'] }), null)
})

function get(port, path, headers) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, headers }, res => {
      let body = ''
      res.on('data', d => body += d)
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    r.on('error', reject)
    r.end()
  })
}

test('WM-1 global UI server answers loopback requests and refuses rebound ones', async () => {
  const w = await makeWorkspace()
  let server
  try {
    const created = await createGlobalWebServer({ dirs: w.dirs, port: 0, host: '127.0.0.1', syncMinIntervalMs: 0, reconcileIntervalMs: 60_000 })
    server = created.server
    const ok = await get(created.port, '/api/projects', { host: `127.0.0.1:${created.port}` })
    assert.equal(ok.status, 200)
    const rebound = await get(created.port, '/api/projects', { host: `attacker.example:${created.port}` })
    assert.equal(rebound.status, 403)
    assert.deepEqual(JSON.parse(rebound.body), { error: 'FORBIDDEN_HOST' })
    assert.doesNotMatch(rebound.body, new RegExp(w.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    const crossSite = await get(created.port, '/', { host: `localhost:${created.port}`, origin: 'http://attacker.example' })
    assert.equal(crossSite.status, 403)
    assert.deepEqual(JSON.parse(crossSite.body), { error: 'FORBIDDEN_ORIGIN' })
  } finally {
    await new Promise(resolve => server ? server.close(resolve) : resolve())
    await w.cleanup()
  }
})

test('WM-1 legacy single-project server refuses rebound requests too', async () => {
  const w = await makeWorkspace()
  let server
  try {
    const created = await createWebServer(w.repo, { port: 0, host: '127.0.0.1', dirs: w.dirs })
    server = created.server
    assert.equal((await get(created.port, '/', { host: `localhost:${created.port}` })).status, 200)
    const rebound = await get(created.port, '/api/graph', { host: `attacker.example:${created.port}` })
    assert.equal(rebound.status, 403)
    assert.deepEqual(JSON.parse(rebound.body), { error: 'FORBIDDEN_HOST' })
  } finally {
    await new Promise(resolve => server ? server.close(resolve) : resolve())
    await w.cleanup()
  }
})
