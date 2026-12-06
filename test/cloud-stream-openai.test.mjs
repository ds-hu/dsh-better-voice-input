/**
 * OpenAI Realtime transcription wire format (`intent=transcription`), also used by
 * OpenAI-compatible gateways.
 *
 * The vendor module is a pure codec driven through the shared harness: every assertion sees the
 * exact text frames `emit.send` received or feeds a hand-built server event, with no socket and
 * no vendor access. Expectations follow the reference app's `OpenAiRealtimeAsrEngine.kt`
 * (`buildRealtimeWsUrl`, `session.update`, append/commit and the item/delta/completed assembly).
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { ProviderError } from '../packages/core/lib/http.js'
import { createStreamSession } from '../packages/cloud/lib/streaming/openai.js'
import { bytesToBase64, resamplePcm16 } from '../packages/cloud/lib/streaming/pcm.js'
import { createProtocolHarness, startHarnessSession, testPcm } from './support/cloud-stream-harness.mjs'

/**
 * @param {Record<string, string>} [overrides] - provider settings.
 * @returns {Record<string, string>} merged settings for the official endpoint.
 */
function openAiSettings(overrides = {}) {
  return {
    apiKey: 'sk-test',
    baseURL: 'https://api.openai.com/v1',
    streamModel: 'gpt-4o-mini-transcribe',
    ...overrides,
  }
}

/**
 * @param {Record<string, string>} [overrides] - provider settings.
 * @returns {Record<string, string>} merged settings for a keyless self-hosted gateway.
 */
function gatewaySettings(overrides = {}) {
  return { apiKey: '', baseURL: 'http://127.0.0.1:8000/v1', streamModel: 'x-asr', ...overrides }
}

/**
 * @param {Record<string, string>} settings - provider settings.
 * @param {string} [language] - selected unified language.
 * @returns {ReturnType<typeof createProtocolHarness>} protocol + captured sends/emits.
 */
function openProtocol(settings, language = 'zh') {
  return createProtocolHarness(createStreamSession, settings, language)
}

/**
 * @param {Array<string | Uint8Array>} sent - captured client frames.
 * @param {number} index - frame position.
 * @returns {Record<string, any>} the parsed JSON text frame.
 */
function sentJson(sent, index) {
  assert.equal(typeof sent[index], 'string', 'OpenAI client frames are text frames')
  return JSON.parse(sent[index])
}

test('openai: the official endpoint builds the wss URL and sends the bearer header', () => {
  for (const baseURL of ['https://api.openai.com/v1', 'https://api.openai.com/v1/', 'https://api.openai.com/v1/audio/transcriptions']) {
    const { protocol } = openProtocol(openAiSettings({ baseURL }))
    assert.equal(protocol.url(), 'wss://api.openai.com/v1/realtime?intent=transcription', baseURL)
    assert.deepEqual(protocol.headers(), { Authorization: 'Bearer sk-test' })
  }
})

test('openai: a keyless custom gateway sends no Authorization header and keeps its path prefix', () => {
  const gateway = openProtocol(gatewaySettings())
  assert.equal(gateway.protocol.url(), 'ws://127.0.0.1:8000/v1/realtime?intent=transcription')
  assert.equal(gateway.protocol.headers(), undefined)

  const prefixed = openProtocol(gatewaySettings({ baseURL: 'https://gateway.example/openai/v1/' }))
  assert.equal(prefixed.protocol.url(), 'wss://gateway.example/openai/v1/realtime?intent=transcription')
  assert.equal(prefixed.protocol.headers(), undefined)

  // A whitespace-only configured key must not become `Bearer   `.
  assert.equal(openProtocol(gatewaySettings({ apiKey: '   ' })).protocol.headers(), undefined)
})

test('openai: open() configures a transcription session at 24 kHz on the official host', () => {
  const { protocol, sent } = openProtocol(openAiSettings(), 'zh')
  protocol.open()
  assert.equal(sent.length, 1)
  assert.deepEqual(sentJson(sent, 0), {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24_000 },
          noise_reduction: { type: 'near_field' },
          transcription: { model: 'gpt-4o-mini-transcribe', language: 'zh' },
          turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 },
        },
      },
    },
  })
})

