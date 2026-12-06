/**
 * Volcengine realtime ASR wire format (the binary `bigmodel_async` websocket protocol).
 *
 * The vendor module is a pure codec driven through the shared harness: every assertion here sees
 * exactly the bytes `emit.send` received (client frames) or feeds a hand-built server frame, so
 * the protocol is covered without a socket or vendor access. Nothing in this file touches the
 * network; expectations follow `VolcStreamAsrEngine.kt` (header layout, gzip frames, final flag).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync, gzipSync } from 'node:zlib'

import { ProviderError } from '../packages/core/lib/http.js'
import { createStreamSession } from '../packages/cloud/lib/streaming/volc.js'
import { createProtocolHarness, startHarnessSession, testPcm } from './support/cloud-stream-harness.mjs'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

/**
 * @param {Record<string, string>} [overrides] - provider settings.
 * @returns {Record<string, string>} merged settings as the catalog would produce them.
 */
function volcSettings(overrides = {}) {
  return {
    apiKey: 'test-api-key',
    baseURL: 'https://openspeech.bytedance.com',
    streamResourceId: 'volc.seedasr.sauc.duration',
    uid: 'user-1',
    ...overrides,
  }
}

/**
 * @param {Record<string, string>} [settings] - provider settings.
 * @param {string} [language] - selected unified language.
 * @returns {ReturnType<typeof createProtocolHarness>} protocol + captured sends/emits.
 */
function openProtocol(settings = volcSettings(), language = 'zh') {
  return createProtocolHarness(createStreamSession, settings, language)
}

/**
 * @param {string | Uint8Array} data - one sent frame.
 * @returns {{ header: number[], messageType: number, flags: number, serialization: number, compression: number, payload: Uint8Array }}
 *   decoded client-frame fields.
 */
function decodeClientFrame(data) {
  assert.ok(data instanceof Uint8Array, 'volc client frames are binary')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const payloadSize = view.getUint32(4)
  assert.equal(payloadSize, data.byteLength - 8, 'the u32 payload length matches the frame body')
  return {
    header: Array.from(data.subarray(0, 4)),
    messageType: (data[1] >> 4) & 0x0f,
    flags: data[1] & 0x0f,
    serialization: (data[2] >> 4) & 0x0f,
    compression: data[2] & 0x0f,
    payload: data.subarray(8),
  }
}

/**
 * @param {unknown} value - JSON payload.
 * @returns {Uint8Array} gzip-compressed UTF-8 JSON.
 */
function gzipJson(value) {
  return gzipSync(Buffer.from(JSON.stringify(value), 'utf8'))
}

/**
 * Build a full server response frame (message type 9).
 * @param {unknown} body - `result` JSON document.
 * @param {{ flags?: number, sequence?: number }} [options] - final flag and sequence number.
 * @returns {Uint8Array} the server frame.
 */
function serverResponse(body, { flags = 0, sequence = 1 } = {}) {
  const payload = gzipJson(body)
  const frame = new Uint8Array(12 + payload.byteLength)
  frame.set([0x11, (0x9 << 4) | flags, 0x11, 0x00])
  const view = new DataView(frame.buffer)
  view.setUint32(4, sequence)
  view.setUint32(8, payload.byteLength)
  frame.set(payload, 12)
  return frame
}

/**
 * Build an error server frame (message type 15).
 * @param {number} code - vendor status code.
 * @param {string} message - vendor message.
 * @returns {Uint8Array} the server frame.
 */
function errorFrame(code, message) {
  const bytes = Buffer.from(message, 'utf8')
  const frame = new Uint8Array(12 + bytes.byteLength)
  frame.set([0x11, 0xf0, 0x11, 0x00])
  const view = new DataView(frame.buffer)
  view.setUint32(4, code)
  view.setUint32(8, bytes.byteLength)
  frame.set(bytes, 12)
  return frame
}

