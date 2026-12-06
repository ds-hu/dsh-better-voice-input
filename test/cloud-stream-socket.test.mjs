/**
 * The single `ws` seam used by the cloud realtime adapters. Vendor frame codecs are covered by
 * their own tests; this file proves the transport contract they rely on: text/binary frames in
 * both directions, ProviderError mapping for a rejected HTTP upgrade and a handshake timeout,
 * exactly one close callback, and a safe send-after-close.
 *
 * The tests use loopback servers on ephemeral ports, never an external network.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'

import { WebSocketServer } from 'ws'

import { ProviderError } from '../packages/core/lib/http.js'
import { openSocket } from '../packages/cloud/lib/streaming/socket.js'

/**
 * @param {import('node:http').Server} server - server to start.
 * @returns {Promise<number>} the bound port.
 */
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

/**
 * @param {import('node:http').Server} server - server to close.
 * @returns {Promise<void>} resolves once the listener is gone.
 */
function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()))
}

test('relays text and binary frames and releases the socket once', async (t) => {
  const httpServer = createServer()
  const wss = new WebSocketServer({ server: httpServer })
  const port = await listen(httpServer)
  t.after(async () => {
    wss.close()
    httpServer.closeAllConnections?.()
    await closeServer(httpServer)
  })

  /** @type {(request: any) => void} */
  let connected
  const connectedPromise = new Promise((resolve) => {
    connected = resolve
  })
  /** @type {string | Uint8Array | undefined} */
  let receivedText
  wss.on('connection', (socket, request) => {
    connected(request)
    socket.on('message', (data, isBinary) => {
      if (!isBinary) receivedText = data.toString('utf8')
      else socket.send(new Uint8Array([1, 2, 3]), { binary: true })
    })
  })

  /** @type {Array<string | Uint8Array>} */
  const messages = []
  /** @type {(() => void) | undefined} */
  let resolveClose
  const closed = new Promise((resolve) => {
    resolveClose = () => resolve(undefined)
  })
  const socket = await openSocket(`ws://127.0.0.1:${port}/stream`, {
    headers: { 'x-test-key': 'key' },
    onMessage: (data) => messages.push(data),
    onError: () => {},
    onClose: () => resolveClose?.(),
  })
  await connectedPromise
  socket.sendText('hello')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(receivedText, 'hello')
  socket.sendBinary(new Uint8Array([9, 9]))
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(messages.length, 1)
  assert.ok(messages[0] instanceof Uint8Array)
  assert.deepEqual([.../** @type {Uint8Array} */ (messages[0])], [1, 2, 3])
  socket.close('done')
  await closed
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.throws(
    () => socket.sendText('late'),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'network')
      return true
    },
  )
  assert.equal(messages.length, 1, 'close must not deliver phantom frames')
})

test('maps a rejected HTTP upgrade to an http ProviderError with its status', async (t) => {
  const httpServer = createServer((_request, response) => {
    response.writeHead(200).end()
  })
  httpServer.on('upgrade', (_request, socket) => {
    socket.end('HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n')
  })
  const port = await listen(httpServer)
  t.after(async () => {
    await closeServer(httpServer)
  })
  await assert.rejects(
    openSocket(`ws://127.0.0.1:${port}/stream`, {
      onMessage: () => {},
      onError: () => {},
      onClose: () => {},
    }),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'http')
      assert.equal(error.status, 401)
      return true
    },
  )
})

test('a server that never answers the upgrade hits the handshake timeout', async (t) => {
  const netServer = createTcpServer((socket) => {
    socket.on('data', () => {
      // Accept the bytes and never answer: the client owns the handshake deadline.
    })
  })
  const port = await listen(netServer)
  t.after(async () => {
    await closeServer(netServer)
  })
  await assert.rejects(
    openSocket(`ws://127.0.0.1:${port}/stream`, {
      timeoutMs: 120,
      onMessage: () => {},
      onError: () => {},
      onClose: () => {},
    }),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'network')
      assert.match(error.message, /failed/)
      return true
    },
  )
})

test('an invalid URL fails openSocket instead of throwing synchronously', async () => {
  await assert.rejects(
    openSocket('not-a-websocket-url', { onMessage: () => {}, onError: () => {}, onClose: () => {} }),
    (error) => {
      assert.ok(error instanceof ProviderError)
      return true
    },
  )
})
