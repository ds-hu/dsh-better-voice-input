/**
 * Service API contract: the JSON documents the browser sees, the validation of provider settings,
 * the relay to the official `ctx.speechToText` registry and the stable error envelope. Everything
 * here runs with plain objects and a temporary (or in-memory) config store: no host, no HTTP.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  API_BASE,
  ApiError,
  DEFAULT_LIMITS,
  MAX_JSON_BODY_BYTES,
  MAX_TRANSCRIBE_BODY_BYTES,
  ROUTES,
  createApi,
  normalizePreparation,
  toErrorPayload,
} from '../packages/service/lib/api.js'
import { ConfigError } from '../packages/core/lib/config-store.js'
import { ProviderError } from '../packages/core/lib/http.js'
import { WavError, encodeWav } from '../packages/core/lib/wav.js'

/** One second of canonical intake audio. */
const WAV = encodeWav(new Float32Array(16_000), 16_000)

/** The cloud metadata record shape produced by `core/lib/catalog/cloud.js`. */
const CLOUD_RECORD = {
  id: 'bvi-cloud-openai',
  vendor: 'openai',
  name: { zh: 'OpenAI 语音识别', en: 'OpenAI speech recognition' },
  location: 'cloud',
  languages: ['auto', 'zh', 'en'],
  docs: 'https://platform.openai.com/docs/guides/speech-to-text',
  env: ['OPENAI_API_KEY'],
  fields: [
    { key: 'apiKey', type: 'secret', required: true, env: 'OPENAI_API_KEY', label: { zh: 'API Key', en: 'API key' } },
    { key: 'baseURL', type: 'url', default: 'https://api.openai.com/v1', label: { zh: '服务地址', en: 'Base URL' } },
    { key: 'model', type: 'text', label: { zh: '模型', en: 'Model' } },
    {
      key: 'mode',
      type: 'select',
      default: 'fast',
      label: { zh: '模式', en: 'Mode' },
      options: [
        { value: 'fast', label: { zh: '快速', en: 'Fast' } },
        { value: 'accurate', label: { zh: '准确', en: 'Accurate' } },
      ],
    },
  ],
  info: { id: 'bvi-cloud-openai', name: 'OpenAI 语音识别', location: 'cloud', languages: ['auto', 'zh', 'en'] },
}

/** One local metadata record in the shape of `core/lib/catalog/local.js`. */
const LOCAL_RECORD = {
  id: 'bvi-local-sensevoice',
  family: 'sensevoice',
  name: { zh: 'SenseVoice 本地识别', en: 'SenseVoice (local)' },
  location: 'host-local',
  languages: ['auto', 'zh', 'en', 'ja', 'ko', 'yue'],
  docs: 'https://example.test/sensevoice',
  downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
  defaultVariant: 'small-int8',
  runtime: { kind: 'offline' },
  setupEstimate: { recommendedDiskBytes: 1_700_000_000, expectedMemoryBytes: 1_200_000_000, minimumMinutes: 0.3, maximumMinutes: 1.8 },
  variants: [
    { id: 'small-int8', label: { zh: 'Small int8', en: 'Small int8' }, bytes: 239_549_735, files: [] },
    { id: 'large-fp32', label: { zh: 'Large fp32', en: 'Large fp32' }, bytes: 900_000_000, files: [] },
  ],
}

/**
 * @param {Record<string, any>} [initial] - initial configuration document.
 * @returns {{ read: () => Promise<Record<string, any>>, update: (mutate: Function) => Promise<Record<string, any>>, value: () => Record<string, any> }} in-memory store.
 */
function createStore(initial) {
  let config = initial ?? {
    version: 1,
    providers: {},
    local: {},
    preferences: { releaseAction: 'insert', holdDelayMs: 280, cancelDistancePx: 72, hintDismissed: false, composerHint: true },
  }
  return {
    read: async () => structuredClone(config),
    update: async (mutate) => {
      const draft = structuredClone(config)
      const returned = await mutate(draft)
      config = returned === undefined ? draft : returned
      return structuredClone(config)
    },
    value: () => config,
  }
}

/**
 * @param {{ providers?: any[], selection?: Record<string, string>, failure?: Error, transcribe?: Function }} [options] - registry fixture.
 * @returns {any} fake official `ctx.speechToText` registry that records every call.
 */
