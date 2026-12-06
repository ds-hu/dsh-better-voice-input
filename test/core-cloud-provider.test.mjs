/**
 * Cloud provider factory contract: one runtime descriptor becomes one official
 * `ctx.speechToText` provider. The factory owns the settings merge, the credential guard, the
 * transcript normalization and the error taxonomy; the adapter owns the wire format.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createCloudProvider, readProviderSettings } from '../packages/core/lib/cloud-provider.js'
import { ProviderError } from '../packages/core/lib/http.js'
import { encodeWav } from '../packages/core/lib/wav.js'

/** One second of silence in the canonical intake format. */
const WAV = encodeWav(new Float32Array(16_000), 16_000)

/**
 * @param {Record<string, any>} [overrides] - descriptor overrides.
 * @returns {Record<string, any>} a well-formed single-request runtime descriptor.
 */
function descriptor(overrides = {}) {
  return {
    id: 'bvi-cloud-demo',
    vendor: 'demo',
    name: { zh: '演示识别', en: 'Demo speech' },
    location: 'cloud',
    languages: ['auto', 'zh', 'en'],
    docs: 'https://example.test/docs',
    env: ['DEMO_API_KEY'],
    info: { id: 'bvi-cloud-demo', name: '演示识别', location: 'cloud', languages: ['auto', 'zh', 'en'] },
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'DEMO_API_KEY', label: { zh: 'API Key', en: 'API key' } },
      { key: 'baseURL', type: 'url', default: 'https://api.test/v1', label: { zh: '服务地址', en: 'Base URL' } },
    ],
    buildRequest({ settings, wav }) {
      return {
        url: `${settings.baseURL}/audio/transcriptions`,
        init: { method: 'POST', headers: { authorization: `Bearer ${settings.apiKey}` }, body: wav },
      }
    },
    parseResponse({ status, body }) {
      if (status !== 200) throw new ProviderError('http', `remote ${status}`, { status })
      return { text: body.text }
    },
    ...overrides,
  }
}

/**
 * @param {{ status?: number, body?: unknown, text?: string }} [response] - response fixture.
 * @returns {any} fake fetch with a `calls` array.
 */
function mockFetch(response = { status: 200, body: { text: '你好' } }) {
  const calls = []
  /** @type {any} */
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    return {
      status: response.status ?? 200,
      headers: {},
      async text() {
        if (typeof response.text === 'string') return response.text
        return response.body === undefined ? '' : JSON.stringify(response.body)
      },
    }
  }
  impl.calls = calls
  return impl
}

/**
 * @param {unknown} error - thrown value.
 * @param {string} code - expected `ProviderError` code.
 * @param {number} [status] - expected HTTP status metadata.
 */
function assertProviderError(error, code, status) {
  assert.ok(error instanceof ProviderError, `expected ProviderError, got ${error}`)
  assert.equal(error.code, code)
  if (status !== undefined) assert.equal(error.status, status)
}

test('readProviderSettings merges default < env < saved settings', () => {
  const fromDefaults = readProviderSettings({ providers: {} }, descriptor(), {})
  assert.deepEqual(fromDefaults.settings, { baseURL: 'https://api.test/v1' })
  assert.deepEqual(fromDefaults.missing, [{ key: 'apiKey', env: 'DEMO_API_KEY' }])

  const fromEnv = readProviderSettings({ providers: {} }, descriptor(), { DEMO_API_KEY: 'env-key' })
  assert.equal(fromEnv.settings.apiKey, 'env-key')
  assert.deepEqual(fromEnv.missing, [])

  const fromConfig = readProviderSettings(
    { providers: { 'bvi-cloud-demo': { apiKey: 'saved-key', model: 'custom' } } },
    descriptor(),
    { DEMO_API_KEY: 'env-key' },
  )
  assert.equal(fromConfig.settings.apiKey, 'saved-key', 'a saved value wins over the environment')
  assert.equal(fromConfig.settings.model, 'custom', 'unknown saved keys are kept for the adapter')
  assert.deepEqual(fromConfig.missing, [])

  // Clearing a field in the settings page falls back to the environment again.
  const cleared = readProviderSettings({ providers: { 'bvi-cloud-demo': { apiKey: '' } } }, descriptor(), {
    DEMO_API_KEY: 'env-key',
  })
  assert.equal(cleared.settings.apiKey, 'env-key')

  // A required field without an env fallback is reported without an env name.
  const noEnv = descriptor({
    fields: [{ key: 'token', type: 'secret', required: true, label: { zh: 'Token', en: 'Token' } }],
  })
  assert.deepEqual(readProviderSettings({ providers: {} }, noEnv, {}), {
    settings: {},
    missing: [{ key: 'token' }],
  })
})

