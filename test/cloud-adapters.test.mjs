/**
 * Wire-format tests for the 14 cloud vendor adapters.
 *
 * Each adapter is exercised as a pure function pair: `buildRequest({ settings, wav, language })`
 * produces `{ url, init }` (asserted for URL, method, headers and body shape) and
 * `parseResponse({ status, headers, body, text })` turns a mock response into `{ text }` or a
 * `ProviderError`. Nothing here touches the network or native modules; Soniox additionally runs
 * its multi-step `execute()` against an injected fake `fetchImpl` with a zero polling delay.
 *
 * Facts (endpoints, field names, response paths, limits) come from
 * docs/research/cloud-providers.md; changing a vendor protocol means updating it first.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

import { CLOUD_CATALOG } from '../packages/core/lib/catalog/cloud.js'
import { CLOUD_DESCRIPTORS } from '../packages/cloud/lib/catalog.js'
import { bearerHeaders } from '../packages/cloud/lib/adapters/_http.js'

import * as cohere from '../packages/cloud/lib/adapters/cohere.js'
import * as dashscope from '../packages/cloud/lib/adapters/dashscope.js'
import * as deepseek from '../packages/cloud/lib/adapters/deepseek.js'
import * as elevenlabs from '../packages/cloud/lib/adapters/elevenlabs.js'
import * as gemini from '../packages/cloud/lib/adapters/gemini.js'
import * as mimo from '../packages/cloud/lib/adapters/mimo.js'
import * as openai from '../packages/cloud/lib/adapters/openai.js'
import * as openrouter from '../packages/cloud/lib/adapters/openrouter.js'
import * as siliconflow from '../packages/cloud/lib/adapters/siliconflow.js'
import * as soniox from '../packages/cloud/lib/adapters/soniox.js'
import * as stepaudio from '../packages/cloud/lib/adapters/stepaudio.js'
import * as tencent from '../packages/cloud/lib/adapters/tencent.js'
import * as volc from '../packages/cloud/lib/adapters/volc.js'
import * as zhipu from '../packages/cloud/lib/adapters/zhipu.js'

/** All adapter namespaces by vendor id (same keys as `CLOUD_CATALOG[*].vendor`). */
const ADAPTERS = {
  siliconflow,
  volc,
  elevenlabs,
  openai,
  openrouter,
  dashscope,
  deepseek,
  gemini,
  mimo,
  tencent,
  soniox,
  stepaudio,
  zhipu,
  cohere,
}

const CATALOG_BY_VENDOR = new Map(CLOUD_CATALOG.map((record) => [record.vendor, record]))
const DESCRIPTOR_BY_VENDOR = new Map(CLOUD_DESCRIPTORS.map((descriptor) => [descriptor.vendor, descriptor]))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * Build a canonical 16 kHz mono PCM16 WAV (44-byte header + silence), exactly what the
 * service layer hands the adapters.
 * @param {number} [seconds]
 * @returns {Uint8Array}
 */
function makeWav(seconds = 1) {
  const sampleRate = 16_000
  const channels = 1
  const bitsPerSample = 16
  const blockAlign = (channels * bitsPerSample) / 8
  const dataBytes = Math.round(seconds * sampleRate * blockAlign)
  const bytes = new Uint8Array(44 + dataBytes)
  const view = new DataView(bytes.buffer)
  const ascii = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)
  ascii(36, 'data')
  view.setUint32(40, dataBytes, true)
  return bytes
}

const WAV = makeWav(1)

/**
 * Settings as the core factory would merge them: field defaults plus placeholder secrets.
 * @param {string} vendor
 * @param {Record<string, any>} [overrides]
 * @returns {Record<string, any>}
 */
function settingsFor(vendor, overrides = {}) {
  const record = CATALOG_BY_VENDOR.get(vendor)
  assert.ok(record, `unknown vendor ${vendor}`)
  /** @type {Record<string, any>} */
  const settings = {}
  for (const field of record.fields) {
    if (field.default !== undefined) settings[field.key] = field.default
    if (field.type === 'secret') settings[field.key] = `test-${field.key}`
  }
  return { ...settings, ...overrides }
}

/**
 * Mock of the `{ status, headers, body, text }` value the core `fetchJson` returns
 * (headers are a lowercase plain object there, which is what `headerValue` must accept).
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function mockResponse(status, body, headers = {}) {
  return { status, headers, body, text: body === undefined ? '' : JSON.stringify(body) }
}

/**
 * @param {() => unknown} fn
 * @param {'missing-credential'|'http'|'timeout'|'network'|'parse'|'unsupported'} code
 * @param {{ status?: number, message?: RegExp }} [expectation]
 */
function assertProviderError(fn, code, expectation = {}) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'ProviderError')
    assert.equal(error.code, code)
    if (expectation.status !== undefined) assert.equal(error.status, expectation.status)
    if (expectation.message !== undefined) assert.match(error.message, expectation.message)
    return true
  })
}

// ---------------------------------------------------------------------------
// Cross-vendor invariants
// ---------------------------------------------------------------------------

