/**
 * DeepSeek — `POST {baseURL}/v1/tools/asr`, multipart, only a `file` field.
 *
 * Documented in docs/research/cloud-providers.md §8. The endpoint has no model or language
 * parameter (auto detection only), but enforces the tightest limits of all seven
 * multipart vendors: 8 MiB / 120 s. The service layer already caps recordings at 120 s;
 * the byte cap is checked before uploading so the user gets a readable message instead of
 * a 413. Note the path: `/v1/tools/asr`, not the OpenAI-style `/audio/transcriptions`.
 */
import { audioFile, ensureMaxBytes, ensureMaxDuration } from './_audio.js'
import { baseUrl, bearerHeaders, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postFormRequest } from './_http.js'

const DEFAULT_BASE_URL = 'https://api.deepseek.com'
const MAX_AUDIO_BYTES = 8 * 1024 * 1024
const MAX_AUDIO_SECONDS = 120

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: FormData } }}
 */
export function buildRequest({ settings, wav }) {
  ensureMaxBytes('deepseek', wav, MAX_AUDIO_BYTES)
  ensureMaxDuration('deepseek', wav, MAX_AUDIO_SECONDS)
  const form = new FormData()
  form.set('file', audioFile(wav))
  return postFormRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/v1/tools/asr`, form, bearerHeaders(settings.apiKey))
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('deepseek', { status, body, text })
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('deepseek')
  return { text: transcript }
}

/** No language parameter exists; the backend detects the language itself. */
export function mapLanguage() {
  return undefined
}
