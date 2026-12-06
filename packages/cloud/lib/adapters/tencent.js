/**
 * Tencent Cloud (腾讯云) — flash recognition (录音文件识别极速版).
 *
 * Documented in docs/research/cloud-providers.md §11. This is the one vendor that needs a
 * hand-written signature and a raw body instead of multipart/JSON:
 *
 * `POST https://asr.cloud.tencent.com/asr/flash/v1/{appid}?{sorted query}` with the raw WAV
 * bytes as body, `Authorization: Base64(HMAC-SHA1(secretKey, "POST" + host + path + "?" + query))`.
 * The query must be signed and sent in exactly the same dictionary order and URL encoding,
 * so `buildSortedQuery()` is the single source for both.
 *
 * Tencent has no real "auto" engine: `auto` maps to the configured default engine
 * (`16k_zh`, the most stable one and what the reference implementation defaults to; the
 * account must have the chosen engine enabled, which is a billing concern, not a protocol
 * one). Business errors arrive as HTTP 200 with a non-zero `code` in the body.
 */
import { createHmac } from 'node:crypto'

import { baseUrl, emptyTranscriptError, httpErrorFromResponse, isOkStatus, providerError } from './_http.js'

const DEFAULT_BASE_URL = 'https://asr.cloud.tencent.com'
const DEFAULT_ENGINE = '16k_zh'
const ENGINE_BY_LANGUAGE = {
  zh: '16k_zh',
  yue: '16k_yue',
  en: '16k_en',
  ja: '16k_ja',
  ko: '16k_ko',
  th: '16k_th',
  id: '16k_id',
  vi: '16k_vi',
  ms: '16k_ms',
  fil: '16k_fil',
  pt: '16k_pt',
  tr: '16k_tr',
  ar: '16k_ar',
  es: '16k_es',
  hi: '16k_hi',
  fr: '16k_fr',
  de: '16k_de',
}

/**
 * @param {string | undefined} language unified code
 * @returns {string | undefined} engine type, `undefined` for `auto` (caller uses the default)
 */
export function mapLanguage(language) {
  if (language === undefined || language === null || language === 'auto') return undefined
  const engine = ENGINE_BY_LANGUAGE[language]
  if (engine === undefined) throw providerError('unsupported', `tencent: does not support language "${language}"`)
  return engine
}

/**
 * The signature covers the query in dictionary order, so the URL must be built from this
 * exact string as well.
 *
 * @param {Record<string, string>} params
 * @returns {string}
 */
export function buildSortedQuery(params) {
  return Object.keys(params)
    .sort()
    .map((key) => `${key}=${encodeURIComponent(params[key])}`)
    .join('&')
}

/**
 * @param {{ secretKey: string, host: string, path: string, sortedQuery: string, method?: string }} input
 * @returns {string} base64 HMAC-SHA1 request signature
 */
export function createSignature({ secretKey, host, path, sortedQuery, method = 'POST' }) {
  return createHmac('sha1', secretKey).update(`${method}${host}${path}?${sortedQuery}`).digest('base64')
}

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: Uint8Array } }}
 */
export function buildRequest({ settings, wav, language }) {
  const origin = baseUrl(settings.baseURL, DEFAULT_BASE_URL)
  const { host } = new URL(origin)
  const path = `/asr/flash/v1/${encodeURIComponent(settings.appId)}`
  const params = {
    engine_type: mapLanguage(language) || settings.engineType || DEFAULT_ENGINE,
    secretid: settings.secretId,
    timestamp: String(Math.floor(Date.now() / 1000)),
    voice_format: 'wav',
  }
  const sortedQuery = buildSortedQuery(params)
  const signature = createSignature({ secretKey: settings.secretKey, host, path, sortedQuery })
  return {
    url: `${origin}${path}?${sortedQuery}`,
    init: {
      method: 'POST',
      headers: { Authorization: signature, 'Content-Type': 'application/octet-stream' },
      body: wav,
    },
  }
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('tencent', { status, body, text })
  if (body?.code !== 0) throw providerError('http', `tencent ${body?.code ?? status}: ${body?.message || 'request failed'}`, status)
  const transcript = (Array.isArray(body?.flash_result) ? body.flash_result : [])
    .map((channel) => String(channel?.text ?? '').trim())
    .filter(Boolean)
    .join('\n')
  if (!transcript) throw emptyTranscriptError('tencent')
  return { text: transcript }
}
