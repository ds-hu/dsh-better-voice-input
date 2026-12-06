/**
 * ElevenLabs — `POST {baseURL}/v1/speech-to-text`, multipart (`xi-api-key` auth).
 *
 * Documented in docs/research/cloud-providers.md §4. `language_code` must be omitted for
 * automatic detection (`auto` is not a valid code), `model_id` is required and the file is
 * uploaded as the canonical WAV. `tag_audio_events` is disabled by default: v0.1 wants the
 * transcript only, not "[laughter]" style annotations.
 */
import { audioFile } from './_audio.js'
import { baseUrl, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postFormRequest } from './_http.js'
import { identityLanguageMapper } from './_language.js'

const DEFAULT_BASE_URL = 'https://api.elevenlabs.io'
const DEFAULT_MODEL = 'scribe_v3'

/** Scribe v3 documents 90+ languages; the list stays with codes accepted by the API. */
const LANGUAGE_CODES = [
  'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'ru', 'it', 'ar', 'hi', 'id', 'ms',
  'nl', 'pl', 'tr', 'vi', 'th', 'uk', 'cs', 'da', 'fi', 'no', 'sv', 'el', 'he', 'ro', 'hu',
]

export const mapLanguage = identityLanguageMapper('elevenlabs', LANGUAGE_CODES)

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: FormData } }}
 */
export function buildRequest({ settings, wav, language }) {
  const form = new FormData()
  form.set('model_id', settings.model || DEFAULT_MODEL)
  form.set('file', audioFile(wav))
  form.set('tag_audio_events', settings.tagAudioEvents === true || settings.tagAudioEvents === 'true' ? 'true' : 'false')
  form.set('num_speakers', String(settings.numSpeakers || 1))
  const mappedLanguage = mapLanguage(language)
  if (mappedLanguage !== undefined) form.set('language_code', mappedLanguage)
  return postFormRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/v1/speech-to-text`, form, { 'xi-api-key': settings.apiKey })
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('elevenlabs', { status, body, text })
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('elevenlabs')
  return { text: transcript }
}
