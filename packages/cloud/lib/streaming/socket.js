/**
 * The one place `@ds-hu/dsh-bvi-cloud` touches a websocket library.
 *
 * Stream sessions live in the host process (`ws` is a cloud-row dependency, not a browser
 * dependency) and every vendor protocol shares the same handshake/teardown needs. Keeping the
 * `ws` import here means the per-vendor streaming modules are pure message codecs that tests can
 * drive with a fake socket — no network, no timers, no Node-only transport.
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/socket
 */
import { ProviderError } from '@ds-hu/dsh-bvi-core'
import { WebSocket } from 'ws'

/** Time allowed for DNS + TLS + HTTP upgrade before the start call fails. */
const HANDSHAKE_TIMEOUT_MS = 10_000

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable explanation.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * `ws` surfaces failed upgrades as a plain Error whose message starts with
 * "Unexpected server response: <status>"; keep that status in the ProviderError so the settings
 * page can tell a rejected key (401) from an unreachable host.
 * @param {unknown} error - websocket error.
 * @returns {ProviderError} the provider-facing failure.
 */
function handshakeFailure(error) {
  const message = messageOf(error)
  const status = /Unexpected server response: (\d{3})/u.exec(message)
  if (status !== null) {
    return new ProviderError('http', `websocket upgrade rejected with HTTP ${status[1]}`, {
      status: Number(status[1]),
      cause: error,
    })
  }
  return new ProviderError('network', `websocket connection failed: ${message}`, { cause: error })
}

/**
 * @param {import('ws').RawData} data - message payload from `ws`.
 * @param {boolean} isBinary - whether the peer sent a binary frame.
 * @returns {string | Uint8Array} text for text frames, bytes for binary frames.
 */
function normalizeMessage(data, isBinary) {
  if (!isBinary) {
    if (typeof data === 'string') return data
    if (Buffer.isBuffer(data)) return data.toString('utf8')
    return Buffer.from(data).toString('utf8')
  }
  if (Buffer.isBuffer(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  const list = Array.isArray(data) ? data : [data]
  return new Uint8Array(Buffer.concat(list.map((part) => Buffer.from(part))))
}

/**
 * Open one websocket and resolve after the HTTP upgrade completed.
 *
 * The caller owns the protocol: it receives every text/binary frame (as a string or a
 * Uint8Array), every error and exactly one close. Sends after the socket closed throw a
 * `ProviderError('network')` instead of crashing the host process.
 *
 * @param {string} url - `ws:`/`wss:` endpoint (an `http(s)` URL is converted by callers).
 * @param {{
 *   headers?: Record<string, string>,
 *   timeoutMs?: number,
 *   onMessage: (data: string | Uint8Array) => void,
 *   onError: (error: ProviderError) => void,
 *   onClose: () => void,
 * }} options - callbacks installed before the upgrade finishes.
 * @returns {Promise<{ sendText: (text: string) => void, sendBinary: (bytes: Uint8Array) => void, close: (reason?: string) => void }>}
 *   a send/close handle; the callbacks keep owning the receive path.
 * @throws {ProviderError} when the handshake fails or times out.
 */
export function openSocket(url, options) {
  return new Promise((resolve, reject) => {
    /** @type {import('ws').WebSocket | null} */
    let socket
    try {
      socket = new WebSocket(url, {
        headers: options.headers ?? {},
        // A realtime ASR stream is idle-by-design between utterances; liveness is handled by
        // the service TTL and the vendor pings, so ws must not abort a quiet socket on its own.
        handshakeTimeout: options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS,
      })
    } catch (error) {
      reject(handshakeFailure(error))
      return
    }

    let opened = false
    let settled = false
    let closed = false
    /** @param {unknown} error */
    const failHandshake = (error) => {
      if (settled) return
      settled = true
      try {
        socket?.terminate()
      } catch {
        /* the socket may already be gone */
      }
      reject(handshakeFailure(error))
    }

    socket.once('open', () => {
      opened = true
      settled = true
      resolve({
        sendText(text) {
          if (closed || socket === null) throw new ProviderError('network', 'the streaming connection is closed')
          if (socket.readyState !== WebSocket.OPEN) throw new ProviderError('network', 'the streaming connection is not open')
          socket.send(text)
        },
        sendBinary(bytes) {
          if (closed || socket === null) throw new ProviderError('network', 'the streaming connection is closed')
          if (socket.readyState !== WebSocket.OPEN) throw new ProviderError('network', 'the streaming connection is not open')
          socket.send(bytes)
        },
        close(reason = 'cancelled') {
          if (closed || socket === null) return
          closed = true
          try {
            socket.close(1000, reason.slice(0, 120))
          } catch {
            try {
              socket.terminate()
            } catch {
              /* already gone */
            }
          }
        },
      })
    })
    socket.on('message', (data, isBinary) => {
      if (closed) return
      try {
        options.onMessage(normalizeMessage(data, isBinary))
      } catch (error) {
        options.onError(error instanceof ProviderError ? error : new ProviderError('parse', messageOf(error), { cause: error }))
      }
    })
    socket.on('error', (error) => {
      if (!opened) {
        failHandshake(error)
        return
      }
      if (!closed) options.onError(handshakeFailure(error))
    })
    socket.on('close', () => {
      closed = true
      if (opened) options.onClose()
    })
  })
}
