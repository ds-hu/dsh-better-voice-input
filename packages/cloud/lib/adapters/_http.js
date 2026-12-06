/**
 * HTTP helpers shared by the cloud vendor adapters.
 *
 * The single-request adapters only build `{ url, init }` and parse the response the
 * `@ds-hu/dsh-bvi-core` factory fetched for them, so this module holds the pieces every
 * adapter repeats (request envelopes, vendor error extraction, header access) plus the
 * small `fetch` loop used by Soniox, the only vendor that issues several requests.
 * Error classification stays with the core factory except for those internal requests.
 */
import { ProviderError } from '@ds-hu/dsh-bvi-core'

/** Remote error text is capped so a large error page cannot flood the UI. */
export const ERROR_MESSAGE_LIMIT = 300

/** fetch treats any 2xx as success; many ASR vendors return business errors in the body. */
export function isOkStatus(status) {
  return status >= 200 && status < 300
}

/**
 * @param {unknown} value
 * @param {number} [limit]
 * @returns {string}
 */
export function truncate(value, limit = ERROR_MESSAGE_LIMIT) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized
}

/**
 * Build a `ProviderError` through one factory so the adapters do not depend on the exact
 * constructor signature (message vs. options) implemented by `@ds-hu/dsh-bvi-core`.
 *
 * @param {'missing-credential' | 'http' | 'timeout' | 'network' | 'parse' | 'unsupported'} code
 * @param {string} message
 * @param {number} [status]
 * @returns {ProviderError}
 */
export function providerError(code, message, status) {
  const error = new ProviderError(code, message, status === undefined ? {} : { status })
  if (status !== undefined && error.status === undefined) error.status = status
  return error
}

function scalarMessage(value) {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number') return String(value)
  if (!value || typeof value !== 'object') return undefined
  for (const key of ['message', 'msg', 'detail', 'error', 'description']) {
    const nested = scalarMessage(value[key])
    if (nested) return nested
  }
  return undefined
}

/**
 * Extract a readable message from the error bodies the 14 vendors document
 * (`{error:{message}}`, `{message}`, `{detail}`, `{code,message}`, plain text, ...).
 *
 * @param {unknown} body parsed JSON body, when any
 * @param {unknown} text raw response text
 * @param {string} [fallback]
 * @returns {string}
 */
export function errorMessageOf(body, text, fallback = 'request failed') {
  const candidates = [
    body && typeof body === 'object' ? body.error : undefined,
    body && typeof body === 'object' ? body.message : undefined,
    body && typeof body === 'object' ? body.msg : undefined,
    body && typeof body === 'object' ? body.detail : undefined,
  ]
  for (const candidate of candidates) {
    const message = scalarMessage(candidate)
    if (message) return truncate(message)
  }
  if (typeof text === 'string' && !text.trim().startsWith('<')) {
    const raw = truncate(text)
    if (raw) return raw
  }
  return fallback
}

/**
 * ProviderError for a non-2xx response captured by the core factory.
 *
 * @param {string} provider vendor id used in the message prefix
 * @param {{ status: number, body?: unknown, text?: string }} response
 * @param {string} [fallback]
 */
export function httpErrorFromResponse(provider, response, fallback) {
  return providerError('http', `${provider} ${response.status}: ${errorMessageOf(response.body, response.text, fallback)}`, response.status)
}

/** Empty-but-successful responses are reported as parse failures (acceptance test in the doc). */
export function emptyTranscriptError(provider) {
  return providerError('parse', `${provider}: empty transcript (the audio may be silence)`)
}

/**
 * @param {Headers | Record<string, string> | undefined} headers
 * @param {string} name lower-case header name
 * @returns {string | null}
 */
export function headerValue(headers, name) {
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(name)
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value ?? null
  }
  return null
}

/**
 * Strip trailing slashes so `${baseUrl(...)}/path` is stable for proxied endpoints.
 *
 * @param {unknown} value configured value
 * @param {string} fallback documented default
 * @returns {string}
 */
export function baseUrl(value, fallback) {
  return String(value || fallback).replace(/\/+$/, '')
}

/**
 * Build the `Authorization` header for a bearer-token vendor.
 *
 * Optional credentials (contract v0.2): an empty or missing key yields no header at all, so an
 * OpenAI-compatible self-hosted gateway receives a keyless request instead of `Bearer ` (which
 * some gateways reject as malformed). Vendors that require a key are still rejected earlier by
 * `readProviderSettings`, so a missing header here only happens for an optional field.
 *
 * @param {unknown} apiKey merged setting value (`undefined` when the field is unset)
 * @returns {Record<string, string>} headers to merge into the request envelope
 */
export function bearerHeaders(apiKey) {
  if (typeof apiKey !== 'string' || apiKey.trim() === '') return {}
  return { Authorization: `Bearer ${apiKey}` }
}

/**
 * JSON POST envelope. The body is stringified here so adapters never add a stray
 * `Content-Type` to a multipart request.
 *
 * @param {string} url
 * @param {unknown} payload
 * @param {Record<string, string>} [headers]
 */
export function postJsonRequest(url, payload, headers = {}) {
  return { url, init: { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) } }
}

/**
 * multipart POST envelope. The body is a `FormData`; the runtime must generate the
 * boundary itself, so callers must not pass a `Content-Type` header.
 *
 * @param {string} url
 * @param {FormData} form
 * @param {Record<string, string>} [headers]
 */
export function postFormRequest(url, form, headers = {}) {
  return { url, init: { method: 'POST', headers, body: form } }
}

/**
 * Merge the caller's cancellation signal with an internal timeout.
 *
 * @param {AbortSignal | undefined} signal
 * @param {number} timeoutMs
 * @returns {AbortSignal}
 */
export function timeoutSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/**
 * @param {string} provider
 * @param {unknown} error
 * @param {AbortSignal | undefined} signal
 */
function mapFetchError(provider, error, signal) {
  // A caller-initiated abort means "cancel", not "timeout": let it surface unchanged.
  if (signal?.aborted) return error
  if (error && typeof error === 'object' && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return providerError('timeout', `${provider}: request timed out`)
  }
  const message = error instanceof Error ? error.message : String(error)
  return providerError('network', `${provider}: ${message || 'network request failed'}`)
}

/**
 * fetch + JSON parse used by adapters that issue their own requests (Soniox).
 * Never throws on an HTTP status; maps transport failures to ProviderError and lets a
 * caller abort pass through.
 *
 * @param {string} url
 * @param {RequestInit} init
 * @param {{ provider: string, fetchImpl?: typeof fetch, signal?: AbortSignal, timeoutMs?: number }} options
 * @returns {Promise<{ status: number, headers: Headers, body: any, text: string }>}
 */
export async function requestJson(url, init, { provider, fetchImpl = fetch, signal, timeoutMs = 60_000 }) {
  let response
  try {
    response = await fetchImpl(url, { ...init, signal: timeoutSignal(signal, timeoutMs) })
  } catch (error) {
    throw mapFetchError(provider, error, signal)
  }
  const text = await response.text().catch(() => '')
  let body
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  return { status: response.status, headers: response.headers, body, text }
}
