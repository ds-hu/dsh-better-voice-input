/**
 * HTTP request helpers shared by the cloud recognizers.
 *
 * The cloud adapters most of the time upload one file or post one JSON body. These wrappers add
 * the two things every vendor needs — a timeout that also covers a stalled response body, and a
 * stable error taxonomy the service can relay to the settings page — without hiding the HTTP
 * status: a 4xx/5xx answer is returned as data so the vendor adapter can read its own error JSON.
 *
 * @module @ds-hu/dsh-bvi-core/http
 */
/** Stable failure codes reported to the settings page. */
export const PROVIDER_ERROR_CODES = Object.freeze([
  'missing-credential',
  'http',
  'timeout',
  'network',
  'parse',
  'unsupported',
])

/** One recognizer failure crossing the provider seam. */
export class ProviderError extends Error {
  /**
   * @param {'missing-credential'|'http'|'timeout'|'network'|'parse'|'unsupported'} code - stable code.
   * @param {string} message - human-readable explanation that never contains a secret.
   * @param {{ status?: number, cause?: unknown }} [options] - HTTP status and the underlying error.
   */
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ProviderError'
    this.code = code
    if (options.status !== undefined) this.status = options.status
  }
}

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {unknown} error - thrown value.
 * @returns {boolean} whether the caller aborted the request from its own signal.
 */
function isCallerAbort(error, signal) {
  if (signal?.aborted === true) return true
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * Merge the caller's cancellation with an internal timeout.
 * @param {AbortSignal|undefined} signal - caller cancellation.
 * @param {number} [ms] - timeout in milliseconds; `<= 0` or non-finite disables the timeout.
 * @returns {AbortSignal} one signal that aborts for either reason.
 */
export function timeoutSignal(signal, ms = 30_000) {
  if (!Number.isFinite(ms) || ms <= 0) return signal ?? new AbortController().signal
  const timeout = AbortSignal.timeout(ms)
  if (signal === undefined) return timeout
  return AbortSignal.any([signal, timeout])
}

/**
 * Convert a fetch `Headers` value or a plain object into a lowercase plain object.
 * @param {unknown} headers - response headers.
 * @returns {Record<string, string>} normalized header map.
 */
function normalizeHeaders(headers) {
  /** @type {Record<string, string>} */
  const out = {}
  if (headers === undefined || headers === null) return out
  if (typeof headers === 'object' && typeof (/** @type {any} */ (headers).forEach) === 'function') {
    /** @type {any} */ (headers).forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value)
    })
    return out
  }
  for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (headers))) {
    out[key.toLowerCase()] = String(value)
  }
  return out
}

/**
 * Perform one fetch call and read its body, mapping transport failures to provider errors.
 *
 * A non-2xx HTTP status is a normal result (`status` is in the returned value); the vendor
 * adapter decides whether it can parse the error body or must throw `ProviderError('http', ...)`.
 * @param {string|URL} url - request target.
 * @param {RequestInit} [init] - fetch options; `signal` is merged with the timeout.
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options] - timeout and transport override.
 * @returns {Promise<{ status: number, headers: Record<string, string>, body: unknown, text: string }>} decoded response.
 * @throws {ProviderError} with `timeout`, `network` or (caller abort) the original abort error.
 */
export async function fetchJson(url, init = {}, options = {}) {
  const { timeoutMs = 30_000, fetchImpl = globalThis.fetch } = options
  if (typeof fetchImpl !== 'function') throw new ProviderError('network', 'fetch is unavailable in this runtime')
  const callerSignal = init.signal ?? undefined
  const signal = timeoutSignal(callerSignal, timeoutMs)
  /** @type {Response} */
  let response
  try {
    response = await fetchImpl(url, { ...init, signal })
  } catch (error) {
    if (isCallerAbort(error, callerSignal)) throw error
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new ProviderError('timeout', `request timed out after ${timeoutMs} ms`, { cause: error })
    }
    if (signal.aborted) {
      throw new ProviderError('timeout', `request timed out after ${timeoutMs} ms`, { cause: error })
    }
    throw new ProviderError('network', `network request failed: ${messageOf(error)}`, { cause: error })
  }
  let text
  try {
    text = typeof response.text === 'function' ? await response.text() : ''
  } catch (error) {
    if (isCallerAbort(error, callerSignal)) throw error
    if (signal.aborted) {
      throw new ProviderError('timeout', `response timed out after ${timeoutMs} ms`, { cause: error })
    }
    throw new ProviderError('network', `response body could not be read: ${messageOf(error)}`, { cause: error })
  }
  if (typeof text !== 'string') text = ''
  /** @type {unknown} */
  let body
  if (text.length > 0) {
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
  }
  return {
    status: typeof response.status === 'number' ? response.status : 0,
    headers: normalizeHeaders(response.headers),
    body,
    text,
  }
}

