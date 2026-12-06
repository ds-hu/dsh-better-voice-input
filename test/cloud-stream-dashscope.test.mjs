/**
 * DashScope realtime wire protocol: URL/headers, the VAD-mode `session.update` handshake, base64
 * audio appends, server-event parsing (`text`+`stash` live previews, multi-utterance `.completed`
 * accumulation, `.failed`/`error`) and the `session.finish` finalization. The shared session
 * lifecycle is covered by test/cloud-streaming.test.mjs, so these tests drive the codec directly.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { ProviderError } from '../packages/core/lib/http.js'
import { createStreamSession } from '../packages/cloud/lib/streaming/dashscope.js'
import { createProtocolHarness, startHarnessSession, testPcm } from './support/cloud-stream-harness.mjs'

const SETTINGS = {
  apiKey: 'sk-test',
  baseURL: 'https://dashscope.aliyuncs.com',
  streamModel: 'qwen3-asr-flash-realtime',
}

const DEFAULT_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime'

/**
 * @param {Array<string | Uint8Array>} sent - recorded client frames.
 * @returns {Array<Record<string, any>>} parsed JSON text frames.
 */
function sentEvents(sent) {
  return sent.map((frame) => {
    assert.equal(typeof frame, 'string', 'DashScope client frames are text frames')
    return JSON.parse(/** @type {string} */ (frame))
  })
}

/**
 * Deliver one server event to a protocol-under-test.
 * @param {any} protocol - protocol instance.
 * @param {Record<string, any>} event - server event.
 * @returns {void}
 */
function deliver(protocol, event) {
  protocol.message(JSON.stringify(event))
}

/**
 * The `.text` preview event for one utterance.
 * @param {string} text - confirmed prefix.
 * @param {string} stash - still-changing draft.
 * @returns {Record<string, any>} server event.
 */
function previewEvent(text, stash = '') {
  return { type: 'conversation.item.input_audio_transcription.text', text, stash }
}

/**
 * The `.completed` event for one utterance.
 * @param {string} transcript - stable transcript.
 * @returns {Record<string, any>} server event.
 */
function completedEvent(transcript) {
  return { type: 'conversation.item.input_audio_transcription.completed', transcript }
}

test('url and headers target the configured realtime endpoint', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  assert.equal(harness.protocol.url(), DEFAULT_URL)
  assert.deepEqual(harness.protocol.headers(), {
    Authorization: 'Bearer sk-test',
    'OpenAI-Beta': 'realtime=v1',
  })
})

test('the websocket URL follows the baseURL scheme and keeps a custom port', () => {
  const intl = createProtocolHarness(createStreamSession, { ...SETTINGS, baseURL: 'https://dashscope-intl.aliyuncs.com/' })
  assert.equal(intl.protocol.url(), 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime')

  const local = createProtocolHarness(createStreamSession, { ...SETTINGS, baseURL: 'http://127.0.0.1:8080' })
  assert.equal(local.protocol.url(), 'ws://127.0.0.1:8080/api-ws/v1/realtime?model=qwen3-asr-flash-realtime')
})

test('an invalid baseURL is rejected as unsupported', () => {
  assert.throws(
    () => createProtocolHarness(createStreamSession, { ...SETTINGS, baseURL: 'not-a-url' }),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'unsupported')
      return true
    },
  )
})

test('the catalog defaults fill in baseURL and streamModel', async () => {
  const { transport } = await startHarnessSession(createStreamSession, { settings: { apiKey: 'sk-test' } })
  assert.equal(transport.openedUrl, DEFAULT_URL)
})

test('open sends the exact VAD session configuration', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS, 'zh')
  harness.protocol.open()
  const frames = sentEvents(harness.sent)
  assert.equal(frames.length, 1)
  assert.deepEqual(frames[0], {
    event_id: 'event_1',
    type: 'session.update',
    session: {
      modalities: ['text'],
      input_audio_format: 'pcm',
      sample_rate: 16000,
      input_audio_transcription: { language: 'zh' },
      turn_detection: { type: 'server_vad', threshold: 0.2, silence_duration_ms: 400 },
    },
  })
})

test('auto and batch-only languages omit the language hint', () => {
  for (const language of ['auto', 'nl', 'hu']) {
    const harness = createProtocolHarness(createStreamSession, SETTINGS, language)
    harness.protocol.open()
    const [frame] = sentEvents(harness.sent)
    assert.equal(frame.session.input_audio_transcription, undefined, language)
  }
  const mapped = createProtocolHarness(createStreamSession, SETTINGS, 'yue')
  mapped.protocol.open()
  assert.deepEqual(sentEvents(mapped.sent)[0].session.input_audio_transcription, { language: 'yue' })
})