/** §16 mapping table: unified code -> vendor parameter (undefined = omit / ignore). */
const LANGUAGE_EXPECTATIONS = {
  siliconflow: { auto: undefined, zh: undefined, en: undefined },
  volc: { auto: undefined, zh: 'zh-CN', yue: 'yue-CN', en: 'en-US', ja: 'ja-JP', ko: 'ko-KR' },
  elevenlabs: { auto: undefined, zh: 'zh', yue: 'yue', en: 'en', ja: 'ja', ko: 'ko' },
  openai: { auto: undefined, zh: 'zh', en: 'en', ja: 'ja' },
  openrouter: { auto: undefined, zh: 'zh', en: 'en', yue: 'yue' },
  dashscope: { auto: undefined, zh: 'zh', en: 'en', ja: 'ja', yue: undefined, hi: undefined, fil: undefined },
  deepseek: { auto: undefined, zh: undefined, en: undefined },
  gemini: { auto: undefined, zh: 'cmn-Hans-CN', yue: 'yue-Hant-HK', en: 'en-US', ja: 'ja-JP', ko: 'ko-KR' },
  mimo: { auto: 'auto', zh: 'zh', en: 'en', ja: 'auto' },
  tencent: { auto: undefined, zh: '16k_zh', yue: '16k_yue', en: '16k_en', ja: '16k_ja', ko: '16k_ko' },
  soniox: { auto: undefined, zh: 'zh', en: 'en', tl: 'tl' },
  stepaudio: { auto: undefined, zh: undefined, en: undefined },
  zhipu: { auto: undefined, zh: undefined },
  cohere: { zh: 'zh', en: 'en', ja: 'ja', ar: 'ar' },
}

test('unified language codes map to each vendor’s documented parameter', () => {
  for (const [vendor, expectations] of Object.entries(LANGUAGE_EXPECTATIONS)) {
    for (const [language, expected] of Object.entries(expectations)) {
      assert.equal(ADAPTERS[vendor].mapLanguage(language), expected, `${vendor} ${language}`)
    }
  }
})

test('every advertised language can be expressed by its adapter', () => {
  for (const record of CLOUD_CATALOG) {
    const adapter = ADAPTERS[record.vendor]
    for (const language of record.languages) {
      if (language === 'auto') continue
      assert.doesNotThrow(() => adapter.mapLanguage(language), `${record.vendor} advertises ${language}`)
    }
  }
  // Cohere has no auto detection, but an unsupported language must fail loudly.
  assertProviderError(() => cohere.mapLanguage('yue'), 'unsupported')
  // MiMo accepts only auto/zh/en and falls back defensively for anything else.
  assert.equal(mimo.mapLanguage('ko'), 'auto')
  // DashScope only sends the 11 documented hints; the rest are left to auto detection.
  assert.equal(dashscope.mapLanguage('yue'), undefined)
})

