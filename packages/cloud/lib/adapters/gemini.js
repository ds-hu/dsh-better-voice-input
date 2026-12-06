/**
 * Google Gemini — `POST {baseURL}/models/{model}:generateContent`, JSON + inline base64.
 *
 * Documented in docs/research/cloud-providers.md §9. v0.1 uses the dedicated transcription
 * model (`gemini-3.5-transcribe`) with `generationConfig.audioTranscriptionConfig`, which
 * returns text under `parts[*].audioTranscription.text`; plain prompt-mode parts[].text is
 * still accepted as a fallback. The canonical WAV goes inline (`inlineData`), which keeps
 * the request below the inline body limit for ≤2 min recordings — the Files API branch is
 * deliberately out of scope. `languageCodes` takes BCP-47 and must be omitted for auto
 * detection (passing `auto` is rejected).
 */
import { audioBase64 } from './_audio.js'
import { baseUrl, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postJsonRequest } from './_http.js'
import { strictLanguageMapper } from './_language.js'

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'
const DEFAULT_MODEL = 'gemini-3.5-transcribe'
const DEFAULT_MODE = 'SMART'

/** BCP-47 language codes for the 85+ locales the transcription model accepts. */
const LANGUAGE_MAP = {
  zh: 'cmn-Hans-CN',
  yue: 'yue-Hant-HK',
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR',
  de: 'de-DE',
  fr: 'fr-FR',
  es: 'es-ES',
  pt: 'pt-BR',
  it: 'it-IT',
  ru: 'ru-RU',
  ar: 'ar-XA',
  hi: 'hi-IN',
  id: 'id-ID',
  ms: 'ms-MY',
  th: 'th-TH',
  vi: 'vi-VN',
  tr: 'tr-TR',
  nl: 'nl-NL',
  pl: 'pl-PL',
  uk: 'uk-UA',
  cs: 'cs-CZ',
  sv: 'sv-SE',
  da: 'da-DK',
  fi: 'fi-FI',
  no: 'nb-NO',
  el: 'el-GR',
  he: 'he-IL',
  ro: 'ro-RO',
  hu: 'hu-HU',
}

export const mapLanguage = strictLanguageMapper('gemini', LANGUAGE_MAP)

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: string } }}
 */
export function buildRequest({ settings, wav, language }) {
  const model = String(settings.model || DEFAULT_MODEL).replace(/^models\//, '')
  const audioTranscriptionConfig = { mode: settings.mode === 'VERBATIM' ? 'VERBATIM' : DEFAULT_MODE }
  const mappedLanguage = mapLanguage(language)
  if (mappedLanguage !== undefined) audioTranscriptionConfig.languageCodes = [mappedLanguage]
  const payload = {
    contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: audioBase64(wav) } }] }],
    generationConfig: { audioTranscriptionConfig },
  }
  return postJsonRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/models/${model}:generateContent`, payload, {
    'x-goog-api-key': settings.apiKey,
  })
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('gemini', { status, body, text })
  const parts = body?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) throw emptyTranscriptError('gemini')
  const transcript = parts
    .map((part) => String(part?.audioTranscription?.text ?? part?.text ?? ''))
    .join('')
    .trim()
  if (!transcript) throw emptyTranscriptError('gemini')
  return { text: transcript }
}