test('push sends each PCM chunk as one base64 append event', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  const pcm = testPcm(640, 7)
  harness.protocol.push(pcm)
  assert.deepEqual(sentEvents(harness.sent), [
    {
      event_id: 'event_1',
      type: 'input_audio_buffer.append',
      audio: Buffer.from(pcm).toString('base64'),
    },
  ])
})

test('finish sends session.finish only (VAD mode needs no commit)', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.push(testPcm(320))
  harness.protocol.finish()
  const frames = sentEvents(harness.sent)
  assert.deepEqual(
    frames.map((frame) => ({ event_id: frame.event_id, type: frame.type })),
    [
      { event_id: 'event_1', type: 'input_audio_buffer.append' },
      { event_id: 'event_2', type: 'session.finish' },
    ],
  )
  assert.deepEqual(frames[1], { event_id: 'event_2', type: 'session.finish' })
})

test('text events build the cumulative draft from text + stash', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, previewEvent('', '今天'))
  deliver(harness.protocol, previewEvent('今天', '天气不错'))
  assert.deepEqual(harness.partials, ['今天', '今天天气不错'])
  assert.deepEqual(harness.finals, [])
})

test('previews of the next utterance keep the accumulated take', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, completedEvent('你好。'))
  deliver(harness.protocol, previewEvent('下一句', ''))
  deliver(harness.protocol, previewEvent('下一句', '的草稿'))
  assert.deepEqual(harness.partials, ['你好。', '你好。下一句', '你好。下一句的草稿'])
})

test('the OpenAI-style delta preview accumulates per item', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'item_1', delta: '你' })
  deliver(harness.protocol, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'item_1', delta: '好' })
  assert.deepEqual(harness.partials, ['你', '你好'])
})

test('completed utterances accumulate into the preview without ending the take', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, completedEvent('你好，'))
  deliver(harness.protocol, completedEvent('世界。'))
  assert.deepEqual(harness.partials, ['你好，', '你好，世界。'])
  assert.deepEqual(harness.finals, [], 'only session.finished delivers the final')
})

test('multi-utterance joins concatenate Chinese and space-separate ASCII words', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, completedEvent('你好'))
  // A Chinese seam concatenates directly.
  deliver(harness.protocol, completedEvent('世界。'))
  assert.equal(harness.partials.at(-1), '你好世界。')
  // Non-ASCII last character: no space before the English sentence either.
  deliver(harness.protocol, completedEvent('hello'))
  assert.equal(harness.partials.at(-1), '你好世界。hello')
  // ASCII word-to-word seam gets exactly one space.
  deliver(harness.protocol, completedEvent('world'))
  assert.equal(harness.partials.at(-1), '你好世界。hello world')
  // English then Chinese concatenates directly as well.
  deliver(harness.protocol, completedEvent('再见。'))
  assert.equal(harness.partials.at(-1), '你好世界。hello world再见。')

  deliver(harness.protocol, { type: 'session.finished' })
  assert.deepEqual(harness.finals, ['你好世界。hello world再见。'])
})

test('session.finished delivers the accumulated text exactly once', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, completedEvent('第一句。'))
  deliver(harness.protocol, { type: 'session.finished' })
  // Late frames must not revive the take.
  deliver(harness.protocol, previewEvent('迟到的', ''))
  deliver(harness.protocol, completedEvent('迟到的。'))
  deliver(harness.protocol, { type: 'session.finished' })
  assert.deepEqual(harness.finals, ['第一句。'])
})

test('a silent take settles empty on session.finished', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, { type: 'session.finished' })
  assert.deepEqual(harness.partials, [])
  assert.deepEqual(harness.finals, [''])
})

test('vendor error events become http ProviderErrors', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, {
    type: 'error',
    error: { type: 'invalid_request_error', code: 'invalid_parameter_error', message: 'audio format is invalid' },
  })
  assert.equal(harness.failures.length, 1)
  const failure = harness.failures[0]
  assert.ok(failure instanceof ProviderError)
  assert.equal(failure.code, 'http')
  assert.match(failure.message, /dashscope/)
  assert.match(failure.message, /invalid_parameter_error/)
  assert.match(failure.message, /audio format is invalid/)
})

