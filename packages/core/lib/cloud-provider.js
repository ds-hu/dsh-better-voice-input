/**
 * Build one official `ctx.speechToText` provider from a cloud vendor runtime descriptor.
 *
 * A descriptor is assembled by `packages/cloud` from the pure metadata in
 * `core/lib/catalog/cloud.js` plus that vendor's request/response code. This module owns the
 * vendor-neutral half: reading the merged settings, refusing requests that lack a credential,
 * measuring the audio/inference durations and mapping unexpected failures to the stable
 * `ProviderError` taxonomy the service relays to the browser.
 *
 * @module @ds-hu/dsh-bvi-core/cloud-provider
 */
import { ProviderError, fetchJson } from './http.js'
import { parseWav } from './wav.js'

/**
 * @param {unknown} value - candidate.
 * @returns {value is Record<string, any>} whether the value is a plain JSON object.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @returns {number} a monotonic millisecond clock.
 */
function now() {
  return typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now()
}

/**
 * @param {unknown} value - candidate.
 * @returns {value is string} whether the value is a non-empty string.
 */
function isFilled(value) {
  return typeof value === 'string' && value.length > 0
}

/**
 * The descriptor's settings fields, in declaration order.
 * @param {{ fields?: unknown }} descriptor - runtime descriptor.
 * @returns {Array<Record<string, any>>} field descriptors.
 * @throws {TypeError} when the descriptor declares a malformed field list.
 */
function fieldsOf(descriptor) {
  const fields = descriptor.fields
  if (fields === undefined) return []
  if (!Array.isArray(fields)) throw new TypeError(`${descriptor.id}: fields must be an array`)
  for (const field of fields) {
    if (!isPlainObject(field) || typeof field.key !== 'string' || field.key === '') {
      throw new TypeError(`${descriptor.id}: every field needs a string key`)
    }
  }
  return fields
}

/**
 * Merge the settings that one cloud provider needs for a request.
 *
 * Sources, lowest priority first: the field default, the read-only environment fallback named by
 * `field.env`, and the value saved in `config.providers[descriptor.id]` (an explicit user choice
 * wins over the environment). An empty string counts as "not set" so clearing a field in the
 * settings page falls back to the environment variable again.
 * @param {Record<string, any>} config - complete configuration document.
 * @param {Record<string, any>} descriptor - runtime descriptor carrying `id` and `fields`.
 * @param {Record<string, string|undefined>} [env] - environment fallback source.
 * @returns {{ settings: Record<string, string>, missing: Array<{ key: string, env?: string }> }} merged settings and missing required keys.
 */
export function readProviderSettings(config, descriptor, env = process.env) {
  /** @type {Record<string, string>} */
  const settings = {}
  const stored = isPlainObject(config?.providers?.[descriptor?.id]) ? config.providers[descriptor.id] : {}
  // Keep unknown stored keys as well: a vendor adapter may need an extra saved setting.
  for (const [key, value] of Object.entries(stored)) {
    if (isFilled(value)) settings[key] = value
  }
  /** @type {Array<{ key: string, env?: string }>} */
  const missing = []
  for (const field of fieldsOf(descriptor)) {
    const key = field.key
    if (!isFilled(settings[key])) {
      const envName = typeof field.env === 'string' && field.env !== '' ? field.env : undefined
      const fromEnv = envName === undefined ? undefined : env?.[envName]
      const fallback = isFilled(fromEnv) ? fromEnv : isFilled(field.default) ? field.default : undefined
      if (fallback !== undefined) settings[key] = fallback
    }
    if (field.required === true && !isFilled(settings[key])) {
      const envName = typeof field.env === 'string' && field.env !== '' ? field.env : undefined
      missing.push(envName === undefined ? { key } : { key, env: envName })
    }
  }
  return { settings, missing }
}

/**
 * @param {Array<{ key: string, env?: string }>} missing - required keys with no value.
 * @returns {ProviderError} the credential error thrown before any request is made.
 */
function missingCredentialError(missing) {
  const detail = missing.map((entry) => (entry.env === undefined ? entry.key : `${entry.key} (env ${entry.env})`)).join(', ')
  return new ProviderError('missing-credential', `Missing required setting: ${detail}`)
}

