/**
 * Business logic of the bundle's browser API.
 *
 * The transport half (`./index.js`) owns the Connection Fetch routes and the request parsing; this
 * module owns everything that can be tested with plain objects: the `/state` document, provider
 * setting validation, the relay to the official `ctx.speechToText` service, transcription intake
 * and the stable error taxonomy the browser sees as `{ ok: false, code, message }`.
 *
 * @module @ds-hu/dsh-bvi-service/lib/api
 */
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  ConfigError,
  MAX_WAV_BYTES,
  ProviderError,
  WavError,
  maskSecret,
  readProviderSettings,
  sanitizePreferences,
  validateWav,
} from '@ds-hu/dsh-bvi-core'

/** Shared prefix of every route the browser calls (also in the input component). */
export const API_BASE = '/api/better-voice-input'

/** Exact Fetch routes registered with the host Connection service. */
export const ROUTES = Object.freeze({
  state: `${API_BASE}/state`,
  config: `${API_BASE}/config`,
  select: `${API_BASE}/select`,
  prepare: `${API_BASE}/prepare`,
  cancelPreparation: `${API_BASE}/cancel-preparation`,
  transcribe: `${API_BASE}/transcribe`,
  preferences: `${API_BASE}/preferences`,
  streamStart: `${API_BASE}/stream/start`,
  streamChunk: `${API_BASE}/stream/chunk`,
  streamFinish: `${API_BASE}/stream/finish`,
  streamCancel: `${API_BASE}/stream/cancel`,
})

/** Per-request intake limits; the service may tighten `MAX_WAV_BYTES` but not raise it. */
export const DEFAULT_LIMITS = Object.freeze({ maxAudioBytes: MAX_WAV_BYTES, maxDurationSeconds: 120 })
/** Largest JSON body a settings mutation accepts. */
export const MAX_JSON_BODY_BYTES = 64 * 1024
/** Largest raw body the transcribe route buffers (canonical WAV or its JSON/base64 form). */
export const MAX_TRANSCRIBE_BODY_BYTES = 8 * 1024 * 1024
/** Largest single raw PCM16LE chunk a live session accepts. */
export const MAX_STREAM_CHUNK_BYTES = 1024 * 1024
/** Concurrent live sessions one service instance allows. */
export const MAX_STREAM_SESSIONS = 4
/** How long a live session may stay idle before it is disposed. */
export const STREAM_IDLE_TIMEOUT_MS = 120_000
/** Sample rate of the live PCM16LE stream the browser sends. */
export const STREAM_SAMPLE_RATE = 16_000
/** Longest single provider setting value accepted from the browser. */
const MAX_SETTING_LENGTH = 4096
/** Longest provider error detail relayed to the browser. */
const MAX_MESSAGE_LENGTH = 400
/** Field types the settings page knows how to draw. */
const FIELD_TYPES = new Set(['secret', 'url', 'text', 'select'])
/** Official preparation phases that mean "work in progress" to the browser. */
const IN_FLIGHT_PHASES = new Set(['downloading', 'checking', 'loading', 'cancelling'])

