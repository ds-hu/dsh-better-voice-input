/**
 * ElevenLabs realtime protocol: URL/query mapping, the handshake header, base64 audio frames,
 * the commit frame on finish, committed/partial transcript handling and vendor error mapping.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { ProviderError } from '../packages/core/lib/http.js'
import { createStreamSession } from '../packages/cloud/lib/streaming/elevenlabs.js'
import { createProtocolHarness, startHarnessSession, testPcm } from './support/cloud-stream-harness.mjs'

const SETTINGS = { apiKey: 'elevenlabs-test-key', streamModel: 'scribe_v3_live' }

/**
 * @param {string} type - `message_type` of the server frame.
 * @param {Record<string, any>} [fields] - extra frame fields.
 * @returns {string} one text frame.
 */
function frame(type, fields = {}) {
  return JSON.stringify({ message_type: type, ...fields })
}

test('builds the realtime URL with its query and the xi-api-key header', () => {
  const { protocol } = createProtocolHarness(createStreamSession, SETTINGS, 'zh')
  assert.equal(
    protocol.url(),
    'wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000&sample_rate=16000&commit_strategy=vad&language_code=zh',
  )
  assert.deepEqual(protocol.headers(), { 'xi-api-key': 'elevenlabs-test-key' })
})

test('omits language_code for automatic detection', () => {
  const { protocol } = createProtocolHarness(createStreamSession, SETTINGS, 'auto')
  const url = new URL(protocol.url())
  assert.equal(url.protocol, 'wss:')
  assert.equal(url.host, 'api.elevenlabs.io')
  assert.equal(url.pathname, '/v1/speech-to-text/realtime')
  assert.equal(url.searchParams.get('model_id'), 'scribe_v3_live')
  assert.equal(url.searchParams.get('audio_format'), 'pcm_16000')
  assert.equal(url.searchParams.get('sample_rate'), '16000')
  assert.equal(url.searchParams.get('commit_strategy'), 'vad')
  assert.equal(url.searchParams.get('language_code'), null)
})

test('honours a configured base URL and streaming model', () => {
  const { protocol } = createProtocolHarness(
    createStreamSession,
    { apiKey: 'key', baseURL: 'http://gateway.test:8787/proxy/', streamModel: 'scribe-live-preview' },
    'en',
  )
  const url = new URL(protocol.url())
  assert.equal(url.protocol, 'ws:')
  assert.equal(url.host, 'gateway.test:8787')
  assert.equal(url.pathname, '/proxy/v1/speech-to-text/realtime')
  assert.equal(url.searchParams.get('model_id'), 'scribe-live-preview')
  assert.equal(url.searchParams.get('language_code'), 'en')
})

test('falls back to the documented base URL and streaming model', () => {
  const { protocol } = createProtocolHarness(createStreamSession, { apiKey: 'key' }, 'auto')
  const url = new URL(protocol.url())
  assert.equal(url.protocol, 'wss:')
  assert.equal(url.host, 'api.elevenlabs.io')
  assert.equal(url.searchParams.get('model_id'), 'scribe_v3_live')
})

test('rejects a language the vendor mapper cannot express', () => {
  const { protocol } = createProtocolHarness(createStreamSession, SETTINGS, 'xx')
  assert.throws(() => protocol.url(), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'unsupported')
    return true
  })
})

test('push sends a base64 input_audio_chunk frame', () => {
  const { protocol, sent } = createProtocolHarness(createStreamSession, SETTINGS)
  const pcm = testPcm(640)
  protocol.push(pcm)
  assert.equal(sent.length, 1)
  assert.equal(typeof sent[0], 'string')
  assert.deepEqual(JSON.parse(sent[0]), {
    message_type: 'input_audio_chunk',
    audio_base_64: Buffer.from(pcm).toString('base64'),
    commit: false,
    sample_rate: 16000,
  })
})

test('finish sends an empty commit chunk and does not emit a final itself', () => {
  const { protocol, sent, finals } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.finish()
  assert.equal(sent.length, 1)
  assert.deepEqual(JSON.parse(sent[0]), {
    message_type: 'input_audio_chunk',
    audio_base_64: '',
    commit: true,
    sample_rate: 16000,
  })
  assert.deepEqual(finals, [])
})

