/**
 * OpenRouter — `POST {baseURL}/v1/audio/transcriptions`, JSON + raw base64.
 *
 * Documented in docs/research/cloud-providers.md §6. The JSON mode expects
 * `input_audio.data` to be **raw base64** (a data URI is rejected) plus a required
 * `input_audio.format`; `language` is omitted for automatic detection. Model slugs are
 * vendor-prefixed and change with the catalog, so the model stays user-editable.
 */
import { audioBase64 } from './_audio.js'
import { baseUrl, bearerHeaders, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postJsonRequest } from './_http.js'
import { identityLanguageMapper } from './_language.js'

const DEFAULT_BASE_URL = 'https://openrouter.ai/api'
const DEFAULT_MODEL = 'qwen/qwen3-asr-1.7b'

/** Language support comes from the selected model; the default model subset is conservative. */
const LANGUAGE_CODES = ['zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar']

export const mapLanguage = identityLanguageMapper('openrouter', LANGUAGE_CODES)

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: string } }}
 */
export function buildRequest({ settings, wav, language }) {
  const payload = {
    model: settings.model || DEFAULT_MODEL,
    input_audio: { data: audioBase64(wav), format: 'wav' },
  }
  const mappedLanguage = mapLanguage(language)
  if (mappedLanguage !== undefined) payload.language = mappedLanguage
  return postJsonRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/v1/audio/transcriptions`, payload, bearerHeaders(settings.apiKey))
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('openrouter', { status, body, text })
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('openrouter')
  return { text: transcript }
}