test('volc: new-console API key builds the wss URL and stock headers', () => {
  const { protocol } = openProtocol({ apiKey: 'key-1' })
  assert.equal(protocol.url(), 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async')
  const headers = protocol.headers()
  assert.equal(headers['X-Api-Key'], 'key-1')
  assert.equal(headers['X-Api-App-Key'], undefined)
  assert.equal(headers['X-Api-Access-Key'], undefined)
  assert.equal(headers['X-Api-Resource-Id'], 'volc.seedasr.sauc.duration')
  assert.match(headers['X-Api-Connect-Id'], UUID_PATTERN)
})

test('volc: legacy App Key + Access Key pair is the alternative auth scheme', () => {
  const { protocol } = openProtocol({ appKey: 'app-key-1', accessKey: 'access-key-1' })
  const headers = protocol.headers()
  assert.equal(headers['X-Api-Key'], undefined)
  assert.equal(headers['X-Api-App-Key'], 'app-key-1')
  assert.equal(headers['X-Api-Access-Key'], 'access-key-1')
  assert.equal(headers['X-Api-Resource-Id'], 'volc.seedasr.sauc.duration')
  assert.match(headers['X-Api-Connect-Id'], UUID_PATTERN)
})

test('volc: a custom base URL keeps its host and a custom streaming resource id wins', () => {
  const { protocol } = openProtocol({
    apiKey: 'key-1',
    baseURL: 'http://asr.example.com:8080/console/',
    streamResourceId: 'volc.bigasr.sauc.duration',
  })
  assert.equal(protocol.url(), 'ws://asr.example.com:8080/api/v3/sauc/bigmodel_async')
  assert.equal(protocol.headers()['X-Api-Resource-Id'], 'volc.bigasr.sauc.duration')
})

test('volc: missing or half-configured credentials fail before a socket is opened', () => {
  for (const settings of [
    {},
    { appKey: 'app-without-access' },
    { apiKey: '   ' },
    { baseURL: 'https://openspeech.bytedance.com' },
  ]) {
    assert.throws(
      () => openProtocol(settings),
      (error) => {
        assert.ok(error instanceof ProviderError)
        assert.equal(error.code, 'missing-credential')
        assert.match(error.message, /volc: set an API key/)
        return true
      },
    )
  }
})

test('volc: open() sends the exact full client request frame', () => {
  const { protocol, sent } = openProtocol(volcSettings(), 'zh')
  protocol.open()
  assert.equal(sent.length, 1)
  const frame = decodeClientFrame(sent[0])
  assert.deepEqual(frame.header, [0x11, 0x10, 0x11, 0x00])
  assert.equal(frame.messageType, 0x1, 'FULL_CLIENT_REQUEST')
  assert.equal(frame.flags, 0)
  assert.equal(frame.serialization, 0x1, 'JSON')
  assert.equal(frame.compression, 0x1, 'gzip')
  const body = JSON.parse(gunzipSync(frame.payload).toString('utf8'))
  assert.deepEqual(body, {
    user: { uid: 'user-1' },
    audio: { format: 'pcm', rate: 16_000, bits: 16, channel: 1, language: 'zh-CN' },
    request: {
      model_name: 'bigmodel',
      enable_itn: true,
      enable_punc: true,
      show_utterances: true,
      end_window_size: 800,
      force_to_speech_time: 1000,
    },
  })
})

test('volc: auto language omits audio.language, an unadvertised language is rejected', () => {
  const { protocol, sent } = openProtocol(volcSettings(), 'auto')
  protocol.open()
  const body = JSON.parse(gunzipSync(decodeClientFrame(sent[0]).payload).toString('utf8'))
  assert.equal(body.audio.language, undefined)
  assert.equal(body.audio.rate, 16_000)
  assert.throws(
    () => openProtocol(volcSettings(), 'hi'),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'unsupported')
      return true
    },
  )
})

test('volc: push() sends each gzipped PCM chunk as an audio-only request', () => {
  const pcm = testPcm(640, 7)
  const { protocol, sent } = openProtocol()
  protocol.open()
  protocol.push(pcm)
  assert.equal(sent.length, 2)
  const frame = decodeClientFrame(sent[1])
  assert.deepEqual(frame.header, [0x11, 0x20, 0x01, 0x00])
  assert.equal(frame.messageType, 0x2, 'AUDIO_ONLY_REQUEST')
  assert.equal(frame.flags, 0)
  assert.equal(frame.serialization, 0, 'none')
  assert.equal(frame.compression, 0x1, 'gzip')
  assert.deepEqual(new Uint8Array(gunzipSync(frame.payload)), pcm)
})

