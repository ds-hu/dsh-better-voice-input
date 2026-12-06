/**
 * Soniox realtime protocol: realtime-host selection, the handshake header, the config frame,
 * binary audio frames, finalize/end-of-stream on finish, token accumulation with overlap dedupe
 * and vendor error mapping.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { ProviderError } from '../packages/core/lib/http.js'
import { createStreamSession } from '../packages/cloud/lib/streaming/soniox.js'
import { createProtocolHarness, startHarnessSession, testPcm } from './support/cloud-stream-harness.mjs'

const SETTINGS = { apiKey: 'soniox-test-key', streamModel: 'stt-rt-v6' }

test('builds the realtime URL on the stt-rt host and the bearer header', () => {
  const { protocol } = createProtocolHarness(createStreamSession, SETTINGS, 'zh')
  assert.equal(protocol.url(), 'wss://stt-rt.soniox.com/transcribe-websocket')
  assert.deepEqual(protocol.headers(), { Authorization: 'Bearer soniox-test-key' })
})

test('a configured base URL replaces the vendor realtime host', () => {
  const { protocol } = createProtocolHarness(
    createStreamSession,
    { apiKey: 'key', baseURL: 'http://proxy.test:8787/' },
    'auto',
  )
  assert.equal(protocol.url(), 'ws://proxy.test:8787/transcribe-websocket')
})

test('open sends the streaming config frame for a concrete language', () => {
  const { protocol, sent } = createProtocolHarness(createStreamSession, { ...SETTINGS, strictHints: 'true' }, 'en')
  protocol.open()
  assert.equal(sent.length, 1)
  assert.equal(typeof sent[0], 'string')
  assert.deepEqual(JSON.parse(sent[0]), {
    model: 'stt-rt-v6',
    audio_format: 'pcm_s16le',
    sample_rate: 16000,
    num_channels: 1,
    enable_endpoint_detection: true,
    enable_language_identification: true,
    language_hints: ['en'],
    language_hints_strict: true,
  })
})

test('automatic detection sends no language hints and no strict flag', () => {
  const { protocol, sent } = createProtocolHarness(createStreamSession, { apiKey: 'key', strictHints: 'true' }, 'auto')
  protocol.open()
  const config = JSON.parse(sent[0])
  assert.equal('language_hints' in config, false)
  assert.equal('language_hints_strict' in config, false)
  assert.equal(config.model, 'stt-rt-v6')
})

test('a configured stream model and disabled strict hints omit the strict flag', () => {
  const { protocol, sent } = createProtocolHarness(
    createStreamSession,
    { apiKey: 'key', streamModel: 'stt-rt-preview', strictHints: 'false' },
    'zh',
  )
  protocol.open()
  const config = JSON.parse(sent[0])
  assert.equal(config.model, 'stt-rt-preview')
  assert.deepEqual(config.language_hints, ['zh'])
  assert.equal('language_hints_strict' in config, false)
})

test('push forwards the PCM bytes as one binary frame', () => {
  const { protocol, sent } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.open()
  const pcm = testPcm(640, 5)
  protocol.push(pcm)
  assert.equal(sent.length, 2)
  assert.ok(sent[1] instanceof Uint8Array)
  assert.deepEqual(Array.from(sent[1]), Array.from(pcm))
})

test('finish sends the finalize request and the empty end-of-stream frame', () => {
  const { protocol, sent, finals } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.open()
  protocol.push(testPcm(320))
  protocol.finish()
  assert.equal(sent.length, 4)
  assert.deepEqual(JSON.parse(sent[2]), { type: 'finalize' })
  assert.equal(sent[3], '')
  assert.deepEqual(finals, [])
})

test('final tokens accumulate with overlap dedupe and non-final tokens preview', () => {
  const { protocol, partials, finals } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(JSON.stringify({ tokens: [{ text: '你好', is_final: true }, { text: '世界', is_final: false }] }))
  assert.deepEqual(partials, ['你好世界'])
  assert.deepEqual(finals, [])

  protocol.message(JSON.stringify({ tokens: [{ text: '世界', is_final: true }, { text: '！', is_final: true }] }))
  assert.deepEqual(partials, ['你好世界', '你好世界！'])

  protocol.message(JSON.stringify({ finished: true }))
  assert.deepEqual(finals, ['你好世界！'])
})

test('non-final tokens are merged with the stable tail without duplication', () => {
  const { protocol, partials } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(JSON.stringify({ tokens: [{ text: '你好世界。', is_final: true }] }))
  protocol.message(JSON.stringify({ tokens: [{ text: '世界。我们来了', is_final: false }] }))
  assert.deepEqual(partials, ['你好世界。', '你好世界。我们来了'])
})

test('strips <end>/<fin> markers from previews and finals', () => {
  const { protocol, partials, finals } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(
    JSON.stringify({
      tokens: [{ text: '<end>', is_final: true }, { text: '你好<end>', is_final: true }, { text: '<end>', is_final: false }],
    }),
  )
  assert.deepEqual(partials, ['你好'])
  protocol.message(JSON.stringify({ tokens: [], finished: true }))
  assert.deepEqual(finals, ['你好'])
})

test('binary server frames carrying JSON are parsed like text frames', () => {
  const { protocol, partials } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(Buffer.from(JSON.stringify({ tokens: [{ text: '二 进制', is_final: true }] }), 'utf8'))
  assert.deepEqual(partials, ['二 进制'])
})

test('error frames become vendor failures without leaking the key', () => {
  const { protocol, failures } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(JSON.stringify({ error_code: 401, error_message: 'invalid api key' }))
  assert.equal(failures.length, 1)
  const error = failures[0]
  assert.ok(error instanceof ProviderError)
  assert.equal(error.code, 'http')
  assert.equal(error.status, 401)
  assert.match(error.message, /soniox 401: invalid api key/)
  assert.ok(!error.message.includes('soniox-test-key'))
})

test('an error message without a code still fails the session', () => {
  const { protocol, failures } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(JSON.stringify({ error_message: 'stream failed' }))
  assert.equal(failures.length, 1)
  assert.equal(failures[0].code, 'http')
})

test('unparsable server frames are protocol errors', () => {
  const { protocol } = createProtocolHarness(createStreamSession, SETTINGS)
  assert.throws(
    () => protocol.message('not json'),
    (error) => error instanceof ProviderError && error.code === 'parse',
  )
  assert.throws(
    () => protocol.message(Buffer.from([0xff, 0xfe])),
    (error) => error instanceof ProviderError && error.code === 'parse',
  )
})

test('a live session sends config/binary/end frames and resolves the final', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, {
    settings: { apiKey: 'soniox-test-key' },
    languages: ['auto', 'zh'],
    language: 'zh',
    finishTimeoutMs: 500,
  })
  assert.equal(transport.openedUrl, 'wss://stt-rt.soniox.com/transcribe-websocket')
  assert.deepEqual(transport.openedHeaders, { Authorization: 'Bearer soniox-test-key' })
  assert.equal(transport.sentText.length, 1)
  assert.deepEqual(JSON.parse(transport.sentText[0]), {
    model: 'stt-rt-v6',
    audio_format: 'pcm_s16le',
    sample_rate: 16000,
    num_channels: 1,
    enable_endpoint_detection: true,
    enable_language_identification: true,
    language_hints: ['zh'],
  })

  const pcm = testPcm(320, 9)
  await handle.push(pcm)
  assert.equal(transport.sentBinary.length, 1)
  assert.deepEqual(Array.from(transport.sentBinary[0]), Array.from(pcm))

  const finishing = handle.finish()
  assert.deepEqual(JSON.parse(transport.sentText[1]), { type: 'finalize' })
  assert.equal(transport.sentText[2], '')
  transport.emitMessage(JSON.stringify({ tokens: [{ text: '你好世界。', is_final: true }], finished: true }))
  const result = await finishing
  assert.equal(result.text, '你好世界。')
  assert.equal(transport.closed, true)
})