/**
 * Merge one provider's settings and refuse the operation when a required field is still empty.
 *
 * Shared by the batch `transcribe` path and the realtime streaming sessions in `@ds-hu/dsh-bvi-cloud`,
 * so both channels report the same `missing-credential` failure instead of opening a socket first.
 * @param {Record<string, any>} config - complete configuration document.
 * @param {Record<string, any>} descriptor - runtime descriptor carrying `id` and `fields`.
 * @param {Record<string, string|undefined>} [env] - environment fallback source.
 * @returns {Record<string, string>} merged settings, defaults included.
 * @throws {ProviderError} with code `missing-credential` when a required field has no source.
 */
export function resolveProviderSettings(config, descriptor, env = process.env) {
  const { settings, missing } = readProviderSettings(config, descriptor, env)
  if (missing.length > 0) throw missingCredentialError(missing)
  return settings
}

/**
 * @param {unknown} error - thrown value.
 * @returns {boolean} whether the value represents a cancellation.
 */
function isCancellation(error) {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

/**
 * Convert an unexpected adapter failure into the provider taxonomy.
 * @param {'request'|'response'|'execute'} stage - where the failure happened.
 * @param {unknown} error - thrown value.
 * @returns {Error} a `ProviderError` (or the original cancellation).
 */
function mapFailure(stage, error) {
  if (error instanceof ProviderError) return error
  if (isCancellation(error)) return error
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof Error && error.name === 'TimeoutError') return new ProviderError('timeout', message, { cause: error })
  if (stage === 'response') return new ProviderError('parse', `invalid transcription response: ${message}`, { cause: error })
  if (stage === 'execute') return new ProviderError('unsupported', `transcription failed: ${message}`, { cause: error })
  return new ProviderError('unsupported', `request could not be built: ${message}`, { cause: error })
}

/**
 * @param {unknown} audio - canonical WAV bytes.
 * @returns {number} duration in seconds, or 0 when the header cannot be read.
 */
function wavDurationSeconds(audio) {
  try {
    const parsed = parseWav(audio)
    return parsed.dataBytes / (parsed.sampleRate * parsed.channels * (parsed.bitsPerSample / 8))
  } catch {
    return 0
  }
}

/**
 * @param {unknown} value - candidate number.
 * @param {number} fallback - value to use when the candidate is not a finite non-negative number.
 * @returns {number} the candidate or the fallback.
 */
