/**
 * DashScope / 阿里云百炼 — `POST {baseURL}/api/v1/services/aigc/multimodal-generation/generation`.
 *
 * Documented in docs/research/cloud-providers.md §7. The request is JSON with the recording
 * embedded as a `data:audio/wav;base64,...` URI, `X-DashScope-SSE: disable` forces the
 * non-streaming JSON response (the family's default is SSE) and `parameters.format` /
 * `sample_rate` must match the canonical WAV. Only the 11 officially documented
 * `language_hints` are ever sent; for other advertised languages the hint is omitted and
 * the model auto-detects instead of receiving an invalid hint. The qwen3/Omni
 * OpenAI-compatible branch and filetrans are out of scope for v0.1.
 */
import { audioDataUri } from './_audio.js'
import {
  baseUrl,
  bearerHeaders,
  emptyTranscriptError,
  httpErrorFromResponse,
  isOkStatus,
  postJsonRequest,
} from './_http.js'

const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com'
const DEFAULT_MODEL = 'qwen-audio-3.1-asr-flash'

/** Official `language_hints` enum; codes outside it are left to auto detection. */
const LANGUAGE_HINTS = {
  zh: 'zh',
  en: 'en',
  ja: 'ja',
  de: 'de',
  ko: 'ko',
  ru: 'ru',
  fr: 'fr',
  pt: 'pt',
  ar: 'ar',
  it: 'it',
  es: 'es',
}

/**
 * @param {string | undefined} language
 * @returns {string | undefined} hint value, `undefined` when the hint must be omitted
 */
export function mapLanguage(language) {
  if (language === undefined || language === null || language === 'auto') return undefined
  return LANGUAGE_HINTS[language]
}

function isEnabled(value) {
  return value === true || value === 'true'
}

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: string } }}
 */
export function buildRequest({ settings, wav, language }) {
  const parameters = { format: 'wav', sample_rate: '16000' }
  const hint = mapLanguage(language)
  if (hint !== undefined) parameters.language_hints = [hint]
  // Both flags are only accepted by the 3.1 models; they default to off.
  if (isEnabled(settings.keepDialect)) parameters.keep_dialect = true
  if (isEnabled(settings.disfluencyRemoval)) parameters.disfluency_removal_enabled = true
  const payload = {
    model: settings.model || DEFAULT_MODEL,
    input: {
      messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: audioDataUri(wav) } }] }],
    },
    parameters,
  }
  return postJsonRequest(
    `${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/api/v1/services/aigc/multimodal-generation/generation`,
    payload,
    { ...bearerHeaders(settings.apiKey), 'X-DashScope-SSE': 'disable' },
  )
}

function extractTranscript(body) {
  const direct = body?.output?.text
  if (typeof direct === 'string') return direct.trim()
  // Some Omni-style models answer with a chat-shaped parts array instead of `output.text`.
  const content = body?.output?.choices?.[0]?.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part === 'string' ? part : String(part?.text ?? '')))
    .join('')
    .trim()
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('dashscope', { status, body, text })
  const transcript = extractTranscript(body)
  if (!transcript) throw emptyTranscriptError('dashscope')
  return { text: transcript }
}

