/**
 * Cohere — `POST {baseURL}/v2/audio/transcriptions`, multipart.
 *
 * Documented in docs/research/cloud-providers.md §15. Cohere is the only vendor without
 * automatic language detection: `language` is a **required** field, which is why its
 * `info.languages` list must not contain `auto`. The official registry validates the user's
 * selection against that list, so `transcribe` normally receives a real code; if it still
 * arrives with `auto` (e.g. stale selection after switching providers) the adapter falls
 * back to `defaultLanguage` (`zh` unless configured) and reports any other unsupported code
 * with a readable error. The specialized Arabic model is a separate model id; v0.1 always
 * uses the configured/general model because the language list is served from one static
 * catalog shared by both variants.
 */
import { audioFile } from './_audio.js'
import { baseUrl, bearerHeaders, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postFormRequest, providerError } from './_http.js'
import { identityLanguageMapper } from './_language.js'

const DEFAULT_BASE_URL = 'https://api.cohere.com'
const DEFAULT_MODEL = 'cohere-transcribe-03-2026'
const DEFAULT_LANGUAGE = 'zh'

/** The 14 languages of the general transcription model, the configured default first. */
const LANGUAGE_CODES = ['zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ar', 'el', 'nl', 'pl', 'vi']

const mapConfiguredLanguage = identityLanguageMapper('cohere', LANGUAGE_CODES)

/**
 * @param {string | undefined} language unified code; `auto` is not supported by this vendor
 * @returns {string | undefined} ISO-639-1 code, `undefined` for `auto`
 */
export function mapLanguage(language) {
  if (language === undefined || language === null || language === 'auto') return undefined
  return mapConfiguredLanguage(language)
}

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: FormData } }}
 */
export function buildRequest({ settings, wav, language }) {
  // `auto` can only come from a stale selection: Cohere has no detection, so a concrete
  // language must be sent regardless (the official UI default for this provider is zh).
  const selected = language === 'auto' || language === undefined
    ? String(settings.defaultLanguage || DEFAULT_LANGUAGE)
    : language
  const mapped = mapConfiguredLanguage(selected)
  if (mapped === undefined) {
    throw providerError('unsupported', `cohere: does not support language "${selected}" (supported: ${LANGUAGE_CODES.join(', ')})`)
  }
  const form = new FormData()
  form.set('model', settings.model || DEFAULT_MODEL)
  form.set('language', mapped)
  form.set('file', audioFile(wav))
  return postFormRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/v2/audio/transcriptions`, form, bearerHeaders(settings.apiKey))
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('cohere', { status, body, text })
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('cohere')
  return { text: transcript }
}