test('every single-request adapter builds an absolute POST request with a body', () => {
  for (const descriptor of CLOUD_DESCRIPTORS) {
    if (typeof descriptor.buildRequest !== 'function') continue
    const request = descriptor.buildRequest({ settings: settingsFor(descriptor.vendor), wav: WAV, language: 'auto' })
    assert.match(request.url, /^https:\/\//, `${descriptor.id} url`)
    assert.equal(request.init.method, 'POST', `${descriptor.id} method`)
    assert.notEqual(request.init.body, undefined, `${descriptor.id} body`)
    const headers = request.init.headers ?? {}
    const headerNames = Object.keys(headers).map((key) => key.toLowerCase())
    if (request.init.body instanceof FormData) {
      // The runtime generates the multipart boundary; a manual Content-Type breaks parsing.
      assert.ok(!headerNames.includes('content-type'), `${descriptor.id} must not set multipart Content-Type`)
    } else if (typeof request.init.body === 'string') {
      assert.ok(headerNames.includes('content-type'), `${descriptor.id} JSON body needs Content-Type`)
    }
  }
})

test('bearerHeaders omits Authorization for an empty optional key', () => {
  // Required-key vendors are enforced by readProviderSettings; this helper only has to avoid a
  // malformed `Bearer ` header for the optional OpenAI-compatible key (contract v0.2).
  assert.deepEqual(bearerHeaders('sk-test'), { Authorization: 'Bearer sk-test' })
  assert.deepEqual(bearerHeaders(''), {})
  assert.deepEqual(bearerHeaders('   '), {})
  assert.deepEqual(bearerHeaders(undefined), {})
})

/** Successful response fixtures per vendor (Soniox is exercised through execute()). */
const SUCCESS_FIXTURES = {
  siliconflow: { body: { text: ' hello ' }, text: 'hello' },
  volc: { body: { result: { text: 'hello' } }, headers: { 'x-api-status-code': '20000000' }, text: 'hello' },
  elevenlabs: { body: { text: 'hello' }, text: 'hello' },
  openai: { body: { text: 'hello' }, text: 'hello' },
  openrouter: { body: { text: 'hello' }, text: 'hello' },
  dashscope: { body: { output: { text: 'hello' } }, text: 'hello' },
  deepseek: { body: { text: 'hello' }, text: 'hello' },
  gemini: {
    body: { candidates: [{ content: { parts: [{ audioTranscription: { text: 'hel' } }, { text: 'lo' }] } }] },
    text: 'hello',
  },
  mimo: { body: { choices: [{ message: { content: 'hello' } }] }, text: 'hello' },
  tencent: { body: { code: 0, flash_result: [{ text: 'hello' }, { text: ' world' }] }, text: 'hello\nworld' },
  stepaudio: { body: { text: 'hello' }, text: 'hello' },
  zhipu: { body: { text: 'hello' }, text: 'hello' },
  cohere: { body: { text: 'hello' }, text: 'hello' },
}

/** Well-formed responses that carry no text: every vendor reports a parse failure. */
const EMPTY_FIXTURES = {
  siliconflow: { text: '' },
  volc: { result: { text: '' } },
  elevenlabs: { text: '' },
  openai: { text: '' },
  openrouter: { text: '' },
  dashscope: { output: { text: '' } },
  deepseek: { text: '' },
  gemini: { candidates: [{ content: { parts: [] } }] },
  mimo: { choices: [{ message: { content: '' } }] },
  tencent: { code: 0, flash_result: [] },
  stepaudio: { text: '' },
  zhipu: { text: '' },
  cohere: { text: '' },
}

test('successful responses expose the transcript at the documented JSON path', () => {
  for (const [vendor, fixture] of Object.entries(SUCCESS_FIXTURES)) {
    const adapter = ADAPTERS[vendor]
    const result = adapter.parseResponse({
      status: 200,
      headers: fixture.headers ?? {},
      body: fixture.body,
      text: JSON.stringify(fixture.body),
    })
    assert.deepEqual(result, { text: fixture.text }, vendor)
  }
})

test('empty transcripts are reported as parse failures (except Volc silence)', () => {
  for (const [vendor, body] of Object.entries(EMPTY_FIXTURES)) {
    const headers = vendor === 'volc' ? { 'x-api-status-code': '20000000' } : {}
    assertProviderError(
      () => ADAPTERS[vendor].parseResponse({ status: 200, headers, body, text: JSON.stringify(body) }),
      'parse',
      { message: /empty transcript/ },
    )
  }
  // Volc signals "no speech detected" with a dedicated business status: empty text, no error.
  assert.deepEqual(
    volc.parseResponse({ status: 200, headers: { 'x-api-status-code': '20000003' }, body: {}, text: '' }),
    { text: '' },
  )
})

test('HTTP error statuses become ProviderError(http) with the vendor message and status', () => {
  for (const descriptor of CLOUD_DESCRIPTORS) {
    if (typeof descriptor.parseResponse !== 'function') continue
    assertProviderError(
      () => descriptor.parseResponse(mockResponse(401, { message: 'bad key' })),
      'http',
      { status: 401, message: /bad key/ },
    )
  }
})

test('vendor-specific error bodies are extracted into readable messages', () => {
  const cases = {
    siliconflow: mockResponse(400, { code: 20012, message: 'invalid token' }),
    volc: mockResponse(200, {}, { 'x-api-status-code': '45000001', 'x-api-message': 'invalid audio' }),
    elevenlabs: mockResponse(422, { detail: { message: 'bad model id' } }),
    openai: mockResponse(400, { error: { message: 'model not found' } }),
    openrouter: mockResponse(400, { error: { message: 'bad model slug' } }),
    dashscope: mockResponse(400, { code: 'InvalidParameter', message: 'bad parameter' }),
    deepseek: mockResponse(400, { error: { message: 'bad file' } }),
    gemini: mockResponse(400, { error: { message: 'API key not valid' } }),
    mimo: mockResponse(400, { message: 'bad audio' }),
    tencent: mockResponse(200, { code: 4001, message: 'signature error' }),
    stepaudio: mockResponse(400, { error: { message: 'unexpected field' } }),
    zhipu: mockResponse(200, { code: 1213, message: 'bad request' }),
    cohere: mockResponse(422, { message: 'invalid language' }),
  }
  const expected = {
    siliconflow: /invalid token/,
    volc: /invalid audio/,
    elevenlabs: /bad model id/,
    openai: /model not found/,
    openrouter: /bad model slug/,
    dashscope: /bad parameter/,
    deepseek: /bad file/,
    gemini: /API key not valid/,
    mimo: /bad audio/,
    tencent: /signature error/,
    stepaudio: /unexpected field/,
    zhipu: /bad request/,
    cohere: /invalid language/,
  }
  for (const [vendor, response] of Object.entries(cases)) {
    assertProviderError(() => ADAPTERS[vendor].parseResponse(response), 'http', { message: expected[vendor] })
  }
})

test('remote error messages are truncated and never dump the whole body', () => {
  const longMessage = 'x'.repeat(2_000)
  assert.throws(
    () => openai.parseResponse(mockResponse(500, { error: { message: longMessage } })),
    (error) => {
      assert.equal(error.code, 'http')
      assert.ok(error.message.length < 400, `message length ${error.message.length}`)
      assert.match(error.message, /…/)
      return true
    },
  )
})

// ---------------------------------------------------------------------------
// Per-vendor request shapes
// ---------------------------------------------------------------------------

test('siliconflow: multipart model + file, no language parameter', () => {
  const settings = settingsFor('siliconflow', { model: 'TeleAI/TeleSpeechASR' })
  const request = siliconflow.buildRequest({ settings, wav: WAV, language: 'auto' })
  assert.equal(request.url, 'https://api.siliconflow.cn/v1/audio/transcriptions')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  assert.equal(request.init.body.get('model'), 'TeleAI/TeleSpeechASR')
  const file = request.init.body.get('file')
  assert.equal(file.name, 'audio.wav')
  assert.equal(file.type, 'audio/wav')
  assert.equal(file.size, WAV.byteLength)
  assert.equal(request.init.body.get('language'), null)
})

test('volc: flash JSON+base64 with resource header, new and legacy auth, silence status', () => {
  const settings = settingsFor('volc', { uid: 'user-1' })
  const request = volc.buildRequest({ settings, wav: WAV, language: 'auto' })
  assert.equal(request.url, 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash')
  assert.equal(request.init.headers['X-Api-Key'], 'test-apiKey')
  assert.equal(request.init.headers['X-Api-Resource-Id'], 'volc.bigasr.auc_turbo')
  assert.equal(request.init.headers['X-Api-Sequence'], '-1')
  assert.match(request.init.headers['X-Api-Request-Id'], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  const body = JSON.parse(request.init.body)
  assert.equal(body.user.uid, 'user-1')
  assert.equal(body.audio.data, Buffer.from(WAV).toString('base64'))
  assert.equal(body.audio.format, 'wav')
  assert.equal(body.audio.rate, 16000)
  assert.equal(body.audio.bits, 16)
  assert.equal(body.audio.channel, 1)
  assert.equal(body.audio.language, undefined, 'auto must omit the language field')
  assert.equal(body.request.model_name, 'bigmodel')
  assert.equal(body.request.enable_auto_lang, true)

  const explicit = volc.buildRequest({ settings, wav: WAV, language: 'zh' })
  const explicitBody = JSON.parse(explicit.init.body)
  assert.equal(explicitBody.audio.language, 'zh-CN')
  assert.equal(explicitBody.request.enable_auto_lang, undefined, 'auto language flag is exclusive with audio.language')

  const legacy = volc.buildRequest({ settings: settingsFor('volc', { apiKey: undefined }), wav: WAV, language: 'auto' })
  assert.equal(legacy.init.headers['X-Api-App-Key'], 'test-appKey')
  assert.equal(legacy.init.headers['X-Api-Access-Key'], 'test-accessKey')
  assert.equal(legacy.init.headers['X-Api-Key'], undefined)

  assertProviderError(
    () => volc.buildRequest({ settings: { baseURL: 'https://openspeech.bytedance.com' }, wav: WAV, language: 'auto' }),
    'missing-credential',
  )
})

test('elevenlabs: multipart with required model_id and optional language_code', () => {
  const auto = elevenlabs.buildRequest({ settings: settingsFor('elevenlabs'), wav: WAV, language: 'auto' })
  assert.equal(auto.url, 'https://api.elevenlabs.io/v1/speech-to-text')
  assert.equal(auto.init.headers['xi-api-key'], 'test-apiKey')
  assert.equal(auto.init.body.get('model_id'), 'scribe_v3')
  assert.equal(auto.init.body.get('tag_audio_events'), 'false')
  assert.equal(auto.init.body.get('num_speakers'), '1')
  assert.equal(auto.init.body.get('language_code'), null)
  const explicit = elevenlabs.buildRequest({ settings: settingsFor('elevenlabs'), wav: WAV, language: 'yue' })
  assert.equal(explicit.init.body.get('language_code'), 'yue')
  // `auto` must never be sent as a language code: the API treats it as invalid.
  assert.notEqual(auto.init.body.get('language_code'), 'auto')
  assertProviderError(
    () => elevenlabs.parseResponse(mockResponse(422, { detail: 'language_code invalid' })),
    'http',
    { status: 422, message: /language_code invalid/ },
  )
})

test('openai: multipart model, response_format, optional prompt and language', () => {
  const settings = settingsFor('openai', { prompt: '术语：DSH' })
  const request = openai.buildRequest({ settings, wav: WAV, language: 'ja' })
  assert.equal(request.url, 'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  assert.equal(request.init.body.get('model'), 'gpt-transcribe')
  assert.equal(request.init.body.get('response_format'), 'json')
  assert.equal(request.init.body.get('language'), 'ja')
  assert.equal(request.init.body.get('prompt'), '术语：DSH')
  const auto = openai.buildRequest({ settings: settingsFor('openai'), wav: WAV, language: 'auto' })
  assert.equal(auto.init.body.get('language'), null)
  // baseURL is user-configurable: compatible third-party gateways must work.
  const proxied = openai.buildRequest({ settings: settingsFor('openai', { baseURL: 'https://example.com/openai/v1/' }), wav: WAV, language: 'auto' })
  assert.equal(proxied.url, 'https://example.com/openai/v1/audio/transcriptions')
})

test('openai: an empty key sends no Authorization header (self-hosted compatible gateway)', () => {
  // v0.2: `bvi-cloud-openai` doubles as the OpenAI-compatible self-hosted entry. A keyless
  // gateway must receive no Authorization header at all (not `Bearer `), while the configured
  // baseURL/model still drive the request.
  const keyless = openai.buildRequest({
    settings: settingsFor('openai', { apiKey: '', baseURL: 'http://127.0.0.1:8000/v1', model: 'x-asr' }),
    wav: WAV,
    language: 'auto',
  })
  assert.equal(keyless.url, 'http://127.0.0.1:8000/v1/audio/transcriptions')
  assert.deepEqual(keyless.init.headers, {})
  assert.equal(keyless.init.body.get('model'), 'x-asr')
  assert.equal(keyless.init.body.get('response_format'), 'json')
  assert.equal(keyless.init.body.get('file').size, WAV.byteLength)
  // An unset key behaves exactly like an empty one.
  const unset = openai.buildRequest({ settings: settingsFor('openai', { apiKey: undefined }), wav: WAV, language: 'auto' })
  assert.deepEqual(unset.init.headers, {})
  // A provided key still produces the bearer header (OpenAI itself).
  const keyed = openai.buildRequest({ settings: settingsFor('openai', { apiKey: 'sk-live' }), wav: WAV, language: 'auto' })
  assert.deepEqual(keyed.init.headers, { Authorization: 'Bearer sk-live' })
})

test('openrouter: JSON with raw base64 input_audio and required format', () => {
  const request = openrouter.buildRequest({
    settings: settingsFor('openrouter', { model: 'openai/whisper-large-v3' }),
    wav: WAV,
    language: 'zh',
  })
  assert.equal(request.url, 'https://openrouter.ai/api/v1/audio/transcriptions')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  const body = JSON.parse(request.init.body)
  assert.equal(body.model, 'openai/whisper-large-v3')
  assert.equal(body.input_audio.format, 'wav')
  assert.equal(body.input_audio.data, Buffer.from(WAV).toString('base64'))
  assert.ok(!body.input_audio.data.startsWith('data:'), 'OpenRouter wants raw base64, not a data URI')
  assert.equal(body.language, 'zh')
  assert.equal(JSON.parse(openrouter.buildRequest({ settings: settingsFor('openrouter'), wav: WAV, language: 'auto' }).init.body).language, undefined)
})

test('dashscope: JSON data URI, SSE disabled and official language hints', () => {
  const settings = settingsFor('dashscope', { keepDialect: 'true' })
  const request = dashscope.buildRequest({ settings, wav: WAV, language: 'zh' })
  assert.equal(request.url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  assert.equal(request.init.headers['X-DashScope-SSE'], 'disable')
  const body = JSON.parse(request.init.body)
  assert.equal(body.model, 'qwen-audio-3.1-asr-flash')
  assert.equal(body.input.messages[0].content[0].type, 'input_audio')
  assert.ok(body.input.messages[0].content[0].input_audio.data.startsWith('data:audio/wav;base64,'))
  assert.equal(body.parameters.format, 'wav')
  assert.equal(body.parameters.sample_rate, '16000')
  assert.deepEqual(body.parameters.language_hints, ['zh'])
  assert.equal(body.parameters.keep_dialect, true)
  assert.equal(body.parameters.disfluency_removal_enabled, undefined)
  // yue has no documented hint: it must be omitted so the model auto-detects instead.
  const yue = JSON.parse(dashscope.buildRequest({ settings: settingsFor('dashscope'), wav: WAV, language: 'yue' }).init.body)
  assert.equal(yue.parameters.language_hints, undefined)
  // Omni-style chat-shaped responses are accepted as a fallback.
  assert.deepEqual(
    dashscope.parseResponse(mockResponse(200, { output: { choices: [{ message: { content: [{ text: '你' }, { text: '好' }] } }] } })),
    { text: '你好' },
  )
})

test('deepseek: multipart with only a file, enforcing the 8 MiB / 120 s limits', () => {
  const request = deepseek.buildRequest({ settings: settingsFor('deepseek'), wav: WAV, language: 'auto' })
  assert.equal(request.url, 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  assert.equal(request.init.body.get('file').size, WAV.byteLength)
  assert.equal(request.init.body.get('model'), null)
  assertProviderError(
    () => deepseek.buildRequest({ settings: settingsFor('deepseek'), wav: makeWav(121), language: 'auto' }),
    'unsupported',
    { message: /120 s/ },
  )
  const oversized = new Uint8Array(8 * 1024 * 1024 + 44)
  oversized.set(WAV.subarray(0, 44))
  assertProviderError(
    () => deepseek.buildRequest({ settings: settingsFor('deepseek'), wav: oversized, language: 'auto' }),
    'unsupported',
    { message: /MiB/ },
  )
})

test('gemini: inline WAV with BCP-47 languageCodes and transcription mode', () => {
  const request = gemini.buildRequest({
    settings: settingsFor('gemini', { mode: 'VERBATIM' }),
    wav: WAV,
    language: 'yue',
  })
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-transcribe:generateContent')
  assert.equal(request.init.headers['x-goog-api-key'], 'test-apiKey')
  const body = JSON.parse(request.init.body)
  assert.equal(body.contents[0].parts[0].inlineData.mimeType, 'audio/wav')
  assert.equal(body.contents[0].parts[0].inlineData.data, Buffer.from(WAV).toString('base64'))
  assert.equal(body.generationConfig.audioTranscriptionConfig.mode, 'VERBATIM')
  assert.deepEqual(body.generationConfig.audioTranscriptionConfig.languageCodes, ['yue-Hant-HK'])
  const auto = JSON.parse(gemini.buildRequest({ settings: settingsFor('gemini'), wav: WAV, language: 'auto' }).init.body)
  assert.equal(auto.generationConfig.audioTranscriptionConfig.languageCodes, undefined, 'auto must omit languageCodes')
  // A model id with the REST prefix must not produce `models/models/...`.
  const prefixed = gemini.buildRequest({ settings: settingsFor('gemini', { model: 'models/gemini-3.5-transcribe' }), wav: WAV, language: 'auto' })
  assert.equal(prefixed.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-transcribe:generateContent')
})

test('mimo: chat/completions with data URI and asr_options.language', () => {
  const request = mimo.buildRequest({ settings: settingsFor('mimo'), wav: WAV, language: 'zh' })
  assert.equal(request.url, 'https://api.xiaomimimo.com/v1/chat/completions')
  assert.equal(request.init.headers['api-key'], 'test-apiKey')
  const body = JSON.parse(request.init.body)
  assert.equal(body.model, 'mimo-v2.5-asr')
  assert.equal(body.messages[0].role, 'user')
  assert.equal(body.messages[0].content[0].type, 'input_audio')
  assert.ok(body.messages[0].content[0].input_audio.data.startsWith('data:audio/wav;base64,'))
  assert.equal(body.asr_options.language, 'zh')
  const auto = JSON.parse(mimo.buildRequest({ settings: settingsFor('mimo'), wav: WAV, language: 'auto' }).init.body)
  assert.equal(auto.asr_options.language, 'auto')
})

test('tencent: HMAC-SHA1 signature over the sorted query, raw WAV body, flash_result parsing', () => {
  const settings = settingsFor('tencent', {
    appId: '1250000000',
    secretId: 'AKIDtest',
    secretKey: 'secret-key',
  })
  const request = tencent.buildRequest({ settings, wav: WAV, language: 'zh' })
  const url = new URL(request.url)
  assert.equal(url.origin, 'https://asr.cloud.tencent.com')
  assert.equal(url.pathname, '/asr/flash/v1/1250000000')
  assert.equal(url.searchParams.get('engine_type'), '16k_zh')
  assert.equal(url.searchParams.get('secretid'), 'AKIDtest')
  assert.equal(url.searchParams.get('voice_format'), 'wav')
  const timestamp = Number(url.searchParams.get('timestamp'))
  assert.ok(Number.isInteger(timestamp), 'timestamp is unix seconds')
  assert.ok(Math.abs(timestamp - Date.now() / 1000) < 60, 'timestamp must be fresh (server tolerance is 3 min)')
  // The signed string must be byte-identical to the sent query and cover POST+host+path.
  const sortedQuery = url.search.slice(1)
  assert.equal(
    sortedQuery,
    'engine_type=16k_zh&secretid=AKIDtest&timestamp=' + url.searchParams.get('timestamp') + '&voice_format=wav',
  )
  const expectedSignature = createHmac('sha1', 'secret-key')
    .update(`POSTasr.cloud.tencent.com/asr/flash/v1/1250000000?${sortedQuery}`)
    .digest('base64')
  assert.equal(request.init.headers.Authorization, expectedSignature)
  assert.equal(request.init.headers['Content-Type'], 'application/octet-stream')
  assert.equal(request.init.body, WAV, 'the raw WAV bytes are the body, no multipart')

  // A configurable proxy changes the signed host as well.
  const proxied = tencent.buildRequest({ settings: { ...settings, baseURL: 'https://asr.example.com' }, wav: WAV, language: 'en' })
  const proxiedUrl = new URL(proxied.url)
  assert.equal(proxiedUrl.origin, 'https://asr.example.com')
  assert.equal(proxiedUrl.searchParams.get('engine_type'), '16k_en')
  const proxiedQuery = proxiedUrl.search.slice(1)
  assert.equal(
    proxied.init.headers.Authorization,
    createHmac('sha1', 'secret-key').update(`POSTasr.example.com/asr/flash/v1/1250000000?${proxiedQuery}`).digest('base64'),
  )

  // auto maps to the configured default engine; unsupported languages are rejected.
  assert.equal(tencent.mapLanguage('auto'), undefined)
  const auto = tencent.buildRequest({ settings, wav: WAV, language: 'auto' })
  assert.equal(new URL(auto.url).searchParams.get('engine_type'), '16k_zh')
  const custom = tencent.buildRequest({ settings: { ...settings, engineType: '16k_zh_en' }, wav: WAV, language: 'auto' })
  assert.equal(new URL(custom.url).searchParams.get('engine_type'), '16k_zh_en')
  assertProviderError(() => tencent.mapLanguage('it'), 'unsupported')

  assert.deepEqual(
    tencent.parseResponse(mockResponse(200, { code: 0, message: 'success', flash_result: [{ text: '你好' }, { text: '世界' }] })),
    { text: '你好\n世界' },
  )
  assertProviderError(() => tencent.parseResponse(mockResponse(200, { code: 4001, message: 'sign error' })), 'http', {
    message: /sign error/,
  })
})

test('stepaudio: synchronous multipart with required response_format', () => {
  const request = stepaudio.buildRequest({ settings: settingsFor('stepaudio'), wav: WAV, language: 'auto' })
  assert.equal(request.url, 'https://api.stepfun.com/v1/audio/transcriptions')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  assert.equal(request.init.body.get('model'), 'stepaudio-2.5-asr')
  assert.equal(request.init.body.get('response_format'), 'json')
  assert.equal(request.init.body.get('file').type, 'audio/wav')
  assert.equal(request.init.body.get('language'), null)
})

test('zhipu: multipart with stream=false, prompt, and the 30 s preflight check', () => {
  const settings = settingsFor('zhipu', { prompt: '领域词' })
  const request = zhipu.buildRequest({ settings, wav: WAV, language: 'auto' })
  assert.equal(request.url, 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  assert.equal(request.init.body.get('model'), 'glm-asr-2512')
  assert.equal(request.init.body.get('stream'), 'false')
  assert.equal(request.init.body.get('prompt'), '领域词')
  assertProviderError(
    () => zhipu.buildRequest({ settings: settingsFor('zhipu'), wav: makeWav(31), language: 'auto' }),
    'unsupported',
    { message: /30 s/ },
  )
  // Zhipu reports some errors as HTTP 200 + { code, message }.
  assertProviderError(() => zhipu.parseResponse(mockResponse(200, { code: 1213, message: 'invalid request' })), 'http', {
    message: /invalid request/,
  })
})

test('cohere: required concrete language, no auto detection', () => {
  const request = cohere.buildRequest({ settings: settingsFor('cohere'), wav: WAV, language: 'ar' })
  assert.equal(request.url, 'https://api.cohere.com/v2/audio/transcriptions')
  assert.equal(request.init.headers.Authorization, 'Bearer test-apiKey')
  assert.equal(request.init.body.get('model'), 'cohere-transcribe-03-2026')
  assert.equal(request.init.body.get('language'), 'ar')
  assert.equal(request.init.body.get('file').type, 'audio/wav')
  // A stale `auto` selection falls back to the configured default language.
  const auto = cohere.buildRequest({ settings: settingsFor('cohere'), wav: WAV, language: 'auto' })
  assert.equal(auto.init.body.get('language'), 'zh')
  // Languages Cohere cannot express fail with a readable error.
  assertProviderError(
    () => cohere.buildRequest({ settings: settingsFor('cohere'), wav: WAV, language: 'yue' }),
    'unsupported',
    { message: /yue/ },
  )
})

// ---------------------------------------------------------------------------
// Soniox multi-step flow
// ---------------------------------------------------------------------------

/** Minimal `Response` builder for the fake fetch used by the Soniox tests. */
function fakeResponse(body, status = 200) {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

test('soniox: upload -> create -> poll -> transcript, then remote cleanup', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ path: new URL(url).pathname, method: init.method ?? 'GET', init })
    if (url.endsWith('/v1/files')) return fakeResponse({ id: 'file-1' })
    if (url.endsWith('/v1/transcriptions')) return fakeResponse({ id: 'tr-1', status: 'queued' })
    if (url.endsWith('/v1/transcriptions/tr-1')) return fakeResponse({ id: 'tr-1', status: 'completed' })
    if (url.endsWith('/v1/transcriptions/tr-1/transcript')) {
      return fakeResponse({ tokens: [{ text: '你' }, { text: '好' }, { text: '。' }] })
    }
    if (init.method === 'DELETE') return fakeResponse(undefined)
    throw new Error(`unexpected request ${url}`)
  }
  const result = await soniox.execute({
    settings: { apiKey: 'test-apiKey', pollIntervalMs: 0, pollTimeoutMs: 10 },
    wav: WAV,
    language: 'zh',
    signal: new AbortController().signal,
    fetchImpl,
  })
  assert.deepEqual(result, { text: '你好。' })
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    [
      'POST /v1/files',
      'POST /v1/transcriptions',
      'GET /v1/transcriptions/tr-1',
      'GET /v1/transcriptions/tr-1/transcript',
      'DELETE /v1/transcriptions/tr-1',
      'DELETE /v1/files/file-1',
    ],
  )
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-apiKey')
  assert.ok(calls[0].init.body instanceof FormData)
  assert.equal(calls[0].init.body.get('file').size, WAV.byteLength)
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    model: 'stt-async-v6',
    file_id: 'file-1',
    language_hints: ['zh'],
    language_hints_strict: false,
  })
})

test('soniox: prefers the whole transcript text over tokens', async () => {
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/v1/files')) return fakeResponse({ id: 'file-1' })
    if (url.endsWith('/v1/transcriptions')) return fakeResponse({ id: 'tr-1', status: 'completed' })
    if (url.endsWith('/v1/transcriptions/tr-1/transcript')) return fakeResponse({ text: '整段文本', tokens: [{ text: 'x' }] })
    if (init.method === 'DELETE') return fakeResponse(undefined)
    throw new Error(`unexpected request ${url}`)
  }
  const result = await soniox.execute({
    settings: { apiKey: 'test-apiKey', pollIntervalMs: 0 },
    wav: WAV,
    language: 'auto',
    signal: new AbortController().signal,
    fetchImpl,
  })
  assert.deepEqual(result, { text: '整段文本' })
})

test('soniox: a failed job reports a readable error and still cleans up', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
    if (url.endsWith('/v1/files')) return fakeResponse({ id: 'file-1' })
    if (url.endsWith('/v1/transcriptions')) return fakeResponse({ id: 'tr-1', status: 'queued' })
    if (url.endsWith('/v1/transcriptions/tr-1')) return fakeResponse({ id: 'tr-1', status: 'error', error_message: 'invalid audio' })
    if (init.method === 'DELETE') return fakeResponse(undefined)
    throw new Error(`unexpected request ${url}`)
  }
  await assert.rejects(
    soniox.execute({
      settings: { apiKey: 'test-apiKey', pollIntervalMs: 0 },
      wav: WAV,
      language: 'auto',
      signal: new AbortController().signal,
      fetchImpl,
    }),
    (error) => {
      assert.equal(error.code, 'http')
      assert.match(error.message, /invalid audio/)
      return true
    },
  )
  assert.ok(calls.includes('DELETE /v1/transcriptions/tr-1'), calls.join(', '))
  assert.ok(calls.includes('DELETE /v1/files/file-1'), calls.join(', '))
})

