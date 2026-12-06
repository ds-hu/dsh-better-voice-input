/**
 * Tencent Cloud realtime wire protocol: the signed `wss://…/asr/v2/{appId}` handshake
 * (sorted + URL-encoded query, HMAC-SHA1 signature), raw PCM16LE binary frames, the
 * `{"type": "end"}` text frame and the `{code, result:{slice_type, voice_text_str}, final}`
 * server messages. The shared session lifecycle is covered by test/cloud-streaming.test.mjs,
 * so these tests drive the codec directly.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

import { ProviderError } from '../packages/core/lib/http.js'
import { createStreamSession } from '../packages/cloud/lib/streaming/tencent.js'
import { createProtocolHarness, startHarnessSession, testPcm } from './support/cloud-stream-harness.mjs'

const SETTINGS = {
  appId: '1259228442',
  secretId: 'AKIDtestSecretId',
  secretKey: 'testSecretKey',
}

/** The documented realtime end-of-audio frame. */
const END_FRAME = '{"type": "end"}'

/**
 * Split a realtime URL into its URL object, the signed query (without the appended signature)
 * and the decoded signature.
 * @param {string} url - signed websocket URL.
 * @returns {{ parsed: URL, sortedQuery: string, signature: string, params: Record<string, string> }}
 */
function splitSignedUrl(url) {
  const parsed = new URL(url)
  const raw = url.slice(url.indexOf('?') + 1)
  const signatureAt = raw.lastIndexOf('&signature=')
  assert.ok(signatureAt > 0, 'the signature is appended to the query')
  const sortedQuery = raw.slice(0, signatureAt)
  const encodedSignature = raw.slice(signatureAt + '&signature='.length)
  /** @type {Record<string, string>} */
  const params = {}
  for (const part of sortedQuery.split('&')) {
    const separator = part.indexOf('=')
    params[part.slice(0, separator)] = decodeURIComponent(part.slice(separator + 1))
  }
  return { parsed, sortedQuery, signature: decodeURIComponent(encodedSignature), params }
}

test('url() builds the sorted, signed handshake query', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS, 'zh')
  const url = harness.protocol.url()
  const { parsed, sortedQuery, signature, params } = splitSignedUrl(url)

  assert.equal(parsed.protocol, 'wss:')
  assert.equal(parsed.host, 'asr.cloud.tencent.com')
  assert.equal(parsed.pathname, '/asr/v2/1259228442')

  const keys = sortedQuery.split('&').map((part) => part.slice(0, part.indexOf('=')))
  assert.deepEqual(keys, [...keys].sort(), 'query parameters use dictionary order')
  assert.deepEqual(Object.keys(params).sort(), [
    'engine_model_type',
    'expired',
    'needvad',
    'nonce',
    'secretid',
    'timestamp',
    'voice_format',
    'voice_id',
  ])
  assert.equal(params.engine_model_type, '16k_zh')
  assert.equal(params.needvad, '1')
  assert.equal(params.voice_format, '1')
  assert.equal(params.secretid, SETTINGS.secretId)
  assert.match(params.nonce, /^[1-9]\d{6}$/)
  assert.match(params.voice_id, /^[0-9a-f]{32}$/)
  const timestamp = Number(params.timestamp)
  assert.ok(Number.isInteger(timestamp) && Math.abs(timestamp - Date.now() / 1000) < 60)
  assert.equal(Number(params.expired), timestamp + 86400)

  // signature = base64(HMAC-SHA1(host + path + "?" + sorted query, secretKey)), no method prefix.
  const expected = createHmac('sha1', SETTINGS.secretKey)
    .update(`${parsed.host}${parsed.pathname}?${sortedQuery}`)
    .digest('base64')
  assert.equal(signature, expected)
  assert.match(signature, /^[A-Za-z0-9+/]{27}=$/)
  assert.equal(Buffer.from(signature, 'base64').length, 20)
  assert.equal(encodeURIComponent(signature), url.slice(url.indexOf('&signature=') + '&signature='.length))
})