function createSpeech(options = {}) {
  const providers = options.providers ?? [
    {
      id: 'bvi-cloud-openai',
      name: 'OpenAI 语音识别',
      location: 'cloud',
      languages: ['auto', 'zh', 'en'],
      preparation: { phase: 'ready' },
    },
    {
      id: 'bvi-local-sensevoice',
      name: 'SenseVoice 本地识别',
      location: 'host-local',
      languages: ['auto', 'zh', 'en'],
      preparation: { phase: 'downloading', completedBytes: 50, totalBytes: 100 },
      downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
    },
  ]
  const calls = { configure: [], prepare: [], cancel: [], resolve: [], transcribe: [] }
  const speech = {
    calls,
    selection: { providerId: options.selection?.providerId ?? 'bvi-cloud-openai', language: options.selection?.language ?? 'auto' },
    snapshot() {
      if (options.failure !== undefined) throw options.failure
      return { providers, selection: this.selection }
    },
    async configure(patch) {
      calls.configure.push(patch)
      speech.selection = { ...speech.selection, ...patch }
    },
    prepare(id, prepareOptions) {
      calls.prepare.push({ id, options: prepareOptions })
    },
    async cancelPreparation(id) {
      calls.cancel.push(id)
    },
    resolve(request) {
      calls.resolve.push(request)
      const provider = providers.find((candidate) => candidate.id === (request.providerId ?? speech.selection.providerId))
      return {
        provider,
        audio: request.audio,
        language: request.language ?? speech.selection.language,
        providerId: provider?.id ?? speech.selection.providerId,
      }
    },
    async transcribe(spec, signal) {
      calls.transcribe.push({ spec, signal })
      if (typeof options.transcribe === 'function') return options.transcribe(spec, signal)
      return { text: '你好世界', audioSeconds: 1, inferenceSeconds: 0.5 }
    },
  }
  return speech
}

/**
 * @param {{ store?: any, speech?: any, catalogs?: Record<string, any[]>, env?: Record<string, string> }} [options] - API dependencies.
 * @returns {ReturnType<typeof createApi>} the API.
 */
function createTestApi(options = {}) {
  return createApi({
    store: options.store ?? createStore(),
    catalogs: options.catalogs ?? { cloud: [CLOUD_RECORD], local: [LOCAL_RECORD] },
    getSpeech: () => options.speech ?? createSpeech(),
    env: options.env ?? {},
    logger: { warn() {}, error() {} },
  })
}

/**
 * @param {Promise<unknown>} promise - call under test.
 * @param {number} status - expected HTTP status.
 * @param {string} code - expected machine code.
 */
async function assertApiError(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApiError, `expected ApiError, got ${error}`)
    assert.equal(error.status, status)
    assert.equal(error.code, code)
    return true
  })
}

test('route table and limits are frozen contract values', () => {
  assert.equal(API_BASE, '/api/better-voice-input')
  assert.deepEqual(ROUTES, {
    state: '/api/better-voice-input/state',
    config: '/api/better-voice-input/config',
    select: '/api/better-voice-input/select',
    prepare: '/api/better-voice-input/prepare',
    cancelPreparation: '/api/better-voice-input/cancel-preparation',
    transcribe: '/api/better-voice-input/transcribe',
    preferences: '/api/better-voice-input/preferences',
  })
  assert.equal(MAX_JSON_BODY_BYTES, 64 * 1024)
  assert.equal(MAX_TRANSCRIBE_BODY_BYTES, 8 * 1024 * 1024)
  assert.deepEqual(DEFAULT_LIMITS, { maxAudioBytes: 4 * 1024 * 1024, maxDurationSeconds: 120 })
})

test('state reports the missing official dependency without failing', async () => {
  const api = createApi({ store: createStore(), catalogs: { cloud: [CLOUD_RECORD], local: [] }, getSpeech: () => undefined })
  const state = await api.state()
  assert.equal(state.ok, true)
  assert.deepEqual(state.dependency, { speechToText: false })
  assert.deepEqual(state.providers, [])
  assert.deepEqual(state.selection, { providerId: '', language: 'auto' })
  assert.equal(state.cloud.length, 1)
  assert.equal(state.cloud[0].configured, false)
  assert.equal(state.preferences.composerHint, true)
  assert.deepEqual(state.limits, DEFAULT_LIMITS)
})

