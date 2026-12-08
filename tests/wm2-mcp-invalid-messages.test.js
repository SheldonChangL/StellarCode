import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { handleMcpMessage, startMcpServer } from '../src/mcp/server.js'

// Feeds `lines` to the stdio loop and returns every response it wrote.
async function converse(lines) {
  const input = new PassThrough()
  const output = new PassThrough()
  let written = ''
  output.on('data', d => written += d)
  const done = startMcpServer({ input, output })
  for (const line of lines) input.write(line + '\n')
  input.end()
  await done
  return written.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

test('WM-2 a null message no longer ends the stdio loop', async () => {
  const responses = await converse(['null', '{"jsonrpc":"2.0","id":7,"method":"ping"}'])
  assert.deepEqual(responses, [
    { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
    { jsonrpc: '2.0', id: 7, result: {} }
  ])
})

test('WM-2 unparsable lines get a -32700 Parse error and the loop keeps going', async () => {
  const responses = await converse(['{not json', '{"jsonrpc":"2.0","id":"a","method":"ping"}'])
  assert.deepEqual(responses[0], { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  assert.deepEqual(responses[1], { jsonrpc: '2.0', id: 'a', result: {} })
})

test('WM-2 non-object messages and batches are Invalid Request with id null', async () => {
  for (const message of [null, 42, 'ping', true, [], [{ jsonrpc: '2.0', id: 1, method: 'ping' }]]) {
    assert.deepEqual(await handleMcpMessage(message), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, JSON.stringify(message))
  }
})

test('WM-2 requests without a method, or with an unusable id, are Invalid Request', async () => {
  assert.deepEqual(await handleMcpMessage({ jsonrpc: '2.0', id: 3 }), { jsonrpc: '2.0', id: 3, error: { code: -32600, message: 'Invalid Request' } })
  assert.deepEqual(await handleMcpMessage({ jsonrpc: '2.0', id: { x: 1 }, method: 'ping' }), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
  assert.deepEqual(await handleMcpMessage({ jsonrpc: '2.0', id: null, method: 'ping' }), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
})

test('WM-2 notifications get no response, whatever the method', async () => {
  assert.equal(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  assert.equal(await handleMcpMessage({ jsonrpc: '2.0', method: 'foo' }), null)
  assert.equal(await handleMcpMessage({ jsonrpc: '2.0', method: 'ping' }), null)
  assert.equal(await handleMcpMessage({ jsonrpc: '2.0' }), null)
  const responses = await converse(['{"jsonrpc":"2.0","method":"foo"}', '{"jsonrpc":"2.0","id":1,"method":"ping"}'])
  assert.deepEqual(responses, [{ jsonrpc: '2.0', id: 1, result: {} }])
})

test('WM-2 an unknown method with an id still gets -32601', async () => {
  assert.deepEqual(await handleMcpMessage({ jsonrpc: '2.0', id: 9, method: 'nope' }), { jsonrpc: '2.0', id: 9, error: { code: -32601, message: 'Method not found: nope' } })
})
