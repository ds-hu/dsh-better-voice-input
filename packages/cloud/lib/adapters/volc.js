/**
 * Volcengine (火山引擎) — flash recognition, `POST /api/v3/auc/bigmodel/recognize/flash`, JSON.
 *
 * Documented in docs/research/cloud-providers.md §3. Only the single-request "flash" (极速版)
 * endpoint is used, which avoids the standard version's submit/query polling.
 *
 * Two console generations coexist and must not be mixed: the new console sends
 * `X-Api-Key`, the legacy one sends `X-Api-App-Key` + `X-Api-Access-Key`. Business status
 * is carried in the `X-Api-Status-Code` response header (HTTP 200 is not success) and
 * `20000003` means "silence", which must read as an empty transcript instead of an error.
 */
import { randomUUID } from 'node:crypto'

import { audioBase64 } from './_audio.js'
import { baseUrl, emptyTranscriptError, headerValue, httpErrorFromResponse, isOkStatus, postJsonRequest, providerError } from './_http.js'
import { strictLanguageMapper } from './_language.js'

const DEFAULT_BASE_URL = 'https://openspeech.bytedance.com'
const DEFAULT_RESOURCE_ID = 'volc.bigasr.auc_turbo'
/** Fixed by the vendor; the resource version is selected through `X-Api-Resource-Id`. */
const MODEL_NAME = 'bigmodel'
const STATUS_OK = '20000000'
const STATUS_SILENCE = '20000003'

/** Official `audio.language` enum, mapped from the unified codes (doc §3.1/§16). */
const LANGUAGE_MAP = {
  zh: 'zh-CN',
  yue: 'yue-CN',
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR',
  de: 'de-DE',
  fr: 'fr-FR',
  es: 'es-MX',
  pt: 'pt-BR',
  id: 'id-ID',
  ms: 'ms-MY',
  th: 'th-TH',
  ar: 'ar-SA',
  fil: 'fil-PH',
  it: 'it-IT',
  ru: 'ru-RU',
  tr: 'tr-TR',
  vi: 'vi-VN',
}

export const mapLanguage = strictLanguageMapper('volc', LANGUAGE_MAP)

/**
 * New console (API key) and legacy console (App Key + Access Key) are mutually exclusive.
 *
 * @param {Record<string, any>} settings
 * @returns {Record<string, string>}
 */
function authHeaders(settings) {
  if (settings.apiKey) return { 'X-Api-Key': settings.apiKey }
  if (settings.appKey && settings.accessKey) {
    return { 'X-Api-App-Key': settings.appKey, 'X-Api-Access-Key': settings.accessKey }
  }
  throw providerError('missing-credential', 'volc: set an API key, or the legacy App Key and Access Key pair')
}

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: string } }}
 */
export function buildRequest({ settings, wav, language }) {
  const mappedLanguage = mapLanguage(language)
  const audio = {
    data: audioBase64(wav),
    format: 'wav',
    rate: 16000,
    bits: 16,
    channel: 1,
  }
  const request = { model_name: MODEL_NAME, enable_itn: true, enable_punc: true }
  if (mappedLanguage === undefined) {
    // No explicit language: ask for the full 25-language auto detection instead of the
    // default zh/en/dialect detection. `enable_auto_lang` and `audio.language` are exclusive.
    request.enable_auto_lang = true
  } else {
    audio.language = mappedLanguage
  }
  return postJsonRequest(
    `${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/api/v3/auc/bigmodel/recognize/flash`,
    { user: { uid: settings.uid || 'bvi' }, audio, request },
    {
      ...authHeaders(settings),
      'X-Api-Resource-Id': settings.resourceId || DEFAULT_RESOURCE_ID,
      // Must be unique per request (the server may use it for idempotency).
      'X-Api-Request-Id': randomUUID(),
      'X-Api-Sequence': '-1',
    },
  )
}

/**
 * @param {{ status: number, headers?: Headers, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, headers, body, text }) {
  const businessStatus = headerValue(headers, 'x-api-status-code')
  const businessMessage = headerValue(headers, 'x-api-message') || 'request failed'
  if (!isOkStatus(status)) throw httpErrorFromResponse('volc', { status, body, text }, businessMessage)
  if (businessStatus === STATUS_SILENCE) return { text: '' }
  if (businessStatus !== STATUS_OK) throw providerError('http', `volc ${businessStatus ?? status}: ${businessMessage}`, status)
  const transcript = String(body?.result?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('volc')
  return { text: transcript }
}