test('soniox: polling is bounded and reports a timeout without waiting on the clock', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
    if (url.endsWith('/v1/files')) return fakeResponse({ id: 'file-1' })
    if (url.endsWith('/v1/transcriptions')) return fakeResponse({ id: 'tr-1', status: 'processing' })
    if (url.endsWith('/v1/transcriptions/tr-1')) return fakeResponse({ id: 'tr-1', status: 'processing' })
    if (init.method === 'DELETE') return fakeResponse(undefined)
    throw new Error(`unexpected request ${url}`)
  }
  await assert.rejects(
    soniox.execute({
      settings: { apiKey: 'test-apiKey', pollIntervalMs: 0, pollTimeoutMs: 3 },
      wav: WAV,
      language: 'auto',
      signal: new AbortController().signal,
      fetchImpl,
    }),
    (error) => {
      assert.equal(error.code, 'timeout')
      assert.match(error.message, /did not finish/)
      return true
    },
  )
  const pollCalls = calls.filter((call) => call === 'GET /v1/transcriptions/tr-1')
  assert.equal(pollCalls.length, 3, 'poll count derives from the timeout budget, not wall-clock waiting')
  assert.ok(calls.includes('DELETE /v1/files/file-1'), 'resources are cleaned up on timeout too')
})

test('soniox: transport failures map to ProviderError while caller aborts pass through', async () => {
  const networkFailure = async () => {
    throw new TypeError('fetch failed')
  }
  await assert.rejects(
    soniox.execute({
      settings: { apiKey: 'test-apiKey' },
      wav: WAV,
      language: 'auto',
      signal: new AbortController().signal,
      fetchImpl: networkFailure,
    }),
    (error) => {
      assert.equal(error.code, 'network')
      return true
    },
  )

  const abortController = new AbortController()
  abortController.abort()
  const abortingFetch = async () => {
    const error = new Error('This operation was aborted')
    error.name = 'AbortError'
    throw error
  }
  await assert.rejects(
    soniox.execute({
      settings: { apiKey: 'test-apiKey' },
      wav: WAV,
      language: 'auto',
      signal: abortController.signal,
      fetchImpl: abortingFetch,
    }),
    (error) => {
      assert.equal(error.name, 'AbortError', 'cancellation is not reclassified as a timeout')
      return true
    },
  )
})

test('descriptors expose only documented adapter entry points', () => {
  for (const vendor of Object.keys(ADAPTERS)) {
    const adapter = ADAPTERS[vendor]
    assert.equal(typeof adapter.buildRequest === 'function' || typeof adapter.execute === 'function', true, vendor)
    assert.equal(typeof adapter.mapLanguage, 'function', vendor)
    assert.equal(DESCRIPTOR_BY_VENDOR.get(vendor).vendor, vendor)
  }
})