test('the failed transcription event fails the take too', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  deliver(harness.protocol, { type: 'conversation.item.input_audio_transcription.failed', error: { message: 'transcription failed' } })
  assert.equal(harness.failures.length, 1)
  assert.ok(harness.failures[0] instanceof ProviderError)
  assert.equal(harness.failures[0].code, 'http')
})

test('session lifecycle events are ignored', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  for (const type of [
    'session.created',
    'session.updated',
    'input_audio_buffer.speech_started',
    'input_audio_buffer.speech_stopped',
    'input_audio_buffer.committed',
    'unknown.event',
  ]) {
    deliver(harness.protocol, { type })
  }
  assert.deepEqual(harness.partials, [])
  assert.deepEqual(harness.finals, [])
  assert.deepEqual(harness.failures, [])
})

test('a malformed server frame raises a parse ProviderError', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  for (const frame of ['{not json', '[]', 'null']) {
    assert.throws(
      () => harness.protocol.message(frame),
      (error) => {
        assert.ok(error instanceof ProviderError)
        assert.equal(error.code, 'parse')
        return true
      },
    )
  }
})

test('binary frames carrying JSON are tolerated', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  const frame = Buffer.from(JSON.stringify(completedEvent('你好，')), 'utf8')
  harness.protocol.message(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength))
  assert.deepEqual(harness.partials, ['你好，'])
})

test('a live session previews, accumulates utterances and finalizes on session.finished', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: SETTINGS })
  assert.equal(transport.openedUrl, DEFAULT_URL)
  assert.deepEqual(transport.openedHeaders, {
    Authorization: 'Bearer sk-test',
    'OpenAI-Beta': 'realtime=v1',
  })
  assert.equal(JSON.parse(transport.sentText[0]).type, 'session.update')

  const first = await handle.push(testPcm(640))
  assert.equal(first.partial, '')
  assert.equal(JSON.parse(transport.sentText[1]).type, 'input_audio_buffer.append')

  transport.emitMessage(JSON.stringify(previewEvent('你', '好')))
  const second = await handle.push(testPcm(640))
  assert.equal(second.partial, '你好', 'VAD previews appear while the take is live')

  transport.emitMessage(JSON.stringify(completedEvent('你好。')))
  const afterUtterance = await handle.push(testPcm(320))
  assert.equal(afterUtterance.partial, '你好。', 'a completed utterance keeps its text in the preview')

  // The next utterance's preview is prefixed with the completed take, so the live line stays
  // cumulative across the utterance boundary.
  transport.emitMessage(JSON.stringify(previewEvent('Hello', ' world')))
  const previewingSecond = await handle.push(testPcm(320))
  assert.equal(previewingSecond.partial, '你好。Hello world')

  transport.emitMessage(JSON.stringify(completedEvent('Hello world.')))
  const afterSecond = await handle.push(testPcm(320))
  assert.equal(afterSecond.partial, '你好。Hello world.')

  const finishing = handle.finish()
  assert.equal(JSON.parse(transport.sentText.at(-1)).type, 'session.finish')
  assert.equal(
    transport.sentText.some((frame) => JSON.parse(frame).type === 'input_audio_buffer.commit'),
    false,
    'VAD mode sends no commit frame',
  )
  // The server flushes the last utterance after finish, then ends the session.
  transport.emitMessage(JSON.stringify(completedEvent('再见。')))
  transport.emitMessage(JSON.stringify({ type: 'session.finished' }))
  const result = await finishing
  assert.equal(result.text, '你好。Hello world.再见。')
  assert.equal(result.audioSeconds, (640 + 640 + 320 + 320 + 320) / (16000 * 2))
  assert.equal(transport.closed, true, 'the socket is released after the final transcript')
})

test('a live silent take settles empty on session.finished', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: SETTINGS })
  const finishing = handle.finish()
  transport.emitMessage(JSON.stringify({ type: 'session.finished' }))
  const result = await finishing
  assert.equal(result.text, '')
  assert.equal(transport.closed, true)
})

test('a live session fails with the vendor error code', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: SETTINGS })
  transport.emitMessage(
    JSON.stringify({ type: 'error', error: { code: 'rate_limit_exceeded', message: 'too many requests' } }),
  )
  await assert.rejects(handle.finish(), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'http')
    assert.match(error.message, /too many requests/)
    return true
  })
  assert.equal(transport.closed, true)
})