test('state exposes provider facts, normalized preparation phases and the selection', async () => {
  const speech = createSpeech()
  const api = createTestApi({ speech })
  const state = await api.state()
  assert.equal(state.dependency.speechToText, true)
  assert.deepEqual(state.selection, { providerId: 'bvi-cloud-openai', language: 'auto' })
  assert.deepEqual(state.providers[0], {
    id: 'bvi-cloud-openai',
    name: 'OpenAI 语音识别',
    location: 'cloud',
    languages: ['auto', 'zh', 'en'],
    preparation: { phase: 'ready' },
  })
  assert.deepEqual(state.providers[1].preparation, { phase: 'preparing', progress: 50 })
  assert.equal(state.providers[1].location, 'host-local')
})

test('normalizePreparation collapses the official phases for the browser', () => {
  assert.deepEqual(normalizePreparation(undefined), { phase: 'ready' })
  assert.deepEqual(normalizePreparation({ phase: 'unprepared' }), { phase: 'unprepared' })
  assert.deepEqual(normalizePreparation({ phase: 'standby' }), { phase: 'standby' })
  assert.deepEqual(normalizePreparation({ phase: 'waking' }), { phase: 'waking' })
  assert.deepEqual(normalizePreparation({ phase: 'downloading', completedBytes: 25, totalBytes: 100 }), {
    phase: 'preparing',
    progress: 25,
  })
  // A download with unknown totals still counts as preparing, just without a percent.
  assert.deepEqual(normalizePreparation({ phase: 'downloading', completedBytes: 25 }), { phase: 'preparing' })
  assert.deepEqual(normalizePreparation({ phase: 'downloading', completedBytes: 3, totalBytes: 0 }), {
    phase: 'preparing',
  })
  for (const phase of ['checking', 'loading', 'cancelling']) {
    assert.equal(normalizePreparation({ phase }).phase, 'preparing')
  }
  const failed = normalizePreparation({ phase: 'failed', message: 'download failed: integrity' })
  assert.equal(failed.phase, 'failed')
  assert.match(failed.error, /integrity/)
  // Unknown future phases are passed through so a stale service does not loop on preparation.
  assert.deepEqual(normalizePreparation({ phase: 'warming' }), { phase: 'warming' })
  // Percent values are clamped to whole numbers in 0..100.
  assert.equal(normalizePreparation({ phase: 'downloading', completedBytes: 0, totalBytes: 0 }).progress, undefined)
  assert.equal(normalizePreparation({ phase: 'downloading', completedBytes: 200, totalBytes: 100 }).progress, 100)
})

test('state masks saved secrets and reports each cloud provider as configured or not', async () => {
  const store = createStore({
    version: 1,
    providers: { 'bvi-cloud-openai': { apiKey: 'sk-abcdefghijklmnop', model: 'gpt-transcribe' } },
    local: { 'bvi-local-sensevoice': { variant: 'large-fp32' } },
    preferences: { releaseAction: 'send', holdDelayMs: 300, cancelDistancePx: 80, hintDismissed: true, composerHint: false },
  })
  const api = createTestApi({ store })
  const state = await api.state()
  const cloud = state.cloud[0]
  assert.equal(cloud.configured, true)
  assert.deepEqual(cloud.fields.map((field) => field.key), ['apiKey', 'baseURL', 'model', 'mode'])
  assert.equal(cloud.fields[3].options.length, 2, 'select options are passed to the settings page')
  assert.deepEqual(state.config['bvi-cloud-openai'], {
    configured: true,
    fields: {
      apiKey: 'sk-…mnop',
      baseURL: 'https://api.openai.com/v1',
      model: 'gpt-transcribe',
      mode: 'fast',
    },
  })
  assert.equal(JSON.stringify(state).includes('sk-abcdefghijklmnop'), false, 'the full secret never leaves the host')

  const local = state.local[0]
  assert.equal(local.variant, 'large-fp32')
  assert.equal(local.defaultVariant, 'small-int8')
  assert.deepEqual(local.install, { phase: 'preparing', progress: 50 })
  assert.deepEqual(local.downloadSources, ['https://huggingface.co', 'https://hf-mirror.com'])
  assert.equal(local.variants.length, 2)
  assert.equal(local.setupEstimate.recommendedDiskBytes, 1_700_000_000)
  assert.equal(state.preferences.composerHint, false)
})

