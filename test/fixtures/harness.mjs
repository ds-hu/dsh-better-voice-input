/**
 * Shared harness for the local-model tests: scratch directories, a throwaway loopback HTTP server
 * and canonical WAV fixtures.
 *
 * Everything here is host-only (Node built-ins), so the tests stay offline and independent of
 * native libraries and the network. The helpers are intentionally tiny and explicit; each test
 * still owns its server routes and fixture bytes.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * @param {Buffer|Uint8Array|string} bytes - payload.
 * @returns {string} lowercase SHA-256 hex digest.
 */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Start a throwaway loopback HTTP server.
 * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void} handler - request handler.
 * @returns {Promise<{ origin: string, hits: string[], close: () => Promise<void> }>} server handle; `hits` records
 *   the pathname of every request, in order.
 */
export async function startServer(handler) {
  /** @type {string[]} */
  const hits = []
  const server = createServer((request, response) => {
    hits.push(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)
    handler(request, response)
  })
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  return {
    origin: `http://127.0.0.1:${address.port}`,
    hits,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(() => resolve(undefined)))
    },
  }
}

/**
 * @param {import('node:http').ServerResponse} response - response to write.
 * @param {Buffer} payload - body.
 * @param {number} [status] - HTTP status.
 * @returns {void}
 */
export function sendBytes(response, payload, status = 200) {
  response.writeHead(status, { 'content-type': 'application/octet-stream', 'content-length': String(payload.length) })
  response.end(payload)
}

/**
 * Create a scratch directory that is removed when the test ends.
 * @param {import('node:test').TestContext} t - test context.
 * @returns {Promise<string>} absolute scratch directory.
 */
export async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'bvi-local-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}