/**
 * Merge default headers with caller headers, case-insensitively.
 * @param {Record<string, string>} defaults - headers this wrapper owns.
 * @param {HeadersInit|undefined} provided - caller overrides.
 * @returns {Record<string, string>} merged headers.
 */
function mergeHeaders(defaults, provided) {
  /** @type {Map<string, [string, string]>} */
  const merged = new Map()
  for (const [key, value] of Object.entries(defaults)) merged.set(key.toLowerCase(), [key, value])
  if (provided !== undefined) {
    /** @type {any} */
    const headersLike = provided
    const source =
      typeof headersLike.forEach === 'function'
        ? (() => {
            /** @type {[string, string][]} */
            const pairs = []
            headersLike.forEach((value, key) => pairs.push([String(key), String(value)]))
            return pairs
          })()
        : Array.isArray(provided)
          ? provided
          : Object.entries(/** @type {Record<string, string>} */ (provided))
    for (const [key, value] of source) merged.set(key.toLowerCase(), [String(key).toLowerCase(), String(value)])
  }
  return Object.fromEntries([...merged.values()])
}

/**
 * POST one JSON body.
 * @param {string|URL} url - request target.
 * @param {unknown} body - JSON-serializable body.
 * @param {RequestInit} [init] - extra fetch options.
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options] - timeout and transport override.
 * @returns {ReturnType<typeof fetchJson>} decoded response.
 */
export function postJson(url, body, init = {}, options = {}) {
  const headers = mergeHeaders({ accept: 'application/json', 'content-type': 'application/json' }, init.headers)
  return fetchJson(
    url,
    { ...init, method: init.method ?? 'POST', headers, body: JSON.stringify(body ?? {}) },
    options,
  )
}

/**
 * @param {unknown} file - upload payload.
 * @returns {{ bytes: Uint8Array, filename: string, contentType: string }} normalized file part.
 */
function normalizeFile(file) {
  if (file instanceof Uint8Array) {
    return { bytes: file, filename: 'audio.wav', contentType: 'audio/wav' }
  }
  if (file instanceof ArrayBuffer) {
    return { bytes: new Uint8Array(file), filename: 'audio.wav', contentType: 'audio/wav' }
  }
  if (file !== null && typeof file === 'object') {
    const candidate = /** @type {{ bytes?: unknown, data?: unknown, filename?: unknown, contentType?: unknown, type?: unknown }} */ (
      file
    )
    const raw = candidate.bytes ?? candidate.data
    const bytes =
      raw instanceof Uint8Array
        ? raw
        : raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : ArrayBuffer.isView(raw)
            ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
            : undefined
    if (bytes === undefined) throw new TypeError('postMultipart: file.bytes must be binary data')
    const filename = typeof candidate.filename === 'string' && candidate.filename !== '' ? candidate.filename : 'audio.wav'
    const contentType =
      typeof candidate.contentType === 'string' && candidate.contentType !== ''
        ? candidate.contentType
        : typeof candidate.type === 'string' && candidate.type !== ''
          ? candidate.type
          : 'application/octet-stream'
    return { bytes, filename, contentType }
  }
  throw new TypeError('postMultipart: file must be binary data or { bytes, filename, contentType }')
}

/**
 * POST one multipart form with a single file part.
 *
 * Field values are appended as strings before the file; `null`/`undefined` fields are skipped.
 * `file` is either binary (`Uint8Array`/`ArrayBuffer`, uploaded as `audio.wav`) or
 * `{ bytes, filename, contentType }`. The runtime owns the multipart boundary, so no
 * content-type header is set.
 * @param {string|URL} url - request target.
 * @param {Record<string, string|number|boolean|undefined|null>} [fields] - text fields.
 * @param {string} fileField - multipart name of the file part.
 * @param {unknown} file - upload payload.
 * @param {RequestInit} [init] - extra fetch options.
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options] - timeout and transport override.
 * @returns {ReturnType<typeof fetchJson>} decoded response.
 */
export function postMultipart(url, fields = {}, fileField, file, init = {}, options = {}) {
  if (typeof fileField !== 'string' || fileField === '') {
    throw new TypeError('postMultipart: fileField must be a non-empty string')
  }
  if (typeof FormData !== 'function') throw new ProviderError('unsupported', 'FormData is unavailable in this runtime')
  const form = new FormData()
  for (const [name, value] of Object.entries(fields ?? {})) {
    if (value === undefined || value === null) continue
    form.append(name, String(value))
  }
  const part = normalizeFile(file)
  form.append(fileField, new Blob([part.bytes], { type: part.contentType }), part.filename)
  const headers = mergeHeaders({ accept: 'application/json' }, init.headers)
  return fetchJson(url, { ...init, method: init.method ?? 'POST', headers, body: form }, options)
}