test('createCloudProvider normalizes the official provider info', () => {
  const provider = createCloudProvider(descriptor(), { readConfig: async () => ({ providers: {} }), env: {} })
  assert.equal(provider.info.id, 'bvi-cloud-demo')
  assert.equal(provider.info.name, '演示识别', 'the seam takes the zh display name')
  assert.equal(provider.info.location, 'cloud')
  assert.deepEqual(provider.info.languages, ['auto', 'zh', 'en'])
  assert.equal(typeof provider.transcribe, 'function')
})

test('createCloudProvider rejects malformed descriptors', () => {
  assert.throws(() => createCloudProvider(undefined), TypeError)
  assert.throws(() => createCloudProvider({ info: {} }), TypeError)
  assert.throws(() => createCloudProvider({ id: 'x' }), TypeError)
  assert.throws(() => createCloudProvider({ id: 'x', buildRequest: () => {} }), TypeError)
})

test('transcribe reads the saved config at request time and posts the adapter request', async () => {
  const fetchImpl = mockFetch()
  let reads = 0
  const provider = createCloudProvider(descriptor(), {
    readConfig: async () => {
      reads += 1
      return { providers: { 'bvi-cloud-demo': { apiKey: 'saved-key' } } }
    },
    env: {},
    fetchImpl,
  })
  const transcript = await provider.transcribe({ audio: WAV, language: 'zh' }, new AbortController().signal)
  assert.equal(reads, 1, 'the config is re-read for every recording')
  assert.equal(transcript.text, '你好')
  assert.equal(fetchImpl.calls[0].url, 'https://api.test/v1/audio/transcriptions')
  assert.equal(fetchImpl.calls[0].init.headers.authorization, 'Bearer saved-key')
  assert.equal(fetchImpl.calls[0].init.signal instanceof AbortSignal, true)
})

test('transcribe rejects a missing required setting before touching the network', async () => {
  const fetchImpl = mockFetch()
  const provider = createCloudProvider(descriptor(), {
    readConfig: async () => ({ providers: {} }),
    env: {},
    fetchImpl,
  })
  await assert.rejects(provider.transcribe({ audio: WAV, language: 'auto' }, new AbortController().signal), (error) => {
    assertProviderError(error, 'missing-credential')
    assert.match(error.message, /apiKey/)
    assert.match(error.message, /DEMO_API_KEY/)
    return true
  })
  assert.equal(fetchImpl.calls.length, 0)
})

test('transcribe falls back to the environment and fills the duration fields', async () => {
  const fetchImpl = mockFetch({ status: 200, text: '{"text":" hello "}' })
  const provider = createCloudProvider(descriptor(), {
    readConfig: async () => ({ providers: {} }),
    env: { DEMO_API_KEY: 'env-key' },
    fetchImpl,
  })
  const transcript = await provider.transcribe({ audio: WAV, language: 'auto' }, new AbortController().signal)
  assert.equal(transcript.text, 'hello', 'the hosted transcript is trimmed by the factory')
  assert.equal(transcript.audioSeconds, 1, 'audioSeconds falls back to the WAV header')
  assert.ok(transcript.inferenceSeconds >= 0)
  assert.equal(fetchImpl.calls[0].init.headers.authorization, 'Bearer env-key')
})

test('an execute descriptor owns the whole flow and its result is normalized', async () => {
  const fetchImpl = mockFetch()
  const calls = []
  const provider = createCloudProvider(
    descriptor({
      buildRequest: undefined,
      parseResponse: undefined,
      async execute({ settings, wav, language, signal, fetchImpl: transport }) {
        calls.push({ settings, language, hasSignal: signal instanceof AbortSignal, transportIsFetch: transport === fetchImpl })
        return { text: 'multi-step', audioSeconds: 2.5, inferenceSeconds: 1.5 }
      },
    }),
    { readConfig: async () => ({ providers: { 'bvi-cloud-demo': { apiKey: 'saved-key' } } }), env: {}, fetchImpl },
  )
  const transcript = await provider.transcribe({ audio: WAV, language: 'zh' }, new AbortController().signal)
  assert.deepEqual(transcript, { text: 'multi-step', audioSeconds: 2.5, inferenceSeconds: 1.5 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].settings.apiKey, 'saved-key')
  assert.equal(calls[0].language, 'zh')
  assert.equal(calls[0].hasSignal, true)
  assert.equal(calls[0].transportIsFetch, true)
  assert.equal(fetchImpl.calls.length, 0, 'execute() owns its own requests')
})