test('state falls back to catalog defaults for a local variant and shows unprepared installs', async () => {
  const api = createTestApi({
    catalogs: { cloud: [], local: [LOCAL_RECORD] },
    speech: createSpeech({ providers: [] }),
  })
  const state = await api.state()
  assert.equal(state.local[0].variant, 'small-int8')
  assert.deepEqual(state.local[0].install, { phase: 'unprepared' })
})

test('saveConfig validates and persists cloud settings, then returns the refreshed state', async () => {
  const store = createStore()
  const api = createTestApi({ store })
  const state = await api.saveConfig({
    providerId: 'bvi-cloud-openai',
    values: { apiKey: 'sk-test-1234567890', model: 'gpt-transcribe' },
  })
  assert.deepEqual(store.value().providers['bvi-cloud-openai'], { apiKey: 'sk-test-1234567890', model: 'gpt-transcribe' })
  assert.equal(state.config['bvi-cloud-openai'].configured, true)
  assert.equal(state.config['bvi-cloud-openai'].fields.apiKey, 'sk-…7890')

  // An empty string (or { clear: true }) removes the saved value again.
  await api.saveConfig({ providerId: 'bvi-cloud-openai', values: { model: '' } })
  assert.equal(store.value().providers['bvi-cloud-openai'].model, undefined)
  await api.saveConfig({ providerId: 'bvi-cloud-openai', values: { apiKey: { clear: true } } })
  assert.equal(store.value().providers['bvi-cloud-openai']?.apiKey, undefined)
})

test('saveConfig rejects malformed settings with precise 400 codes', async () => {
  const store = createStore()
  const api = createTestApi({ store })

  // An empty patch is a no-op, not an error; a non-object patch is a malformed request.
  await assert.doesNotReject(api.saveConfig({ providerId: 'bvi-cloud-openai', values: {} }))
  await assertApiError(api.saveConfig({ providerId: 'bvi-cloud-openai', values: [] }), 400, 'invalid-body')
  await assertApiError(api.saveConfig({}), 400, 'invalid-body')
  await assertApiError(api.saveConfig({ providerId: 'unknown', values: {} }), 404, 'unknown-provider')
  await assertApiError(api.saveConfig({ providerId: 'bvi-cloud-openai', values: { nope: 'x' } }), 400, 'unknown-field')
  await assertApiError(api.saveConfig({ providerId: 'bvi-cloud-openai', values: { apiKey: 42 } }), 400, 'invalid-field')
  await assertApiError(
    api.saveConfig({ providerId: 'bvi-cloud-openai', values: { apiKey: 'line\nbreak' } }),
    400,
    'invalid-field',
  )
  await assertApiError(
    api.saveConfig({ providerId: 'bvi-cloud-openai', values: { baseURL: 'ftp://example.test' } }),
    400,
    'invalid-field',
  )
  await assertApiError(
    api.saveConfig({ providerId: 'bvi-cloud-openai', values: { baseURL: 'not a url' } }),
    400,
    'invalid-field',
  )
  await assertApiError(
    api.saveConfig({ providerId: 'bvi-cloud-openai', values: { mode: 'turbo' } }),
    400,
    'invalid-field',
  )
  assert.deepEqual(store.value().providers, {}, 'nothing is persisted after a rejected patch')
})

test('saveConfig stores the local variant and validates it against the catalog', async () => {
  const store = createStore()
  const api = createTestApi({ store })
  await api.saveConfig({ providerId: 'bvi-local-sensevoice', values: { variant: 'large-fp32' } })
  assert.deepEqual(store.value().local['bvi-local-sensevoice'], { variant: 'large-fp32' })
  await assertApiError(api.saveConfig({ providerId: 'bvi-local-sensevoice', values: { variant: 'nope' } }), 400, 'unknown-variant')
  await assertApiError(api.saveConfig({ providerId: 'bvi-local-sensevoice', values: { apiKey: 'x' } }), 400, 'unknown-field')
})