/** One browser request that cannot be answered as asked, with its HTTP status. */
export class ApiError extends Error {
  /**
   * @param {number} status - HTTP status to answer with.
   * @param {string} code - stable machine code.
   * @param {string} message - human-readable explanation.
   * @param {ErrorOptions} [options] - native error options.
   */
  constructor(status, code, message, options) {
    super(message, options)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/**
 * @param {unknown} value - candidate.
 * @returns {value is Record<string, any>} whether the value is a plain JSON object.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {unknown} value - candidate.
 * @returns {value is string} whether the value is a non-empty string.
 */
function isFilled(value) {
  return typeof value === 'string' && value.length > 0
}

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {unknown} value - candidate.
 * @returns {string[]} the string members of an array.
 */
function stringArray(value) {
  if (!Array.isArray(value)) return []
  return value.filter((item) => typeof item === 'string' && item.length > 0)
}

/**
 * @param {unknown} value - candidate number.
 * @param {number} fallback - value to use when the candidate is not a finite non-negative number.
 * @returns {number} the candidate or fallback.
 */
function secondsOf(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * @param {unknown} value - candidate number.
 * @returns {number|undefined} a rounded non-negative byte count.
 */
function bytesOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined
}

/**
 * @param {string} message - error text.
 * @returns {string} one bounded copy safe to put in a JSON response.
 */
function bounded(message) {
  const flat = String(message ?? '').replace(/\s+/gu, ' ').trim()
  return flat.length > MAX_MESSAGE_LENGTH ? `${flat.slice(0, MAX_MESSAGE_LENGTH)}…` : flat
}

/**
 * Normalize a catalog label (`{ zh, en }` or a bare string) for the browser dictionary.
 * @param {unknown} label - candidate label.
 * @param {string} fallback - text used when the label is absent.
 * @returns {{ zh: string, en: string }} both display languages.
 */
function normalizeLabel(label, fallback) {
  if (isPlainObject(label)) {
    const zh = isFilled(label.zh) ? label.zh : isFilled(label.en) ? label.en : fallback
    const en = isFilled(label.en) ? label.en : zh
    return { zh, en }
  }
  if (typeof label === 'string' && label.length > 0) return { zh: label, en: label }
  return { zh: fallback, en: fallback }
}

/**
 * Normalize one settings field descriptor from the catalog metadata.
 * @param {unknown} entry - raw field descriptor.
 * @returns {Record<string, any>|null} browser-safe descriptor, or `null` when unusable.
 */
function normalizeField(entry) {
  if (!isPlainObject(entry) || !isFilled(entry.key)) return null
  /** @type {Record<string, any>} */
  const field = {
    key: entry.key,
    type: FIELD_TYPES.has(entry.type) ? entry.type : 'text',
    required: entry.required === true,
    label: normalizeLabel(entry.label, entry.key),
  }
  if (isFilled(entry.default)) field.default = entry.default
  if (isFilled(entry.env)) field.env = entry.env
  if (Array.isArray(entry.options)) {
    const options = []
    for (const option of entry.options) {
      if (isPlainObject(option) && isFilled(option.value)) {
        options.push({ value: option.value, label: normalizeLabel(option.label, option.value) })
      }
    }
    if (options.length > 0) field.options = options
  }
  return field
}

/**
 * @param {unknown} record - catalog metadata record.
 * @returns {Array<Record<string, any>>} unique normalized field descriptors.
 */
function normalizeFields(record) {
  const raw = isPlainObject(record) && Array.isArray(record.fields) ? record.fields : []
  /** @type {Array<Record<string, any>>} */
  const fields = []
  for (const entry of raw) {
    const field = normalizeField(entry)
    if (field === null || fields.some((known) => known.key === field.key)) continue
    fields.push(field)
  }
  return fields
}

/**
 * @param {unknown} record - catalog metadata record.
 * @returns {{ id: string, name: { zh: string, en: string }, fields: Array<Record<string, any>>, env: string[], languages: string[], docs: string }} normalized cloud metadata.
 */
function normalizeCloudRecord(record) {
  const id = isPlainObject(record) && isFilled(record.id) ? record.id : ''
  const fallbackId = id === '' ? 'cloud' : id
  const fields = normalizeFields(record)
  const info = isPlainObject(record) && isPlainObject(record.info) ? record.info : {}
  return {
    id,
    name: normalizeLabel(record?.name ?? info.name, fallbackId),
    fields,
    env: stringArray(record?.env),
    languages: stringArray(record?.languages ?? info.languages),
    docs: isFilled(record?.docs) ? record.docs : '',
    streaming: isPlainObject(record) && record.streaming === true,
  }
}

/**
 * @param {unknown} record - local catalog metadata record.
 * @returns {{ id: string, name: { zh: string, en: string }, languages: string[], docs: string,
 *   variants: Array<{ id: string, label: { zh: string, en: string }, bytes?: number }>,
 *   defaultVariant: string, setupEstimate?: Record<string, number>, downloadSources: string[] }} normalized local metadata.
 */
function normalizeLocalRecord(record) {
  const id = isPlainObject(record) && isFilled(record.id) ? record.id : ''
  const fallbackId = id === '' ? 'local' : id
  /** @type {Array<{ id: string, label: { zh: string, en: string }, bytes?: number }>} */
  const variants = []
  if (isPlainObject(record) && Array.isArray(record.variants)) {
    for (const variant of record.variants) {
      if (isPlainObject(variant) && isFilled(variant.id) && !variants.some((known) => known.id === variant.id)) {
        const entry = { id: variant.id, label: normalizeLabel(variant.label, variant.id) }
        const bytes = bytesOf(variant.bytes)
        if (bytes !== undefined) entry.bytes = bytes
        variants.push(entry)
      }
    }
  }
  const declaredDefault = isPlainObject(record) && isFilled(record.defaultVariant) ? record.defaultVariant : undefined
  const defaultVariant =
    declaredDefault !== undefined && variants.some((variant) => variant.id === declaredDefault)
      ? declaredDefault
      : variants[0]?.id ?? ''
  /** @type {Record<string, number>|undefined} */
  let setupEstimate
  if (isPlainObject(record?.setupEstimate)) {
    /** @type {Record<string, number>} */
    const estimate = {}
    for (const key of ['recommendedDiskBytes', 'expectedMemoryBytes', 'minimumMinutes', 'maximumMinutes']) {
      const value = record.setupEstimate[key]
      if (typeof value === 'number' && Number.isFinite(value)) estimate[key] = value
    }
    if (Object.keys(estimate).length > 0) setupEstimate = estimate
  }
  return {
    id,
    name: normalizeLabel(record?.name, fallbackId),
    languages: stringArray(record?.languages),
    docs: isFilled(record?.docs) ? record.docs : '',
    variants,
    defaultVariant,
    ...(setupEstimate === undefined ? {} : { setupEstimate }),
    downloadSources: stringArray(record?.downloadSources),
    streaming: isPlainObject(record) && record.streaming === true,
  }
}

/**
 * Normalize a catalog array, dropping records without a usable id.
 * @param {unknown} records - catalog array from a metadata module.
 * @param {(record: unknown) => Record<string, any>} normalize - per-record normalizer.
 * @returns {Array<Record<string, any>>} usable records.
 */
function normalizeCatalog(records, normalize) {
  if (!Array.isArray(records)) return []
  return records.map((record) => normalize(record)).filter((record) => record.id !== '')
}

/**
 * Map one official `SpeechPreparationState` to the small phase model the browser understands.
 *
 * In-flight downloads/checks collapse into `preparing` (the overlay shows a percent), and the
 * progress value is a whole percent because that is what the overlay renders.
 * @param {unknown} preparation - official preparation snapshot.
 * @returns {{ phase: string, progress?: number, error?: string }} normalized state.
 */
export function normalizePreparation(preparation) {
  if (!isPlainObject(preparation)) return { phase: 'ready' }
  const rawPhase = isFilled(preparation.phase) ? preparation.phase : 'ready'
  const phase = IN_FLIGHT_PHASES.has(rawPhase) ? 'preparing' : rawPhase
  /** @type {{ phase: string, progress?: number, error?: string }} */
  const normalized = { phase }
  const completed = bytesOf(preparation.completedBytes)
  const total = bytesOf(preparation.totalBytes)
  if (rawPhase === 'downloading' && completed !== undefined && total !== undefined && total > 0) {
    normalized.progress = Math.min(100, Math.max(0, Math.round((completed / total) * 100)))
  }
  if (phase === 'failed' && isFilled(preparation.message)) normalized.error = bounded(preparation.message)
  return normalized
}

/**
 * @param {unknown} value - official provider list.
 * @param {Set<string>} streamingIds - catalog ids that declared live streaming support.
 * @returns {Array<{ id: string, name: string, location: string, languages: string[], preparation: Record<string, any>, streaming: boolean }>} browser-safe provider views.
 */
function providerViews(providers, streamingIds) {
  if (!Array.isArray(providers)) return []
  /** @type {Array<{ id: string, name: string, location: string, languages: string[], preparation: Record<string, any>, streaming: boolean }>} */
  const views = []
  for (const provider of providers) {
    if (!isPlainObject(provider) || !isFilled(provider.id)) continue
    views.push({
      id: provider.id,
      name: isFilled(provider.name) ? provider.name : provider.id,
      location: provider.location === 'host-local' ? 'host-local' : 'cloud',
      languages: stringArray(provider.languages),
      preparation: normalizePreparation(provider.preparation),
      streaming: streamingIds.has(provider.id),
    })
  }
  return views
}

/**
 * Compose the cloud section: metadata plus the masked effective settings.
 * @param {Record<string, any>} record - normalized cloud metadata.
 * @param {Record<string, any>} config - configuration document.
 * @param {Record<string, string|undefined>} env - environment fallback source.
 * @returns {{ view: Record<string, any>, configured: boolean }} browser view and its configured flag.
 */
function cloudView(record, config, env) {
  const descriptor = { id: record.id, fields: record.fields }
  const { settings, missing } = readProviderSettings({ providers: config.providers }, descriptor, env)
  /** @type {Record<string, string>} */
  const configuredFields = {}
  for (const field of record.fields) {
    const value = settings[field.key]
    if (!isFilled(value)) continue
    configuredFields[field.key] = field.type === 'secret' ? maskSecret(value) : value
  }
  // Configured means "the provider can be selected": every required field is filled. Vendors whose
  // credentials are all optional (openai-compatible self-hosted endpoints) are configured once any
  // effective value exists, so a key-less self-hosted setup does not stay "not configured" forever.
  const requiredFields = record.fields.filter((field) => field.required === true)
  const anyValue = Object.keys(settings).length > 0
  const configured = missing.length === 0 && (requiredFields.length > 0 || anyValue || record.fields.length === 0)
  return {
    view: {
      id: record.id,
      name: record.name,
      languages: record.languages,
      env: record.env,
      fields: record.fields,
      docs: record.docs,
      configured,
      streaming: record.streaming === true,
    },
    configured,
    fields: configuredFields,
  }
}

/**
 * @param {unknown} entry - saved `config.local[providerId]` record.
 * @returns {string|undefined} the stored model directory, when the record carries one.
 */
function savedModelDir(entry) {
  return isPlainObject(entry) && isFilled(entry.modelDir) ? entry.modelDir : undefined
}

/**
 * @param {Record<string, any>} record - normalized local metadata.
 * @param {Record<string, any>} config - configuration document.
 * @param {Record<string, any>|undefined} registered - official provider view for the same id, if registered.
 * @returns {Record<string, any>} browser-safe local-model view.
 */
function localView(record, config, registered) {
  const savedEntry = isPlainObject(config.local?.[record.id]) ? config.local[record.id] : undefined
  const saved = savedEntry !== undefined && isFilled(savedEntry.variant) ? savedEntry.variant : undefined
  const variant = saved !== undefined && record.variants.some((entry) => entry.id === saved) ? saved : record.defaultVariant
  const modelDir = savedModelDir(savedEntry)
  const downloadSources = registered !== undefined && Array.isArray(registered.downloadSources)
    ? stringArray(registered.downloadSources)
    : record.downloadSources
  return {
    id: record.id,
    name: record.name,
    languages: record.languages,
    docs: record.docs,
    variants: record.variants,
    defaultVariant: record.defaultVariant,
    variant,
    ...(modelDir === undefined ? {} : { modelDir }),
    ...(record.setupEstimate === undefined ? {} : { setupEstimate: record.setupEstimate }),
    downloadSources,
    install: registered === undefined ? { phase: 'unprepared' } : normalizePreparation(registered.preparation),
    streaming: record.streaming === true,
  }
}

/**
 * @param {unknown} error - failure thrown by the official service.
 * @returns {ApiError} the mapped error.
 */
function mapSpeechFailure(error) {
  if (error instanceof Error && error.name === 'AbortError') {
    return new ApiError(408, 'cancelled', 'transcription cancelled', { cause: error })
  }
  if (error instanceof ProviderError) {
    // Cloud adapters throw ProviderError: surface its taxonomy instead of a generic selection error.
    const payload = toErrorPayload(error)
    return new ApiError(payload.status, payload.body.code, payload.body.message, { cause: error })
  }
  const message = messageOf(error)
  if (/is unavailable/iu.test(message)) return new ApiError(400, 'provider-unavailable', bounded(message), { cause: error })
  if (/does not support language/iu.test(message)) {
    return new ApiError(400, 'language-unsupported', bounded(message), { cause: error })
  }
  if (/settings service/iu.test(message)) return new ApiError(409, 'settings-unavailable', bounded(message), { cause: error })
  return new ApiError(502, 'selection-failed', bounded(message), { cause: error })
}

/**
 * Map a thrown value to the JSON error envelope the browser expects.
 * @param {unknown} error - thrown value.
 * @returns {{ status: number, body: { ok: false, code: string, message: string } }} status and body.
 */
export function toErrorPayload(error) {
  if (error instanceof ApiError) {
    return { status: error.status, body: { ok: false, code: error.code, message: bounded(error.message) } }
  }
  if (error instanceof WavError) {
    const status = error.code === 'too-large' || error.code === 'too-long' ? 413 : 400
    return { status, body: { ok: false, code: `audio-${error.code}`, message: bounded(error.message) } }
  }
  if (error instanceof ProviderError) {
    /** @type {Record<string, number>} */
    const statuses = { 'missing-credential': 400, http: 502, timeout: 504, network: 502, parse: 502, unsupported: 502 }
    const status = statuses[error.code] ?? 502
    return { status, body: { ok: false, code: `provider-${error.code}`, message: bounded(error.message) } }
  }
  if (error instanceof ConfigError) {
    const status = error.code === 'invalid-preferences' ? 400 : 500
    return { status, body: { ok: false, code: 'config-error', message: bounded(error.message) } }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return { status: 408, body: { ok: false, code: 'cancelled', message: 'transcription cancelled' } }
  }
  return { status: 500, body: { ok: false, code: 'internal', message: bounded(messageOf(error)) } }
}

/**
 * Read one optional string field from a request body.
 * @param {Record<string, any>} body - parsed JSON body.
 * @param {string} key - field name.
 * @returns {string|undefined} the field or undefined when absent.
 * @throws {ApiError} when the field is present but not a non-empty string.
 */
function optionalText(body, key) {
  const value = body[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new ApiError(400, 'invalid-body', `${key} must be a non-empty string`)
  }
  return value
}

/**
 * Read one required string field from a request body.
 * @param {Record<string, any>} body - parsed JSON body.
 * @param {string} key - field name.
 * @returns {string} the field.
 * @throws {ApiError} when the field is missing or not a non-empty string.
 */
function requiredText(body, key) {
  const value = optionalText(body, key)
  if (value === undefined) throw new ApiError(400, 'invalid-body', `${key} is required`)
  return value
}

/**
 * Validate the optional `modelDir` field of a preparation request.
 *
 * A local provider may be pointed at an existing model directory. Only an absolute path is
 * accepted — a relative one would resolve against the host process directory instead of the
 * directory the user picked — and `null` explicitly clears the saved choice.
 * @param {unknown} value - submitted model directory.
 * @returns {string|null} the trimmed absolute directory, or null to clear it.
 * @throws {ApiError} when the value is neither null nor a non-empty absolute path.
 */
function validateModelDir(value) {
  if (value === null) return null
  if (typeof value !== 'string') {
    throw new ApiError(400, 'invalid-directory', 'modelDir must be an absolute path')
  }
  const directory = value.trim()
  if (
    directory === '' ||
    directory.length > MAX_SETTING_LENGTH ||
    directory.includes('\0') ||
    !isAbsolute(directory)
  ) {
    throw new ApiError(400, 'invalid-directory', 'modelDir must be an absolute path')
  }
  return directory
}

/**
 * @param {unknown} value - candidate setting value.
 * @returns {boolean} whether the value contains control characters.
 */
function hasControlCharacters(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * Validate one setting value against its field descriptor.
 * @param {Record<string, any>} field - normalized field descriptor.
 * @param {unknown} raw - submitted value (`{ clear: true }` deletes it).
 * @returns {string|undefined} the value to store, or undefined to delete the key.
 * @throws {ApiError} when the value is invalid for the field.
 */
function validateSetting(field, raw) {
  if (isPlainObject(raw) && raw.clear === true) return undefined
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'invalid-field', `${field.key} must be a string or { clear: true }`)
  }
  const value = raw
  if (value.length > MAX_SETTING_LENGTH) {
    throw new ApiError(400, 'invalid-field', `${field.key} is longer than ${MAX_SETTING_LENGTH} characters`)
  }
  if (hasControlCharacters(value)) throw new ApiError(400, 'invalid-field', `${field.key} contains control characters`)
  if (value === '') return undefined
  if (field.type === 'url') {
    let parsed
    try {
      parsed = new URL(value)
    } catch {
      throw new ApiError(400, 'invalid-field', `${field.key} must be an absolute URL`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ApiError(400, 'invalid-field', `${field.key} must use http or https`)
    }
  }
  if (field.type === 'select' && Array.isArray(field.options) && !field.options.some((option) => option.value === value)) {
    throw new ApiError(400, 'invalid-field', `${field.key} is not one of the offered options`)
  }
  return value
}

/**
 * Create the service API around the configuration store and the optional speech registry.
 * @param {{
 *   store: { read: () => Promise<Record<string, any>>, update: (mutate: (config: Record<string, any>) => unknown | Promise<unknown>) => Promise<Record<string, any>> },
 *   catalogs?: { cloud?: unknown[], local?: unknown[] },
 *   getSpeech?: () => any,
 *   env?: Record<string, string|undefined>,
 *   limits?: { maxAudioBytes?: number, maxDurationSeconds?: number },
 *   logger?: { warn: (...args: any[]) => void, error: (...args: any[]) => void },
 * }} options - dependencies; the catalogs object may be filled later by the host half.
 * @returns {Record<string, (...args: any[]) => Promise<Record<string, any>>>} API methods.
 */
export function createApi(options) {
  const { store } = options
  if (!store || typeof store.read !== 'function' || typeof store.update !== 'function') {
    throw new TypeError('createApi: store must provide read() and update(mutate)')
  }
  const catalogs = options.catalogs ?? { cloud: [], local: [] }
  const getSpeech = typeof options.getSpeech === 'function' ? options.getSpeech : () => undefined
  const env = options.env ?? process.env
  const logger = options.logger ?? { warn() {}, error() {} }
  const limits = {
    maxAudioBytes: Number.isFinite(options.limits?.maxAudioBytes) ? Number(options.limits.maxAudioBytes) : DEFAULT_LIMITS.maxAudioBytes,
    maxDurationSeconds: Number.isFinite(options.limits?.maxDurationSeconds)
      ? Number(options.limits.maxDurationSeconds)
      : DEFAULT_LIMITS.maxDurationSeconds,
  }
  // Test seam for the idle TTL (the 120 s constant would otherwise make the test wait); the
  // session cap itself is always the contract constant.
  const sessionIdleTimeoutMs =
    Number.isFinite(options.sessionIdleTimeoutMs) && Number(options.sessionIdleTimeoutMs) > 0
      ? Number(options.sessionIdleTimeoutMs)
      : STREAM_IDLE_TIMEOUT_MS
  /** @type {{ cloudRef: unknown, localRef: unknown, cloud: Array<Record<string, any>>, local: Array<Record<string, any>> }} */
  const cache = { cloudRef: undefined, localRef: undefined, cloud: [], local: [] }

  /**
   * @returns {Array<Record<string, any>>} normalized cloud metadata (cached per catalog array).
   */
  function cloudRecords() {
    if (cache.cloudRef !== catalogs.cloud) {
      cache.cloudRef = catalogs.cloud
      cache.cloud = normalizeCatalog(catalogs.cloud, normalizeCloudRecord)
    }
    return cache.cloud
  }

  /**
   * @returns {Array<Record<string, any>>} normalized local metadata (cached per catalog array).
   */
  function localRecords() {
    if (cache.localRef !== catalogs.local) {
      cache.localRef = catalogs.local
      cache.local = normalizeCatalog(catalogs.local, normalizeLocalRecord)
    }
    return cache.local
  }

  /**
   * @returns {any} the official registry.
   * @throws {ApiError} when the official bundle is not active.
   */
  function requireSpeech() {
    const speech = getSpeech()
    if (speech === undefined || speech === null) {
      throw new ApiError(
        503,
        'dependency-missing',
        'The official speech-to-text service is not available; enable the official experimental voice input bundle',
      )
    }
    return speech
  }

  /**
   * @param {any} speech - official registry.
   * @returns {{ providers: any[], selection: { providerId: string, language: string } }} current snapshot.
   * @throws {ApiError} when the registry cannot produce a snapshot.
   */
  function snapshotOf(speech) {
    let snapshot
    try {
      snapshot = speech.snapshot()
    } catch (error) {
      throw new ApiError(502, 'service-error', bounded(`speech service snapshot failed: ${messageOf(error)}`), {
        cause: error,
      })
    }
    const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : []
    const selection = isPlainObject(snapshot?.selection) ? snapshot.selection : {}
    return {
      providers,
      selection: {
        providerId: isFilled(selection.providerId) ? selection.providerId : '',
        language: isFilled(selection.language) ? selection.language : 'auto',
      },
    }
  }

  /**
   * Compose the `/state` document.
   * @returns {Promise<Record<string, any>>} browser state.
   */
  async function state() {
    const config = await store.read()
    let snapshot = null
    const speech = getSpeech()
    if (speech !== undefined && speech !== null) {
      try {
        snapshot = snapshotOf(speech)
      } catch (error) {
        logger.warn('bvi-service: speech snapshot failed', error)
        snapshot = null
      }
    }
    const registeredProviders = snapshot === null ? [] : snapshot.providers
    const registeredById = new Map()
    for (const provider of registeredProviders) {
      if (isPlainObject(provider) && isFilled(provider.id)) registeredById.set(provider.id, provider)
    }
    /** @type {Record<string, any>} */
    const configView = {}
    /** @type {Array<Record<string, any>>} */
    const cloud = []
    /** @type {Set<string>} */
    const streamingIds = new Set()
    for (const record of cloudRecords()) {
      const view = cloudView(record, config, env)
      cloud.push(view.view)
      if (record.streaming === true) streamingIds.add(record.id)
      configView[record.id] = { configured: view.configured, fields: view.fields }
    }
    const local = localRecords().map((record) => {
      if (record.streaming === true) streamingIds.add(record.id)
      return localView(record, config, registeredById.get(record.id))
    })
    return {
      ok: true,
      dependency: { speechToText: snapshot !== null },
      providers: snapshot === null ? [] : providerViews(snapshot.providers, streamingIds),
      selection: snapshot === null ? { providerId: '', language: 'auto' } : snapshot.selection,
      config: configView,
      cloud,
      local,
      preferences: { ...config.preferences },
      limits: { ...limits },
    }
  }

  /**
   * Persist provider settings from the settings page.
   * @param {Record<string, any>} body - `{ providerId, values }`.
   * @returns {Promise<Record<string, any>>} the refreshed state.
   */
  async function saveConfig(body) {
    const payload = isPlainObject(body) ? body : {}
    const providerId = requiredText(payload, 'providerId')
    const values = payload.values
    if (!isPlainObject(values)) throw new ApiError(400, 'invalid-body', 'values must be a JSON object')
    const cloud = cloudRecords().find((record) => record.id === providerId)
    const local = localRecords().find((record) => record.id === providerId)
    if (cloud === undefined && local === undefined) {
      throw new ApiError(404, 'unknown-provider', `Unknown provider: ${providerId}`)
    }
    const entries = Object.entries(values)
    if (entries.length > 32) throw new ApiError(400, 'invalid-body', 'too many setting fields')
    if (cloud !== undefined) {
      await store.update((config) => {
        const fields = new Map(cloud.fields.map((field) => [field.key, field]))
        if (!isPlainObject(config.providers[providerId])) config.providers[providerId] = {}
        const entry = config.providers[providerId]
        for (const [key, raw] of entries) {
          const field = fields.get(key)
          if (field === undefined) throw new ApiError(400, 'unknown-field', `Unknown setting: ${key}`)
          const next = validateSetting(field, raw)
          if (next === undefined) delete entry[key]
          else entry[key] = next
        }
        if (Object.keys(entry).length === 0) delete config.providers[providerId]
      })
    } else {
      const variant = values.variant
      if (entries.length !== 1 || variant === undefined) {
        throw new ApiError(400, 'unknown-field', 'Local models only accept a variant')
      }
      if (typeof variant !== 'string' || !local.variants.some((entry) => entry.id === variant)) {
        throw new ApiError(400, 'unknown-variant', `Unknown local model variant: ${String(variant)}`)
      }
      await store.update((config) => {
        const savedEntry = isPlainObject(config.local[providerId]) ? config.local[providerId] : {}
        const savedVariant = isFilled(savedEntry.variant) ? savedEntry.variant : undefined
        // An imported model directory is pinned to the variant it was verified for, so switching
        // the model drops it only when the effective selection actually changes.
        const modelDir = variant === (savedVariant ?? local.defaultVariant) ? savedModelDir(savedEntry) : undefined
        config.local[providerId] = modelDir === undefined ? { variant } : { variant, modelDir }
      })
    }
    return await state()
  }

  /**
   * Relay one provider/language selection to the official registry.
   * @param {Record<string, any>} body - `{ providerId, language }`.
   * @returns {Promise<Record<string, any>>} the refreshed state.
   */
  async function select(body) {
    const payload = isPlainObject(body) ? body : {}
    const providerId = requiredText(payload, 'providerId')
    const language = requiredText(payload, 'language')
    const speech = requireSpeech()
    const snapshot = snapshotOf(speech)
    const provider = snapshot.providers.find((entry) => isPlainObject(entry) && entry.id === providerId)
    if (provider === undefined) throw new ApiError(400, 'provider-unavailable', `Speech provider is unavailable: ${providerId}`)
    if (Array.isArray(provider.languages) && !provider.languages.includes(language)) {
      throw new ApiError(400, 'language-unsupported', `Speech provider ${providerId} does not support language: ${language}`)
    }
    try {
      await speech.configure({ providerId, language })
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    return await state()
  }

  /**
   * Start or join provider-owned preparation (model download/load).
   * @param {Record<string, any>} body - `{ providerId, modelDir?, downloadSource? }`.
   * @returns {Promise<Record<string, any>>} the refreshed state.
   */
  async function prepare(body) {
    const payload = isPlainObject(body) ? body : {}
    const providerId = requiredText(payload, 'providerId')
    const localModel = localRecords().find((record) => record.id === providerId)
    // Reusing an on-disk model directory is a local-provider concept only.
    if (localModel === undefined && payload.modelDir !== undefined) {
      throw new ApiError(400, 'invalid-body', 'modelDir is only supported for local models')
    }
    const speech = requireSpeech()
    const snapshot = snapshotOf(speech)
    if (!snapshot.providers.some((entry) => isPlainObject(entry) && entry.id === providerId)) {
      throw new ApiError(400, 'provider-unavailable', `Speech provider is unavailable: ${providerId}`)
    }
    /** @type {{ variant?: string, modelDir: string|null, downloadSource?: string }|undefined} */
    let options
    if (localModel !== undefined) {
      if (payload.modelDir !== undefined) {
        // Persist the directory before preparing: preparation itself may fail (a rejected source,
        // missing files, a cancelled download), but the user's directory choice stays recorded so
        // a retry does not need to pick it again.
        const modelDir = validateModelDir(payload.modelDir)
        await store.update((config) => {
          const entry = isPlainObject(config.local[providerId]) ? config.local[providerId] : {}
          if (modelDir === null) delete entry.modelDir
          else entry.modelDir = modelDir
          config.local[providerId] = entry
        })
      }
      // The local provider owns its variant and model-source choices: the official
      // prepare(options) channel forwards them untouched, so a non-default variant picked in the
      // settings page is the one that gets downloaded, even when the service runs on a custom
      // data root. `modelDir` is always explicit — null means "managed download" — so clearing a
      // previously saved directory cannot leave a stale layout behind.
      const config = await store.read()
      const savedEntry = isPlainObject(config.local?.[providerId]) ? config.local[providerId] : undefined
      const saved = savedEntry !== undefined && isFilled(savedEntry.variant) ? savedEntry.variant : undefined
      /** @type {{ variant?: string, modelDir: string|null }} */
      const localOptions = { modelDir: savedModelDir(savedEntry) ?? null }
      if (saved !== undefined && localModel.variants.some((entry) => entry.id === saved)) {
        localOptions.variant = saved
      }
      options = localOptions
    }
    if (payload.downloadSource !== undefined && payload.downloadSource !== null) {
      if (typeof payload.downloadSource !== 'string' || payload.downloadSource.length === 0) {
        throw new ApiError(400, 'invalid-body', 'downloadSource must be a non-empty string')
      }
      options = { ...(options ?? {}), downloadSource: payload.downloadSource }
    }
    try {
      speech.prepare(providerId, options)
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    return await state()
  }

  /**
   * Cancel provider-owned preparation.
   * @param {Record<string, any>} body - `{ providerId }`.
   * @returns {Promise<Record<string, any>>} the refreshed state.
   */
  async function cancelPreparation(body) {
    const payload = isPlainObject(body) ? body : {}
    const providerId = requiredText(payload, 'providerId')
    const speech = requireSpeech()
    const snapshot = snapshotOf(speech)
    if (!snapshot.providers.some((entry) => isPlainObject(entry) && entry.id === providerId)) {
      throw new ApiError(400, 'provider-unavailable', `Speech provider is unavailable: ${providerId}`)
    }
    try {
      await speech.cancelPreparation(providerId)
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    return await state()
  }

  /**
   * Recognize one canonical WAV recording through the selected official provider.
   * @param {{ audio: Uint8Array, language?: string, providerId?: string, signal?: AbortSignal }} request - intake.
   * @returns {Promise<Record<string, any>>} the transcript response.
   */
  async function transcribe(request) {
    const intake = isPlainObject(request) ? request : {}
    const audio = intake.audio
    if (!(audio instanceof Uint8Array) || audio.byteLength === 0) {
      throw new ApiError(400, 'audio-empty', 'audio is required')
    }
    const meta = validateWav(audio, limits)
    const speech = requireSpeech()
    /** @type {{ language?: string, providerId?: string }} */
    const resolution = {}
    const language = optionalText(intake, 'language')
    const providerId = optionalText(intake, 'providerId')
    if (language !== undefined) resolution.language = language
    if (providerId !== undefined) resolution.providerId = providerId
    let spec
    try {
      spec = speech.resolve(resolution)
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    const started = Date.now()
    let result
    try {
      result = await speech.transcribe(spec, intake.signal ?? new AbortController().signal)
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    return {
      ok: true,
      text: typeof result?.text === 'string' ? result.text : '',
      audioSeconds: secondsOf(result?.audioSeconds, meta.durationSeconds),
      inferenceSeconds: secondsOf(result?.inferenceSeconds, Math.max(0, Date.now() - started) / 1000),
    }
  }

  /**
   * Validate and persist composer preferences.
   * @param {Record<string, any>} body - partial preferences.
   * @returns {Promise<Record<string, any>>} the refreshed state.
   */
  async function savePreferences(body) {
    if (!isPlainObject(body)) throw new ApiError(400, 'invalid-body', 'preferences must be a JSON object')
    const current = await store.read()
    let next
    try {
      next = sanitizePreferences(body, current.preferences)
    } catch (error) {
      if (error instanceof ConfigError) throw new ApiError(400, 'invalid-preferences', bounded(error.message), { cause: error })
      throw error
    }
    await store.update((config) => {
      config.preferences = next
    })
    return await state()
  }

  /* ================================================================ */
  /* live streaming sessions (v0.2 relay to provider.bviStreaming)     */
  /* ================================================================ */

  /**
   * One live session: the provider-owned handle plus the relay bookkeeping the service caps.
   * @typedef {{ id: string, providerId: string, language: string, handle: { push: Function, finish: Function, cancel: Function },
   *   bytes: number, partial: string, startedAt: number, timer: any }} StreamSession
   */

  /** @type {Map<string, StreamSession>} */
  const sessions = new Map()

  /**
   * @param {StreamSession} session - live session.
   * @returns {void}
   */
  function clearSessionTimer(session) {
    if (session.timer !== null && session.timer !== undefined) {
      clearTimeout(session.timer)
      session.timer = null
    }
  }

  /**
   * (Re)arm the idle TTL. The timer is unref'd so a forgotten session never keeps the host alive.
   * @param {StreamSession} session - live session.
   * @returns {void}
   */
  function armSessionTimer(session) {
    clearSessionTimer(session)
    session.timer = setTimeout(() => {
      void expireStream(session.id)
    }, sessionIdleTimeoutMs)
    if (typeof session.timer?.unref === 'function') session.timer.unref()
  }

  /**
   * @param {StreamSession} session - live session being released.
   * @returns {Promise<void>} resolves after the provider handle was aborted.
   */
  async function releaseStream(session) {
    clearSessionTimer(session)
    try {
      await session.handle.cancel()
    } catch (error) {
      logger.warn('bvi-service: streaming session cancel failed', error)
    }
  }

  /**
   * @param {string} sessionId - expired session id.
   * @returns {Promise<void>} resolves after the session is disposed.
   */
  async function expireStream(sessionId) {
    const session = sessions.get(sessionId)
    if (session === undefined) return
    sessions.delete(sessionId)
    await releaseStream(session)
  }

  /**
   * @param {unknown} sessionId - query parameter value.
   * @returns {StreamSession} the live session.
   * @throws {ApiError} when the session is missing or already disposed.
   */
  function takeStream(sessionId) {
    const id = typeof sessionId === 'string' ? sessionId : ''
    if (id === '') throw new ApiError(400, 'invalid-session', 'session query parameter is required')
    const session = sessions.get(id)
    if (session === undefined) {
      throw new ApiError(404, 'stream-unknown', `streaming session is unknown or expired: ${id}`)
    }
    return session
  }

  /**
   * @param {unknown} value - provider object pinned by `speech.resolve()`.
   * @returns {string} registered provider id for the response.
   */
  function providerIdOf(value) {
    if (isPlainObject(value) && isPlainObject(value.info) && isFilled(value.info.id)) return value.info.id
    return ''
  }

  /**
   * Open one live session on a provider that declares streaming support.
   * @param {Record<string, any>} [body] - `{ providerId?, language? }`.
   * @returns {Promise<{ ok: true, sessionId: string, providerId: string, language: string, sampleRate: number }>} session facts.
   */
  async function startStream(body) {
    const payload = isPlainObject(body) ? body : {}
    const speech = requireSpeech()
    const language = optionalText(payload, 'language')
    const requestedProviderId = optionalText(payload, 'providerId')
    /** @type {{ audio: Uint8Array, language?: string, providerId?: string }} */
    const resolution = { audio: new Uint8Array(0) }
    if (language !== undefined) resolution.language = language
    if (requestedProviderId !== undefined) resolution.providerId = requestedProviderId
    let spec
    try {
      spec = speech.resolve(resolution)
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    const provider = spec !== undefined ? spec.provider : undefined
    const streaming = provider !== undefined && provider.bviStreaming !== undefined ? provider.bviStreaming : undefined
    const resolvedId = providerIdOf(provider) !== '' ? providerIdOf(provider) : (requestedProviderId ?? '')
    if (
      streaming === undefined ||
      streaming === null ||
      typeof streaming.start !== 'function'
    ) {
      throw new ApiError(409, 'streaming-unavailable', `provider ${resolvedId || 'selection'} does not support live streaming`)
    }
    if (sessions.size >= MAX_STREAM_SESSIONS) {
      throw new ApiError(429, 'stream-limit', `too many live streaming sessions (max ${MAX_STREAM_SESSIONS})`)
    }
    const startOptions = { language: isFilled(spec?.language) ? spec.language : language !== undefined ? language : 'auto' }
    /** @type {{ push?: unknown, finish?: unknown, cancel?: unknown }} */
    let handle
    try {
      handle = await streaming.start(startOptions)
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    if (
      !isPlainObject(handle) ||
      typeof handle.push !== 'function' ||
      typeof handle.finish !== 'function' ||
      typeof handle.cancel !== 'function'
    ) {
      if (isPlainObject(handle) && typeof handle.cancel === 'function') {
        try {
          await handle.cancel()
        } catch {
          /* an invalid handle gets one best-effort cleanup */
        }
      }
      throw new ApiError(502, 'streaming-failed', `provider ${resolvedId || 'selection'} returned an invalid streaming handle`)
    }
    const sessionId = randomUUID()
    /** @type {StreamSession} */
    const session = {
      id: sessionId,
      providerId: resolvedId,
      language: startOptions.language,
      handle: /** @type {any} */ (handle),
      bytes: 0,
      partial: '',
      startedAt: Date.now(),
      timer: null,
    }
    sessions.set(sessionId, session)
    armSessionTimer(session)
    return {
      ok: true,
      sessionId,
      providerId: resolvedId,
      language: startOptions.language,
      sampleRate: STREAM_SAMPLE_RATE,
    }
  }

  /**
   * Push one raw PCM16LE chunk into a live session.
   * @param {string} sessionId - live session id.
   * @param {unknown} bytes - raw PCM16LE mono 16 kHz chunk.
   * @returns {Promise<{ ok: true, partial: string, bytes: number }>} cumulative partial transcript and accepted byte count.
   */
  async function pushStream(sessionId, bytes) {
    const session = takeStream(sessionId)
    if (!(bytes instanceof Uint8Array)) {
      throw new ApiError(400, 'invalid-body', 'audio chunk must be a Uint8Array')
    }
    if (bytes.byteLength === 0) throw new ApiError(400, 'stream-chunk-empty', 'audio chunk is empty')
    const total = session.bytes + bytes.byteLength
    if (total > limits.maxAudioBytes) {
      throw new ApiError(413, 'stream-too-large', `streaming audio exceeds ${limits.maxAudioBytes} bytes`)
    }
    /** @type {any} */
    let result
    try {
      result = await session.handle.push(bytes)
    } catch (error) {
      throw mapSpeechFailure(error)
    }
    session.bytes = total
    if (typeof result?.partial === 'string') session.partial = result.partial
    armSessionTimer(session)
    return { ok: true, partial: session.partial, bytes: session.bytes }
  }

  /**
   * Finish one live session and return its final transcript.
   * @param {string} sessionId - live session id.
   * @returns {Promise<{ ok: true, text: string, audioSeconds: number, inferenceSeconds: number }>} final transcript.
   */
  async function finishStream(sessionId) {
    const session = takeStream(sessionId)
    sessions.delete(session.id)
    clearSessionTimer(session)
    /** @type {any} */
    let result
    try {
      result = await session.handle.finish()
    } catch (error) {
      await releaseStream(session)
      throw mapSpeechFailure(error)
    }
    return {
      ok: true,
      text: typeof result?.text === 'string' ? result.text : '',
      audioSeconds: secondsOf(result?.audioSeconds, session.bytes / (STREAM_SAMPLE_RATE * 2)),
      inferenceSeconds: secondsOf(result?.inferenceSeconds, Math.max(0, Date.now() - session.startedAt) / 1000),
    }
  }

  /**
   * Abort one live session; repeated cancels are successful no-ops.
   * @param {string} sessionId - live session id.
   * @returns {Promise<{ ok: true }>} acknowledgement.
   */
  async function cancelStream(sessionId) {
    const id = typeof sessionId === 'string' ? sessionId : ''
    if (id === '') throw new ApiError(400, 'invalid-session', 'session query parameter is required')
    const session = sessions.get(id)
    if (session === undefined) return { ok: true }
    sessions.delete(id)
    await releaseStream(session)
    return { ok: true }
  }

  /**
   * Abort every live session; called when the service row is disposed.
   * @returns {Promise<void>} resolves after every provider handle settled.
   */
  async function dispose() {
    const pending = [...sessions.values()]
    sessions.clear()
    await Promise.allSettled(pending.map((session) => releaseStream(session)))
  }

  return {
    state,
    saveConfig,
    select,
    prepare,
    cancelPreparation,
    transcribe,
    savePreferences,
    startStream,
    pushStream,
    finishStream,
    cancelStream,
    dispose,
  }
}
