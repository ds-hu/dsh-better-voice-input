/**
 * StepAudio / 阶跃星辰 — synchronous `POST {baseURL}/audio/transcriptions`, multipart.
 *
 * Documented in docs/research/cloud-providers.md §13. v0.1 uses the synchronous endpoint:
 * `response_format` is required and must be `json`, the file is the canonical WAV and no
 * language parameter exists (the model detects Chinese/English itself; the SSE endpoint is
 * the only one with a `language` field and is out of scope for v0.1).
 */
import { audioFile } from './_audio.js'
import { baseUrl, bearerHeaders, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postFormRequest } from './_http.js'

const DEFAULT_BASE_URL = 'https://api.stepfun.com/v1'
const DEFAULT_MODEL = 'stepaudio-2.5-asr'

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: FormData } }}
 */
export function buildRequest({ settings, wav }) {
  const form = new FormData()
  form.set('model', settings.model || DEFAULT_MODEL)
  form.set('response_format', 'json')
  form.set('file', audioFile(wav))
  return postFormRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/audio/transcriptions`, form, bearerHeaders(settings.apiKey))
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('stepaudio', { status, body, text })
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('stepaudio')
  return { text: transcript }
}

/** The synchronous endpoint has no language field; the model auto-detects. */
export function mapLanguage() {
  return undefined
}