test('descriptor failures keep their ProviderError and unexpected ones are mapped', async () => {
  const savedConfig = { readConfig: async () => ({ providers: { 'bvi-cloud-demo': { apiKey: 'saved-key' } } }), env: {} }

  // The adapter classified the failure already: it is passed through untouched.
  const httpProvider = createCloudProvider(descriptor(), { ...savedConfig, fetchImpl: mockFetch({ status: 401, body: {} }) })
  await assert.rejects(httpProvider.transcribe({ audio: WAV, language: 'auto' }, new AbortController().signal), (error) => {
    assertProviderError(error, 'http', 401)
    return true
  })

  const throwingRequest = createCloudProvider(
    descriptor({
      buildRequest() {
        throw new ProviderError('missing-credential', 'volc needs one credential scheme')
      },
    }),
    savedConfig,
  )
  await assert.rejects(throwingRequest.transcribe({ audio: WAV, language: 'auto' }, new AbortController().signal), (error) => {
    assertProviderError(error, 'missing-credential')
    return true
  })

  // An adapter that throws a plain Error while parsing becomes a parse failure.
  const failingParse = createCloudProvider(
    descriptor({
      parseResponse() {
        throw new Error('weird body')
      },
    }),
    { ...savedConfig, fetchImpl: mockFetch() },
  )
  await assert.rejects(failingParse.transcribe({ audio: WAV, language: 'auto' }, new AbortController().signal), (error) => {
    assertProviderError(error, 'parse')
    assert.match(error.message, /weird body/)
    return true
  })

  const networkFetch = async () => {
    throw new Error('socket closed')
  }
  const networkProvider = createCloudProvider(descriptor(), { ...savedConfig, fetchImpl: networkFetch })
  await assert.rejects(networkProvider.transcribe({ audio: WAV, language: 'auto' }, new AbortController().signal), (error) => {
    assertProviderError(error, 'network')
    return true
  })
})

test('caller cancellation passes through the factory unchanged', async () => {
  const abortError = new Error('cancelled by the caller')
  abortError.name = 'AbortError'
  const provider = createCloudProvider(descriptor(), {
    readConfig: async () => ({ providers: { 'bvi-cloud-demo': { apiKey: 'saved-key' } } }),
    env: {},
    fetchImpl: async () => {
      throw abortError
    },
  })
  await assert.rejects(provider.transcribe({ audio: WAV, language: 'auto' }, new AbortController().signal), (error) => {
    assert.equal(error, abortError)
    return true
  })
})

test('transcribe validates its input and tolerates a header it cannot measure', async () => {
  const fetchImpl = mockFetch({ status: 200, body: { text: 'ok' } })
  const provider = createCloudProvider(descriptor(), {
    readConfig: async () => ({ providers: { 'bvi-cloud-demo': { apiKey: 'saved-key' } } }),
    env: {},
    fetchImpl,
  })
  await assert.rejects(provider.transcribe({ audio: 'not bytes', language: 'auto' }, new AbortController().signal), (error) => {
    assertProviderError(error, 'unsupported')
    return true
  })
  assert.equal(fetchImpl.calls.length, 0, 'no request is made for a non-binary payload')

  // A WAV-shaped buffer whose data chunk is not measurable: audioSeconds stays 0.
  const empty = descriptor({ parseResponse: () => ({ text: 'ok' }) })
  const emptyProvider = createCloudProvider(
    { ...empty, fields: [{ key: 'apiKey', type: 'secret', env: 'DEMO_API_KEY' }] },
    { readConfig: async () => ({ providers: {} }), env: { DEMO_API_KEY: 'k' }, fetchImpl },
  )
  const transcript = await emptyProvider.transcribe({ audio: encodeWav(new Float32Array(0), 16_000), language: 'auto' }, new AbortController().signal)
  assert.equal(transcript.text, 'ok')
  assert.equal(transcript.audioSeconds, 0)
})