test('language selects the realtime engine; auto keeps the configured default', () => {
  /**
   * @param {string} language - unified language code.
   * @param {Record<string, string>} [settings] - provider settings override.
   * @returns {string} the signed `engine_model_type`.
   */
  function engineOf(language, settings = SETTINGS) {
    const harness = createProtocolHarness(createStreamSession, settings, language)
    return splitSignedUrl(harness.protocol.url()).params.engine_model_type
  }

  assert.equal(engineOf('zh'), '16k_zh')
  assert.equal(engineOf('yue'), '16k_yue')
  assert.equal(engineOf('fil'), '16k_fil')
  assert.equal(engineOf('auto'), '16k_zh')
  assert.equal(engineOf('auto', { ...SETTINGS, engineType: '16k_en' }), '16k_en')
  assert.equal(engineOf('ja', { ...SETTINGS, engineType: '16k_en' }), '16k_ja')
})

test('an http baseURL signs the same path over ws and keeps a custom port', () => {
  const harness = createProtocolHarness(createStreamSession, { ...SETTINGS, baseURL: 'http://127.0.0.1:8080/' }, 'zh')
  const { parsed, sortedQuery, signature } = splitSignedUrl(harness.protocol.url())
  assert.equal(parsed.protocol, 'ws:')
  assert.equal(parsed.host, '127.0.0.1:8080')
  assert.equal(parsed.pathname, '/asr/v2/1259228442')
  const expected = createHmac('sha1', SETTINGS.secretKey)
    .update(`${parsed.host}${parsed.pathname}?${sortedQuery}`)
    .digest('base64')
  assert.equal(signature, expected)
})

test('an invalid baseURL is rejected as unsupported', () => {
  assert.throws(
    () => createProtocolHarness(createStreamSession, { ...SETTINGS, baseURL: 'ftp://example.test' }),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'unsupported')
      return true
    },
  )
})

test('authentication travels in the signed URL, with no auth headers', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  assert.equal(harness.protocol.headers, undefined, 'the realtime channel uses a signed URL')
  const url = harness.protocol.url()
  assert.equal(splitSignedUrl(url).params.secretid, SETTINGS.secretId)
  assert.ok(!url.includes(SETTINGS.secretKey), 'the secret key never appears in the URL')
})

test('url() is stable so the session signs exactly one handshake', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  assert.equal(harness.protocol.url(), harness.protocol.url())
})

test('push sends the PCM chunk unchanged as a binary frame', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  const pcm = testPcm(640, 9)
  harness.protocol.push(pcm)
  assert.equal(harness.sent.length, 1)
  assert.ok(harness.sent[0] instanceof Uint8Array)
  assert.deepEqual(harness.sent[0], pcm)
})

test('finish sends the documented end text frame', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.finish()
  assert.deepEqual(harness.sent, [END_FRAME])
})

test('slice_type 1 previews accumulate and slice_type 2 commits a segment', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  /** @param {Record<string, any>} frame - server message. */
  const deliver = (frame) => harness.protocol.message(JSON.stringify(frame))

  deliver({ code: 0, message: 'success', result: { slice_type: 0, voice_text_str: '' } })
  deliver({ code: 0, message: 'success', result: { slice_type: 1, voice_text_str: '你好' } })
  deliver({ code: 0, message: 'success', result: { slice_type: 1, voice_text_str: '你好世界' } })
  deliver({ code: 0, message: 'success', result: { slice_type: 2, voice_text_str: '你好世界。' } })
  deliver({ code: 0, message: 'success', result: { slice_type: 1, voice_text_str: '再见' } })
  deliver({ code: 0, message: 'success', result: { slice_type: 2, voice_text_str: '再见。' } })

  assert.deepEqual(harness.partials, [
    '你好',
    '你好世界',
    '你好世界。',
    '你好世界。再见',
    '你好世界。再见。',
  ])
  assert.deepEqual(harness.finals, [])
})

test('final: 1 settles the newest full transcript', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.message(JSON.stringify({ code: 0, result: { slice_type: 2, voice_text_str: '你好。' } }))
  harness.protocol.message(JSON.stringify({ code: 0, final: 1, result: { slice_type: 2, voice_text_str: '你好，世界。' } }))
  // A repeated final frame must not settle twice.
  harness.protocol.message(JSON.stringify({ code: 0, final: 1, result: { slice_type: 2, voice_text_str: '重复。' } }))
  assert.deepEqual(harness.finals, ['你好，世界。'])
})

