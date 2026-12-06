/**
 * OpenAI — `POST {baseURL}/audio/transcriptions`, multipart.
 *
 * Documented in docs/research/cloud-providers.md §5. `baseURL` must stay configurable:
 * third-party OpenAI-compatible gateways expose the same endpoint. The default model is
 * `gpt-transcribe`: the older `gpt-4o-*-transcribe` aliases are deprecated upstream
 * (shutdown 2027-02-26), so copying the reference app's default would ship an expiring id.
 * The older chat/completions compatibility mode is out of scope.
 *
 * v0.2: this is also the OpenAI-compatible self-hosted entry. The API key is optional — an
 * empty/missing key makes `bearerHeaders` return `{}`, so the gateway receives no
 * `Authorization` header (see docs/CONTRACTS.md "OpenAI-compatible endpoints and optional
 * credentials"). `scripts/smoke-openai-compat.mjs` proves it end-to-end in CI.
 */
import { audioFile } from './_audio.js'
import { baseUrl, bearerHeaders, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postFormRequest } from './_http.js'
import { identityLanguageMapper } from './_language.js'

const DEFAULT_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_MODEL = 'gpt-transcribe'

/**
 * `gpt-transcribe` has no published full language table; this is the conservative list of
 * ISO-639-1 codes the family is documented to accept (`yue` included, marked unverified).
 */
const LANGUAGE_CODES = [
  'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms',
  'th', 'vi', 'tr', 'nl', 'pl', 'uk', 'cs', 'sv', 'da', 'fi', 'no', 'el', 'he', 'ro', 'hu',
]

export const mapLanguage = identityLanguageMapper('openai', LANGUAGE_CODES)

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: FormData } }}
 */
export function buildRequest({ settings, wav, language }) {
  const form = new FormData()
  form.set('model', settings.model || DEFAULT_MODEL)
  form.set('response_format', 'json')
  form.set('file', audioFile(wav))
  const mappedLanguage = mapLanguage(language)
  if (mappedLanguage !== undefined) form.set('language', mappedLanguage)
  if (settings.prompt) form.set('prompt', String(settings.prompt))
  return postFormRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/audio/transcriptions`, form, bearerHeaders(settings.apiKey))
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('openai', { status, body, text })
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('openai')
  return { text: transcript }
}