test('relays cumulative partials and committed snapshots as drafts', () => {
  const { protocol, partials, finals } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('session_started', { session_id: 'sess-1' }))
  protocol.message(frame('partial_transcript', { text: '你好' }))
  protocol.message(frame('partial_transcript', { text: '你好世界' }))
  protocol.message(frame('committed_transcript', { text: '你好，世界。' }))
  protocol.message(frame('committed_transcript_with_timestamps', { text: '你好，世界。', words: [] }))
  assert.deepEqual(partials, ['你好', '你好世界', '你好，世界。', '你好，世界。'])
  assert.deepEqual(finals, [])
})

test('committed transcripts after finish resolve the final text', () => {
  for (const type of ['committed_transcript', 'committed_transcript_with_timestamps']) {
    const { protocol, finals } = createProtocolHarness(createStreamSession, SETTINGS)
    protocol.push(testPcm(320))
    protocol.finish()
    protocol.message(frame(type, { text: '最终结果 ' }))
    assert.deepEqual(finals, ['最终结果'], type)
  }
})

test('close after finish falls back to the newest committed snapshot', () => {
  const { protocol, finals } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('committed_transcript', { text: '稳定快照' }))
  protocol.finish()
  protocol.close()
  assert.deepEqual(finals, ['稳定快照'])
})

test('close before finish leaves the failure to the shared session', () => {
  const { protocol, finals } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('committed_transcript', { text: '草稿' }))
  protocol.close()
  assert.deepEqual(finals, [])
})

test('an error frame with a status becomes an http provider error without leaking the key', () => {
  const { protocol, failures } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('error', { error: 'quota exceeded', status: 429 }))
  assert.equal(failures.length, 1)
  const error = failures[0]
  assert.ok(error instanceof ProviderError)
  assert.equal(error.code, 'http')
  assert.equal(error.status, 429)
  assert.match(error.message, /elevenlabs 429: quota exceeded/)
  assert.ok(!error.message.includes('elevenlabs-test-key'))
})

test('an error frame with a numeric code surfaces it as the http status', () => {
  const { protocol, failures } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('error', { error: 'bad frame', code: 1008 }))
  assert.equal(failures[0].code, 'http')
  assert.equal(failures[0].status, 1008)
})

test('an auth error without a status is a network failure', () => {
  const { protocol, failures } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('auth_error', { error: 'invalid api key' }))
  assert.equal(failures.length, 1)
  assert.equal(failures[0].code, 'network')
  assert.match(failures[0].message, /invalid api key/)
})

test('an error frame without a status is a protocol failure', () => {
  const { protocol, failures } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('error', { error: 'stream aborted' }))
  assert.equal(failures.length, 1)
  assert.equal(failures[0].code, 'parse')
})

test('malformed and binary server frames are protocol errors', () => {
  const { protocol } = createProtocolHarness(createStreamSession, SETTINGS)
  for (const data of ['not json', new Uint8Array([1, 2, 3]), new Uint8Array(0)]) {
    assert.throws(
      () => protocol.message(data),
      (error) => error instanceof ProviderError && error.code === 'parse',
    )
  }
})

test('unknown message types are ignored', () => {
  const { protocol, partials, finals, failures } = createProtocolHarness(createStreamSession, SETTINGS)
  protocol.message(frame('future_event', { text: 'x' }))
  assert.deepEqual(partials, [])
  assert.deepEqual(finals, [])
  assert.deepEqual(failures, [])
})

test('a live session opens the endpoint, commits on finish and resolves the final', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, {
    settings: { apiKey: 'elevenlabs-test-key' },
    languages: ['auto', 'zh'],
    language: 'zh',
    finishTimeoutMs: 500,
  })
  assert.equal(
    transport.openedUrl,
    'wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000&sample_rate=16000&commit_strategy=vad&language_code=zh',
  )
  assert.deepEqual(transport.openedHeaders, { 'xi-api-key': 'elevenlabs-test-key' })

  const first = await handle.push(testPcm(640))
  assert.equal(first.partial, '')
  transport.emitMessage(frame('partial_transcript', { text: '你好' }))
  const second = await handle.push(testPcm(320, 2))
  assert.equal(second.partial, '你好')

  const finishing = handle.finish()
  transport.emitMessage(frame('committed_transcript', { text: '你好世界。' }))
  const result = await finishing
  assert.equal(result.text, '你好世界。')
  assert.equal(transport.closed, true, 'the socket is released after the final transcript')
  assert.equal(transport.sentText.length, 3, 'two audio chunks and the commit frame')
  assert.equal(JSON.parse(transport.sentText[2]).commit, true)
})