test('final without a transcript settles with the committed text', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.message(JSON.stringify({ code: 0, result: { slice_type: 2, voice_text_str: '部分结果。' } }))
  harness.protocol.message(JSON.stringify({ code: 0, final: 1 }))
  assert.deepEqual(harness.finals, ['部分结果。'])
})

test('an empty final still settles the take with an empty transcript', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.message(JSON.stringify({ code: 0, final: 1 }))
  assert.deepEqual(harness.finals, [''])
})

test('a non-zero business code fails with the vendor code and message', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.message(JSON.stringify({ code: 4007, message: '音频解码失败' }))
  assert.equal(harness.failures.length, 1)
  const failure = harness.failures[0]
  assert.ok(failure instanceof ProviderError)
  assert.equal(failure.code, 'http')
  assert.equal(failure.status, 4007)
  assert.match(failure.message, /tencent 4007:/)
  assert.match(failure.message, /音频解码失败/)
})

test('a server close after committed text settles with that text', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.message(JSON.stringify({ code: 0, result: { slice_type: 2, voice_text_str: '部分结果。' } }))
  harness.protocol.close()
  assert.deepEqual(harness.finals, ['部分结果。'])
})

test('a server close without committed text leaves the take unsettled', () => {
  const harness = createProtocolHarness(createStreamSession, SETTINGS)
  harness.protocol.close()
  assert.deepEqual(harness.finals, [])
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
  const frame = Buffer.from(JSON.stringify({ code: 0, result: { slice_type: 2, voice_text_str: '你好。' } }), 'utf8')
  harness.protocol.message(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength))
  assert.deepEqual(harness.partials, ['你好。'])
})

test('a live session streams binary frames and resolves on final', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: SETTINGS })
  assert.match(transport.openedUrl, /^wss:\/\/asr\.cloud\.tencent\.com\/asr\/v2\/1259228442\?/)
  assert.equal(transport.openedHeaders, undefined, 'the handshake carries no auth header')

  const pcm = testPcm(640, 3)
  await handle.push(pcm)
  assert.equal(transport.sentBinary.length, 1)
  assert.deepEqual(transport.sentBinary[0], pcm)
  assert.deepEqual(transport.sentText, [], 'audio chunks are binary frames, not text')

  transport.emitMessage(JSON.stringify({ code: 0, result: { slice_type: 1, voice_text_str: '你好' } }))
  const interim = await handle.push(testPcm(320, 5))
  assert.equal(interim.partial, '你好')

  const finishing = handle.finish()
  assert.deepEqual(transport.sentText, [END_FRAME])
  transport.emitMessage(JSON.stringify({ code: 0, final: 1, result: { slice_type: 2, voice_text_str: '你好，世界。' } }))
  const result = await finishing
  assert.equal(result.text, '你好，世界。')
  assert.equal(result.audioSeconds, (640 + 320) / (16000 * 2))
  assert.equal(transport.closed, true, 'the socket is released after the final transcript')
})

test('a live silent take settles empty on the final frame', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: SETTINGS })
  const finishing = handle.finish()
  transport.emitMessage(JSON.stringify({ code: 0, final: 1 }))
  const result = await finishing
  assert.equal(result.text, '')
  assert.equal(transport.closed, true)
})

test('a live session settles committed text when the server closes first', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: SETTINGS })
  transport.emitMessage(JSON.stringify({ code: 0, result: { slice_type: 2, voice_text_str: '部分结果。' } }))
  transport.emitClose()
  const result = await handle.finish()
  assert.equal(result.text, '部分结果。')
})

test('a live session fails with the vendor business error', async () => {
  const { handle, transport } = await startHarnessSession(createStreamSession, { settings: SETTINGS })
  transport.emitMessage(JSON.stringify({ code: 4002, message: '鉴权失败' }))
  await assert.rejects(handle.finish(), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'http')
    assert.equal(error.status, 4002)
    assert.match(error.message, /鉴权失败/)
    return true
  })
  assert.equal(transport.closed, true)
})