test('select validates against the registry and relays the choice', async () => {
  const speech = createSpeech()
  const api = createTestApi({ speech })
  const state = await api.select({ providerId: 'bvi-local-sensevoice', language: 'zh' })
  assert.deepEqual(speech.calls.configure, [{ providerId: 'bvi-local-sensevoice', language: 'zh' }])
  assert.deepEqual(state.selection, { providerId: 'bvi-local-sensevoice', language: 'zh' })

  await assertApiError(api.select({ providerId: 'missing', language: 'zh' }), 400, 'provider-unavailable')
  await assertApiError(api.select({ providerId: 'bvi-cloud-openai', language: 'ko' }), 400, 'language-unsupported')
  await assertApiError(api.select({ providerId: 'bvi-cloud-openai' }), 400, 'invalid-body')
})

test('prepare and cancelPreparation relay to the registry', async () => {
  const speech = createSpeech()
  const store = createStore({
    version: 1,
    providers: {},
    local: { 'bvi-local-sensevoice': { variant: 'large-fp32' } },
    preferences: { releaseAction: 'insert', holdDelayMs: 280, cancelDistancePx: 72, hintDismissed: false, composerHint: true },
  })
  const api = createTestApi({ store, speech })

  await api.prepare({ providerId: 'bvi-local-sensevoice' })
  assert.deepEqual(speech.calls.prepare[0], { id: 'bvi-local-sensevoice', options: { variant: 'large-fp32' } })

  await api.prepare({ providerId: 'bvi-local-sensevoice', downloadSource: 'https://hf-mirror.com' })
  assert.deepEqual(speech.calls.prepare[1], {
    id: 'bvi-local-sensevoice',
    options: { variant: 'large-fp32', downloadSource: 'https://hf-mirror.com' },
  })

  await api.cancelPreparation({ providerId: 'bvi-local-sensevoice' })
  assert.deepEqual(speech.calls.cancel, ['bvi-local-sensevoice'])

  await assertApiError(api.prepare({ providerId: 'missing' }), 400, 'provider-unavailable')
  await assertApiError(api.prepare({ providerId: 'bvi-local-sensevoice', downloadSource: 42 }), 400, 'invalid-body')
  await assertApiError(api.cancelPreparation({}), 400, 'invalid-body')
})

test('prepare maps registry failures to the error envelope', async () => {
  const speech = createSpeech()
  speech.prepare = () => {
    throw new Error('Speech provider is unavailable: bvi-local-sensevoice')
  }
  const api = createTestApi({ speech })
  await assert.rejects(api.prepare({ providerId: 'bvi-local-sensevoice' }), (error) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 400)
    assert.equal(error.code, 'provider-unavailable')
    return true
  })
})

test('transcribe validates the WAV intake and relays the resolved spec', async () => {
  const speech = createSpeech()
  const api = createTestApi({ speech, env: { OPENAI_API_KEY: 'env-key' } })
  const result = await api.transcribe({ audio: WAV, language: 'zh' })
  assert.deepEqual(result, { ok: true, text: '你好世界', audioSeconds: 1, inferenceSeconds: 0.5 })
  assert.deepEqual(speech.calls.resolve, [{ language: 'zh' }])
  assert.equal(speech.calls.transcribe.length, 1)

  await assertApiError(api.transcribe({}), 400, 'audio-empty')
  await assertApiError(api.transcribe({ audio: new Uint8Array(0) }), 400, 'audio-empty')
  await assert.rejects(api.transcribe({ audio: new Uint8Array([1, 2, 3, 4]) }), (error) => {
    assert.ok(error instanceof WavError)
    assert.equal(error.code, 'not-wav')
    return true
  })
  await assert.rejects(api.transcribe({ audio: encodeWav(new Float32Array(16_000), 8_000) }), (error) => {
    assert.ok(error instanceof WavError)
    assert.equal(error.code, 'unsupported-format')
    return true
  })
})

