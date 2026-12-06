/**
 * Xiaomi MiMo (小米) — `POST {baseURL}/chat/completions`, JSON + data URI.
 *
 * Documented in docs/research/cloud-providers.md §10. The ASR model is used through the
 * chat endpoint with an `input_audio` part whose `data` is a `data:audio/wav;base64,...`
 * URI, and `asr_options.language` lives at the top level of the body. Only `auto`, `zh`
 * and `en` are accepted there: other languages must not be invented (the model still
 * auto-detects dialects in `auto` mode), so the adapter falls back to `auto` defensively.
 * The audio-understanding model (`mimo-v2.5`) is not an ASR model and is out of scope.
 */
import { audioDataUri } from './_audio.js'
import { baseUrl, emptyTranscriptError, httpErrorFromResponse, isOkStatus, postJsonRequest } from './_http.js'

const DEFAULT_BASE_URL = 'https://api.xiaomimimo.com/v1'
const DEFAULT_MODEL = 'mimo-v2.5-asr'

/**
 * @param {string | undefined} language
 * @returns {'auto' | 'zh' | 'en'} the only three values `asr_options.language` accepts
 */
export function mapLanguage(language) {
  return language === 'zh' || language === 'en' ? language : 'auto'
}

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string }} input
 * @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: string } }}
 */
export function buildRequest({ settings, wav, language }) {
  const payload = {
    model: settings.model || DEFAULT_MODEL,
    messages: [
      {
        role: 'user',
        content: [{ type: 'input_audio', input_audio: { data: audioDataUri(wav) } }],
      },
    ],
    asr_options: { language: mapLanguage(language) },
  }
  return postJsonRequest(`${baseUrl(settings.baseURL, DEFAULT_BASE_URL)}/chat/completions`, payload, { 'api-key': settings.apiKey })
}

/**
 * @param {{ status: number, body: any, text: string }} response
 * @returns {{ text: string }}
 */
export function parseResponse({ status, body, text }) {
  if (!isOkStatus(status)) throw httpErrorFromResponse('mimo', { status, body, text })
  const content = body?.choices?.[0]?.message?.content
  const transcript = typeof content === 'string' ? content.trim() : ''
  if (!transcript) throw emptyTranscriptError('mimo')
  return { text: transcript }
}