function secondsOf(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * Add the duration fields the official `Transcript` contract requires.
 * @param {Record<string, any>} descriptor - runtime descriptor (for error messages).
 * @param {unknown} result - adapter result.
 * @param {Uint8Array} audio - requested WAV bytes.
 * @param {number} elapsedMs - wall time spent on the request.
 * @returns {{ text: string, audioSeconds: number, inferenceSeconds: number }} normalized transcript.
 * @throws {ProviderError} when the adapter returned no text.
 */
function normalizeTranscript(descriptor, result, audio, elapsedMs) {
  if (!isPlainObject(result)) throw new ProviderError('parse', `${descriptor.id} returned no transcription`)
  if (typeof result.text !== 'string') throw new ProviderError('parse', `${descriptor.id} returned no transcript text`)
  return {
    text: result.text.trim(),
    audioSeconds: secondsOf(result.audioSeconds, wavDurationSeconds(audio)),
    inferenceSeconds: secondsOf(result.inferenceSeconds, Math.max(0, elapsedMs) / 1000),
  }
}

/**
 * @param {{ info?: unknown, id?: unknown, name?: unknown, languages?: unknown, location?: unknown }} descriptor - runtime descriptor.
 * @returns {{ id: string, name: string, location: 'cloud', languages: string[], setupEstimate?: unknown, downloadSources?: string[] }} provider facts.
 */
function normalizeInfo(descriptor) {
  const info = isPlainObject(descriptor.info) ? descriptor.info : {}
  const id = isFilled(info.id) ? info.id : typeof descriptor.id === 'string' ? descriptor.id : ''
  /** @type {string[]} */
  let languages = []
  for (const candidate of [info.languages, descriptor.languages]) {
    if (Array.isArray(candidate) && candidate.length > 0) {
      languages = candidate.filter((language) => typeof language === 'string' && language.length > 0)
      if (languages.length > 0) break
    }
  }
  const display = isPlainObject(descriptor.name) ? descriptor.name : undefined
  const name = isFilled(info.name)
    ? info.name
    : isFilled(descriptor.name)
      ? descriptor.name
      : isFilled(display?.zh)
        ? display.zh
        : id
  /** @type {{ id: string, name: string, location: 'cloud', languages: string[], setupEstimate?: unknown, downloadSources?: string[] }} */
  const normalized = { id, name, location: 'cloud', languages: languages.length > 0 ? languages : ['auto'] }
  if (isPlainObject(info.setupEstimate)) normalized.setupEstimate = info.setupEstimate
  if (Array.isArray(info.downloadSources)) normalized.downloadSources = info.downloadSources.filter((item) => typeof item === 'string')
  return normalized
}

/**
 * Build the official provider object for one cloud vendor.
 *
 * The runtime descriptor must carry the metadata record (`id`, `info`, `fields`) plus either
 * `buildRequest` + `parseResponse` for the usual single-request vendor, or `execute` for the one
 * multi-step vendor whose upload/create/poll sequence cannot be expressed as one request.
 * @param {Record<string, any>} descriptor - runtime descriptor.
 * @param {{
 *   readConfig?: () => Promise<Record<string, any>>,
 *   env?: Record<string, string|undefined>,
 *   fetchImpl?: typeof fetch,
 * }} [options] - configuration source, environment fallback and transport override.
 * @returns {{ info: Record<string, any>, transcribe: (input: { audio: Uint8Array, language: string }, signal: AbortSignal) => Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }> }} official provider object.
 * @throws {TypeError} when the descriptor is missing required members.
 */
export function createCloudProvider(descriptor, options = {}) {
  if (!isPlainObject(descriptor) || !isFilled(descriptor.id)) {
    throw new TypeError('createCloudProvider: descriptor.id is required')
  }
  const buildRequest = typeof descriptor.buildRequest === 'function' ? descriptor.buildRequest : undefined
  const parseResponse = typeof descriptor.parseResponse === 'function' ? descriptor.parseResponse : undefined
  const execute = typeof descriptor.execute === 'function' ? descriptor.execute : undefined
  if (execute === undefined && (buildRequest === undefined || parseResponse === undefined)) {
    throw new TypeError(`${descriptor.id}: descriptor needs execute() or buildRequest()+parseResponse()`)
  }
  const readConfig = options.readConfig ?? (async () => ({ providers: {} }))
  if (typeof readConfig !== 'function') throw new TypeError(`${descriptor.id}: readConfig must be a function`)
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const info = normalizeInfo(descriptor)

  return {
    info,
    /**
     * Recognize one complete canonical WAV recording.
     * @param {{ audio: Uint8Array, language: string }} input - WAV bytes and language hint.
     * @param {AbortSignal} signal - caller cancellation.
     * @returns {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>} transcript.
     */
    async transcribe(input, signal) {
      const started = now()
      const audio = input?.audio
      if (!(audio instanceof Uint8Array)) throw new ProviderError('unsupported', `${descriptor.id} requires WAV bytes`)
      const language = typeof input?.language === 'string' && input.language !== '' ? input.language : 'auto'
      const settings = resolveProviderSettings(await readConfig(), descriptor, env)
      /** @type {unknown} */
      let result
      if (execute !== undefined) {
        try {
          result = await execute({ settings, wav: audio, language, signal, fetchImpl })
        } catch (error) {
          throw mapFailure('execute', error)
        }
      } else {
        /** @type {{ url?: unknown, init?: unknown }} */
        let request
        try {
          request = await buildRequest({ settings, wav: audio, language })
        } catch (error) {
          throw mapFailure('request', error)
        }
        if (!isPlainObject(request) || !isFilled(request.url)) {
          throw new ProviderError('unsupported', `${descriptor.id} built an invalid request`)
        }
        const response = await fetchJson(
          request.url,
          { ...(isPlainObject(request.init) ? request.init : {}), signal },
          { fetchImpl },
        )
        try {
          result = await parseResponse(response)
        } catch (error) {
          throw mapFailure('response', error)
        }
      }
      return normalizeTranscript(descriptor, result, audio, now() - started)
    },
  }
}
