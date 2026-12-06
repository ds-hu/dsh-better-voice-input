/**
 * Zhipu GLM (智谱) — `POST {baseURL}/api/paas/v4/audio/transcriptions`, multipart.
 *
 * Documented in docs/research/cloud-providers.md §14. Two vendor quirks drive this module:
 * `stream` must be explicitly `false` (otherwise the endpoint switches to SSE), and the
 * endpoint's 30 s per-request limit is the tightest of all 14 vendors, so longer recordings
 * are rejected locally with a readable message instead of being truncated or failing
 * remotely. Zhipu reports errors as HTTP 200 + `{ code, message }` as well as with non-2xx
 * statuses, so both are checked. The undocumented `temperature` field the reference app
 * sends is deliberately not sent.
 */
import { audioFile, ensureMaxDuration } from './_audio.js'
import { baseUrl, bearerHeaders, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postFormRequest, providerError } from './_http.js'

const DEFAULT_BASE_URL = 'https://open.bigmodel.cn'
const DEFAULT_MODEL = 'glm-asr-2512'
const MAX_AUDIO_SECONDS = 30

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: FormData } }}
 */
export function buildRequest({ settings, wav }) {
  ensureMaxDuration('zhipu', wav, MAX_AUDIO_SECONDS)
  const form = new FormData()
  form.set('model', settings.model || DEFAULT_MODEL)
  form.set('stream', 'false')
  form.set('file', audioFile(wav))
  if (settings.prompt) form.set('prompt', String(settings.prompt))
  return postFormRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/api/paas/v4/audio/transcriptions`, form, bearerHeaders(settings.apiKey))
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('zhipu', { status, body, text })
  if (body?.code !== undefined && body.code !== 0) {
    throw providerError('http', `zhipu ${body.code}: ${body?.message || 'request failed'}`, status)
  }
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('zhipu')
  return { text: transcript }
}

/** The endpoint has no language parameter; the model auto-detects (dialects included). */
export function mapLanguage() {
  return undefined
}