test('openai: a custom gateway is configured at 16 kHz, auto omits the language and prompt is passed', () => {
  const { protocol, sent } = openProtocol(gatewaySettings({ prompt: '术语：DSH' }), 'auto')
  protocol.open()
  const update = sentJson(sent, 0)
  const input = update.session.audio.input
  assert.equal(input.format.rate, 16_000)
  assert.deepEqual(input.transcription, { model: 'x-asr', prompt: '术语：DSH' })
  assert.equal(update.session.type, 'transcription')
  assert.equal(update.session.audio.input.turn_detection.type, 'server_vad')
})

test('openai: defaults apply when the catalog settings are absent', () => {
  const { protocol, sent } = openProtocol({ apiKey: 'sk-test' }, 'auto')
  assert.equal(protocol.url(), 'wss://api.openai.com/v1/realtime?intent=transcription')
  protocol.open()
  const input = sentJson(sent, 0).session.audio.input
  assert.equal(input.format.rate, 24_000)
  assert.deepEqual(input.transcription, { model: 'gpt-4o-mini-transcribe' })
})

test('openai: push() appends raw base64 PCM16 on a 16 kHz gateway', () => {
  const pcm = testPcm(640, 3)
  const { protocol, sent } = openProtocol(gatewaySettings())
  protocol.open()
  protocol.push(pcm)
  assert.equal(sent.length, 2)
  assert.deepEqual(sentJson(sent, 1), { type: 'input_audio_buffer.append', audio: bytesToBase64(pcm) })
})

test('openai: push() upsamples the relay to 24 kHz on the official host', () => {
  const pcm = testPcm(640, 3)
  const { protocol, sent } = openProtocol(openAiSettings())
  protocol.open()
  protocol.push(pcm)
  const frame = sentJson(sent, 1)
  const audio = Buffer.from(frame.audio, 'base64')
  // 320 samples in -> 480 samples out -> 960 bytes.
  assert.equal(audio.byteLength, 960)
  assert.deepEqual(new Uint8Array(audio), resamplePcm16(pcm, 16_000, 24_000))
})

test('openai: finish() commits the input audio buffer', () => {
  const { protocol, sent } = openProtocol(gatewaySettings())
  protocol.open()
  protocol.push(testPcm(320))
  protocol.finish()
  assert.deepEqual(sentJson(sent, 2), { type: 'input_audio_buffer.commit' })
  protocol.finish()
  assert.equal(sent.length, 3, 'finish() is idempotent')
})

test('openai: deltas give the live preview and item completion assembles the final take', () => {
  const { protocol, partials, finals } = openProtocol(openAiSettings(), 'zh')
  protocol.open()
  protocol.message(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-1', previous_item_id: null }))
  protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'item-1', delta: '你好' }))
  assert.deepEqual(partials, ['你好'])
  protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'item-1', delta: '，世界' }))
  assert.deepEqual(partials, ['你好', '你好，世界'])
  protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-1', transcript: '你好，世界。' }))
  assert.deepEqual(partials, ['你好', '你好，世界', '你好，世界。'])
  assert.deepEqual(finals, [], 'a completed VAD segment is not the take final while recording')

  protocol.finish()
  protocol.message(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-2', previous_item_id: 'item-1' }))
  protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-2', transcript: '第二句。' }))
  assert.deepEqual(finals, ['你好，世界。 第二句。'])
  assert.equal(partials.at(-1), '你好，世界。 第二句。')
})

test('openai: the commit item completes the take even without its committed event', () => {
  const { protocol, finals } = openProtocol(gatewaySettings())
  protocol.open()
  protocol.finish()
  protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-9', transcript: '直接完成' }))
  assert.deepEqual(finals, ['直接完成'])
})