test('volc: finish() sends the last audio frame with an empty payload and flags 0b10', () => {
  const { protocol, sent } = openProtocol()
  protocol.open()
  protocol.push(testPcm(320))
  protocol.finish()
  assert.equal(sent.length, 3)
  const frame = decodeClientFrame(sent[2])
  assert.deepEqual(frame.header, [0x11, 0x22, 0x01, 0x00])
  assert.equal(frame.messageType, 0x2)
  assert.equal(frame.flags, 0x2, 'FLAG_AUDIO_LAST')
  assert.equal(frame.serialization, 0)
  assert.equal(frame.compression, 0x1)
  assert.equal(gunzipSync(frame.payload).byteLength, 0, 'the last frame carries no audio samples')
})

test('volc: partial responses become partials, the 0b11 response becomes the final transcript', () => {
  const { protocol, partials, finals } = openProtocol()
  protocol.message(serverResponse({ result: { text: '你好' }, text: '你好' }))
  assert.deepEqual(partials, ['你好'])
  assert.deepEqual(finals, [])
  protocol.message(serverResponse({ result: { text: '你好，世界。' }, text: '你好，世界。' }, { flags: 0x3, sequence: 2 }))
  assert.deepEqual(partials, ['你好'])
  assert.deepEqual(finals, ['你好，世界。'])
})

test('volc: an empty final response is a valid silence result', () => {
  const { protocol, finals } = openProtocol()
  protocol.message(serverResponse({ result: { text: '' } }, { flags: 0x3 }))
  assert.deepEqual(finals, [''])
})

test('volc: an error response fails the take with the vendor code, a decode-noise error is ignored', () => {
  const { protocol, failures } = openProtocol()
  protocol.message(errorFrame(45_000_001, 'invalid audio format'))
  assert.equal(failures.length, 1)
  const error = failures[0]
  assert.ok(error instanceof ProviderError)
  assert.equal(error.code, 'http')
  assert.equal(error.status, 45_000_001)
  assert.match(error.message, /volc 45000001: invalid audio format/)

  protocol.message(errorFrame(45_000_000, 'unable to decode payload'))
  assert.equal(failures.length, 1, 'the known decode-error noise does not fail a healthy take')
})

test('volc: malformed frames are parse failures or harmless teardown noise', () => {
  const { protocol, partials, finals, failures } = openProtocol()
  protocol.message(new Uint8Array([0x11, 0x90]))
  assert.deepEqual(partials, [])
  assert.deepEqual(finals, [])
  assert.deepEqual(failures, [])
  assert.throws(
    () => protocol.message(JSON.stringify({ result: { text: '文本' } })),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'parse')
      assert.match(error.message, /expected a binary server frame/)
      return true
    },
  )
})

test('volc: the shared session carries the binary frames end to end', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: volcSettings(), language: 'zh' })
  assert.equal(transport.openedUrl, 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async')
  assert.equal(transport.openedHeaders['X-Api-Key'], 'test-api-key')
  assert.match(transport.openedHeaders['X-Api-Connect-Id'], UUID_PATTERN)
  assert.equal(transport.sentBinary.length, 1, 'open() sends the full client request through emit.send')

  const pushed = await handle.push(testPcm(320))
  assert.deepEqual(pushed, { partial: '' })
  assert.equal(transport.sentBinary.length, 2)
  assert.equal(decodeClientFrame(transport.sentBinary[1]).messageType, 0x2)

  const finishing = handle.finish()
  assert.equal(transport.sentBinary.length, 3)
  assert.equal(decodeClientFrame(transport.sentBinary[2]).flags, 0x2)
  transport.emitMessage(serverResponse({ result: { text: '整段结果' } }, { flags: 0x3 }))
  const result = await finishing
  assert.equal(result.text, '整段结果')
  assert.equal(result.audioSeconds, 320 / 32_000)
  assert.equal(transport.closed, true, 'the socket is released after the final transcript')
})
