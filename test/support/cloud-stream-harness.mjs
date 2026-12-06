/**
 * Shared harness for the cloud realtime websocket tests.
 *
 * The vendor protocol modules are pure codecs: they never open a socket themselves, they receive
 * one through the session. That makes them testable with a fake emit target and no network, and
 * the session lifecycle is testable with a fake protocol and a fake socket transport.
 *
 * @module test/support/cloud-stream-harness
 */
import { createCloudStreaming } from '../../packages/cloud/lib/streaming/session.js'

/**
 * @param {number} [byteLength] - requested chunk size.
 * @param {number} [seed] - first sample value (keeps chunks distinguishable).
 * @returns {Uint8Array} deterministic PCM16LE bytes.
 */
export function testPcm(byteLength = 640, seed = 1) {
  const samples = Math.floor(byteLength / 2)
  const view = new Int16Array(samples)
  for (let index = 0; index < samples; index += 1) view[index] = (seed + index) % 4096
  return new Uint8Array(view.buffer)
}

/**
 * @param {(context: any) => any} createStreamSession - vendor protocol factory under test.
 * @param {Record<string, string>} [settings] - merged settings the protocol should see.
 * @param {string} [language] - selected unified language code.
 * @returns {{ protocol: any, emit: any, context: any, partials: string[], finals: string[], failures: Error[], sent: Array<string | Uint8Array> }}
 *   a protocol instance and captured emit/send calls.
 */
export function createProtocolHarness(createStreamSession, settings = {}, language = 'zh') {
  /** @type {string[]} */
  const partials = []
  /** @type {string[]} */
  const finals = []
  /** @type {Error[]} */
  const failures = []
  /** @type {Array<string | Uint8Array>} */
  const sent = []
  const emit = {
    partial: (text) => partials.push(text),
    final: (text) => finals.push(text),
    fail: (error) => failures.push(error),
    send: (data) => sent.push(data),
  }
  const context = { settings, language, sampleRate: 16000, emit }
  const protocol = createStreamSession(context)
  return { protocol, emit, context, partials, finals, failures, sent }
}

/**
 * @returns {Promise<void>} resolves on the next macrotask.
 */
function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Build a fake session transport: records opens and sends, lets the test push server frames.
 * @param {{ openError?: Error }} [options] - force the handshake to fail.
 * @returns {any} transport with `openSocket`, `sentText`, `sentBinary`, `emitMessage`, `emitError`, `emitClose`, `closed` and `closeReason`.
 */
export function createFakeTransport(options = {}) {
  const transport = {
    /** @type {string[]} */
    sentText: [],
    /** @type {Uint8Array[]} */
    sentBinary: [],
    openedUrl: '',
    openedHeaders: undefined,
    closeReason: '',
    closed: false,
    /** @type {any} */
    handlers: null,
    /** @type {Promise<void>} */
    opened: Promise.resolve(),
  }
  transport.openSocket = async (url, handlers) => {
    transport.openedUrl = url
    transport.handlers = handlers
    transport.openedHeaders = handlers.headers
    if (options.openError !== undefined) throw options.openError
    return {
      sendText(text) {
        transport.sentText.push(text)
      },
      sendBinary(bytes) {
        transport.sentBinary.push(bytes)
      },
      close(reason = '') {
        transport.closed = true
        transport.closeReason = reason
      },
    }
  }
  transport.emitMessage = (data) => transport.handlers.onMessage(data)
  transport.emitError = (error) => transport.handlers.onError(error)
  transport.emitClose = () => transport.handlers.onClose()
  return transport
}

/**
 * Start a cloud session against a fake transport and a supplied protocol factory.
 * @param {(context: any) => any} createStreamSession - protocol factory under test.
 * @param {{
 *   settings?: Record<string, string>,
 *   fields?: any[],
 *   languages?: string[],
 *   language?: string,
 *   finishTimeoutMs?: number,
 *   openError?: Error,
 * }} [options] - descriptor/session facts.
 * @returns {Promise<{ handle: any, transport: any, descriptor: any, started: boolean }>} session facts.
 */
export async function startHarnessSession(createStreamSession, options = {}) {
  const descriptor = {
    id: 'bvi-cloud-test',
    vendor: 'test',
    streaming: true,
    languages: options.languages ?? ['auto', 'zh', 'en'],
    fields: options.fields ?? [],
    streamingAdapter: { createStreamSession },
  }
  const transport = createFakeTransport({ openError: options.openError })
  const streaming = createCloudStreaming(descriptor, {
    readConfig: async () => ({ providers: { 'bvi-cloud-test': options.settings ?? {} } }),
    env: {},
    openSocket: transport.openSocket,
    finishTimeoutMs: options.finishTimeoutMs ?? 1500,
  })
  const handle = await streaming.start({ language: options.language ?? 'zh' })
  return { handle, transport, descriptor, started: true }
}

export { tick }
