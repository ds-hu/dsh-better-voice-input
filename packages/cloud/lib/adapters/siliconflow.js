/**
 * SiliconFlow (硅基流动) — `POST {baseURL}/audio/transcriptions`, multipart.
 *
 * Documented in docs/research/cloud-providers.md §2. The transcription endpoint accepts
 * only `model` + `file`; there is no language parameter, so the selected language is a
 * UX preference only and the model auto-detects (that is why `info.languages` still lists
 * `auto`). The separate multimodal/chat path for Omni models is out of scope for v0.1.
 */
import { audioFile } from './_audio.js'
import { bearerHeaders, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postFormRequest, baseUrl } from './_http.js'

const DEFAULT_BASE_URL = 'https://api.siliconflow.cn/v1'
const DEFAULT_MODEL = 'FunAudioLLM/SenseVoiceSmall'

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: FormData } }}
 */
export function buildRequest({ settings, wav }) {
  const form = new FormData()
  form.set('model', settings.model || DEFAULT_MODEL)
  form.set('file', audioFile(wav))
  return postFormRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/audio/transcriptions`, form, bearerHeaders(settings.apiKey))
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('siliconflow', { status, body, text })
  const transcript = String(body?.text ?? '').trim()
  if (!transcript) throw emptyTranscriptError('siliconflow')
  return { text: transcript }
}

/** The endpoint has no language field; the model auto-detects and the selection is UX-only. */
export function mapLanguage() {
  return undefined
}