test('openai: a benign commit error after finish() finalizes with the assembled text', () => {
  const { protocol, finals, failures } = openProtocol(gatewaySettings())
  protocol.open()
  protocol.message(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-1', previous_item_id: null }))
  protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'item-1', delta: '已提交' }))
  protocol.finish()
  protocol.message(
    JSON.stringify({
      type: 'error',
      error: { type: 'invalid_request_error', code: 'input_audio_buffer_commit_empty', message: 'Error committing input audio buffer: buffer too small.' },
    }),
  )
  assert.deepEqual(finals, ['已提交'])
  assert.deepEqual(failures, [])
})

test('openai: a server error while live fails the take with a provider error', () => {
  const { protocol, failures, finals } = openProtocol(gatewaySettings())
  protocol.open()
  protocol.message(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', code: 'invalid_value', message: 'bad model' } }))
  assert.equal(failures.length, 1)
  const error = failures[0]
  assert.ok(error instanceof ProviderError)
  assert.equal(error.code, 'http')
  assert.match(error.message, /openai error: bad model/)
  assert.deepEqual(finals, [])
})

test('openai: malformed frames are parse failures', () => {
  const { protocol } = openProtocol(gatewaySettings())
  assert.throws(
    () => protocol.message('not json'),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'parse')
      return true
    },
  )
  assert.throws(
    () => protocol.message(new Uint8Array([1, 2, 3])),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'parse')
      assert.match(error.message, /expected a text server frame/)
      return true
    },
  )
})

test('openai: the close hook keeps text committed before the socket closed, exactly once', () => {
  const { protocol, finals } = openProtocol(gatewaySettings())
  protocol.open()
  protocol.finish()
  protocol.message(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-1', previous_item_id: null }))
  protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'item-1', delta: '即将关闭' }))
  protocol.close()
  assert.deepEqual(finals, ['即将关闭'])
  protocol.close()
  assert.deepEqual(finals, ['即将关闭'], 'the close hook never emits the final twice')

  // A completed final event followed by the socket close is also emitted once.
  const completed = openProtocol(gatewaySettings())
  completed.protocol.open()
  completed.protocol.finish()
  completed.protocol.message(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-1', transcript: '最终句' }))
  completed.protocol.close()
  assert.deepEqual(completed.finals, ['最终句'])
})

test('openai: closing before any committed text does not fake a final transcript', () => {
  const live = openProtocol(gatewaySettings())
  live.protocol.close()
  assert.deepEqual(live.finals, [])

  const finishing = openProtocol(gatewaySettings())
  finishing.protocol.open()
  finishing.protocol.finish()
  finishing.protocol.close()
  assert.deepEqual(finishing.finals, [], 'an empty close lets the session fall back to batch recognition')
})

test('openai: the shared session carries the text frames end to end', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: gatewaySettings(), language: 'auto' })
  assert.equal(transport.openedUrl, 'ws://127.0.0.1:8000/v1/realtime?intent=transcription')
  assert.equal(transport.openedHeaders, undefined)
  assert.equal(transport.sentText.length, 1, 'open() sends session.update through emit.send')
  assert.equal(JSON.parse(transport.sentText[0]).type, 'session.update')

  const pushed = await handle.push(testPcm(320))
  assert.deepEqual(pushed, { partial: '' })
  assert.equal(transport.sentText.length, 2)
  assert.equal(JSON.parse(transport.sentText[1]).type, 'input_audio_buffer.append')

  const finishing = handle.finish()
  assert.equal(transport.sentText.length, 3)
  assert.deepEqual(JSON.parse(transport.sentText[2]), { type: 'input_audio_buffer.commit' })
  transport.emitMessage(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-1', previous_item_id: null }))
  transport.emitMessage(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-1', transcript: '整段结果' }))
  const result = await finishing
  assert.equal(result.text, '整段结果')
  assert.equal(result.audioSeconds, 320 / 32_000)
  assert.equal(transport.closed, true, 'the socket is released after the final transcript')
})