test('transcribe maps registry failures and cancellation', async () => {
  const missingProvider = createSpeech()
  missingProvider.resolve = () => {
    throw new Error('Speech provider is unavailable: nope')
  }
  await assert.rejects(createTestApi({ speech: missingProvider }).transcribe({ audio: WAV }), (error) => {
    assert.equal(error.status, 400)
    assert.equal(error.code, 'provider-unavailable')
    return true
  })

  const aborted = createSpeech({
    transcribe: async () => {
      const error = new Error('client disconnected')
      error.name = 'AbortError'
      throw error
    },
  })
  await assert.rejects(createTestApi({ speech: aborted }).transcribe({ audio: WAV }), (error) => {
    assert.equal(error.status, 408)
    assert.equal(error.code, 'cancelled')
    return true
  })

  const remoteFailure = createSpeech({
    transcribe: async () => {
      throw new ProviderError('http', 'vendor rejected the key', { status: 401 })
    },
  })
  await assert.rejects(createTestApi({ speech: remoteFailure }).transcribe({ audio: WAV }), (error) => {
    assert.equal(error.status, 502)
    assert.equal(error.code, 'provider-http')
    return true
  })

  const noDependency = createApi({ store: createStore(), catalogs: { cloud: [CLOUD_RECORD], local: [] }, getSpeech: () => undefined })
  await assert.rejects(noDependency.transcribe({ audio: WAV }), (error) => {
    assert.equal(error.status, 503)
    assert.equal(error.code, 'dependency-missing')
    return true
  })
})

test('savePreferences merges and validates the composer preferences', async () => {
  const store = createStore()
  const api = createTestApi({ store })
  const state = await api.savePreferences({ releaseAction: 'send', composerHint: false })
  assert.deepEqual(store.value().preferences, {
    releaseAction: 'send',
    holdDelayMs: 280,
    cancelDistancePx: 72,
    hintDismissed: false,
    composerHint: false,
  })
  assert.equal(state.preferences.releaseAction, 'send')
  await api.savePreferences({ holdDelayMs: 400 })
  assert.equal(store.value().preferences.holdDelayMs, 400)
  await assertApiError(api.savePreferences({ holdDelayMs: 5000 }), 400, 'invalid-preferences')
  await assertApiError(api.savePreferences([]), 400, 'invalid-body')
})

test('toErrorPayload maps every failure class to one JSON envelope', () => {
  assert.deepEqual(toErrorPayload(new ApiError(404, 'unknown-provider', 'nope')), {
    status: 404,
    body: { ok: false, code: 'unknown-provider', message: 'nope' },
  })
  assert.deepEqual(toErrorPayload(new WavError('too-large', 'audio exceeds 4 MiB')), {
    status: 413,
    body: { ok: false, code: 'audio-too-large', message: 'audio exceeds 4 MiB' },
  })
  assert.deepEqual(toErrorPayload(new WavError('not-wav', 'bad container')), {
    status: 400,
    body: { ok: false, code: 'audio-not-wav', message: 'bad container' },
  })
  assert.deepEqual(toErrorPayload(new ProviderError('timeout', 'slow')), {
    status: 504,
    body: { ok: false, code: 'provider-timeout', message: 'slow' },
  })
  assert.deepEqual(toErrorPayload(new ProviderError('missing-credential', 'no key')), {
    status: 400,
    body: { ok: false, code: 'provider-missing-credential', message: 'no key' },
  })
  assert.deepEqual(toErrorPayload(new ConfigError('invalid-config', 'broken config')), {
    status: 500,
    body: { ok: false, code: 'config-error', message: 'broken config' },
  })
  const abort = new Error('cancelled')
  abort.name = 'AbortError'
  assert.deepEqual(toErrorPayload(abort), {
    status: 408,
    body: { ok: false, code: 'cancelled', message: 'transcription cancelled' },
  })
  const plain = toErrorPayload(new Error('boom'))
  assert.equal(plain.status, 500)
  assert.equal(plain.body.code, 'internal')
  assert.equal(plain.body.message, 'boom')
})

test('state tolerates a registry whose snapshot throws', async () => {
  const speech = createSpeech({ failure: new Error('registry disposed') })
  const warnings = []
  const api = createApi({
    store: createStore(),
    catalogs: { cloud: [CLOUD_RECORD], local: [LOCAL_RECORD] },
    getSpeech: () => speech,
    logger: { warn: (...args) => warnings.push(args), error() {} },
  })
  const state = await api.state()
  assert.deepEqual(state.dependency, { speechToText: false })
  assert.equal(state.providers.length, 0)
  assert.equal(state.local[0].install.phase, 'unprepared')
  assert.equal(warnings.length, 1)
})
