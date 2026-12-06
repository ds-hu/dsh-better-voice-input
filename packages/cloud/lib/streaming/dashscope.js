/**
 * DashScope / 阿里云百炼 realtime speech recognition — `wss://{host}/api-ws/v1/realtime`.
 *
 * The batch adapter speaks `multimodal-generation`; this module speaks the Qwen-ASR-Realtime
 * session protocol. The reference app drives it through the Alibaba SDK, so the wire format comes
 * from the published docs:
 * https://platform.qianwenai.com/docs/api-reference/speech-recognition/qwen-asr-realtime/websocket-api
 *
 * The relay is push-to-talk and wants live text, so the session runs in VAD mode (the docs'
 * default): the server endpoints the audio itself and keeps sending high-frequency
 * `…transcription.text` previews while the user still holds the button. A take may span several
 * server-detected utterances, each ending in a `…transcription.completed`; those transcripts are
 * appended to the take's accumulated text (the reference app's `appendSentence`,
 * DashscopeStreamAsrEngine.kt:466-477) and the final text is delivered on `session.finished`.
 * One session = one `session.update`, 16 kHz base64 PCM16LE appends, then `session.finish`
 * (VAD mode needs no commit: the server flushes the current utterance after it).
 * Docs: websocket-api "VAD 模式（默认）", `…/client-events`, `…/server-events`.
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/dashscope
 */
import { ProviderError } from '@ds-hu/dsh-bvi-core'

import { bytesToBase64, parseJsonObject, protocolError, vendorFailure } from './pcm.js'

const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com'
const DEFAULT_STREAM_MODEL = 'qwen3-asr-flash-realtime'
const REALTIME_PATH = '/api-ws/v1/realtime'

/** `input_audio_transcription.language` values the realtime model accepts. */
const REALTIME_LANGUAGES = new Set([
  'zh', 'yue', 'en', 'ja', 'de', 'ko', 'ru', 'fr', 'pt', 'ar', 'it', 'es', 'hi', 'id', 'th',
  'tr', 'uk', 'vi', 'cs', 'da', 'fil', 'fi', 'is', 'ms', 'no', 'pl', 'sv',
])

/**
 * @param {unknown} value - configured setting.
 * @returns {string} trimmed string, or '' when unset.
 */
function valueOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * The catalog advertises more languages than the realtime channel accepts (`nl`, `el`, `he`,
 * `ro`, `hu` are batch-only); those fall back to server-side language detection instead of
 * sending a value the model would reject.
 * @param {string | undefined} language - unified catalog code.
 * @returns {string | undefined} hint to send, `undefined` for auto detection.
 */
function mapLanguage(language) {
  if (typeof language !== 'string' || language === '' || language === 'auto') return undefined
  return REALTIME_LANGUAGES.has(language) ? language : undefined
}

/**
 * @param {unknown} baseURL - configured base URL.
 * @returns {string} the realtime websocket endpoint (host kept, path fixed by the vendor).
 * @throws {ProviderError} when the configured URL is not http(s).
 */
function websocketUrl(baseURL) {
  let base
  try {
    base = new URL(valueOf(baseURL) || DEFAULT_BASE_URL)
  } catch {
    throw new ProviderError('unsupported', 'dashscope: baseURL is not a valid URL')
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new ProviderError('unsupported', 'dashscope: baseURL must be an http(s) URL')
  }
  return `${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}${REALTIME_PATH}`
}

/**
 * @param {string | Uint8Array} data - one websocket frame.
 * @returns {string} the frame as text; the server sends JSON text frames, binary is tolerated.
 */
function frameText(data) {
  return typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
}

/**
 * @param {unknown} error - `error` object of a `failed`/`error` event.
 * @returns {ProviderError} vendor failure, `http` like the batch path.
 */
function failureFrom(error) {
  const detail = typeof error?.message === 'string' && error.message !== '' ? error.message : 'realtime session failed'
  const code = error?.code
  return vendorFailure('dashscope', code, code === undefined ? detail : `${code}: ${detail}`)
}

/**
 * Join one completed utterance onto the take's accumulated text, like the reference app's
 * `appendSentence`: trim both sides and add an ASCII space only at an ASCII-word seam, so Chinese
 * fragments concatenate directly while English sentences stay readable
 * (DashscopeStreamAsrEngine.kt:466-477).
 * @param {string} existing - transcript accumulated so far.
 * @param {string} sentence - newly completed utterance.
 * @returns {string} the joined transcript.
 */
function appendSentence(existing, sentence) {
  const next = sentence.trim()
  if (next === '') return existing
  const current = existing.trim()
  if (current === '') return next
  const needsSpace = /[A-Za-z0-9]$/u.test(current) && /^[A-Za-z0-9]/u.test(next)
  return needsSpace ? `${current} ${next}` : current + next
}

/**
 * Build the protocol for one live take.
 * @param {{ settings: Record<string, string>, language: string, sampleRate: number, emit: import('./session.js').CloudStreamEmit }} context - session facts.
 * @returns {import('./session.js').CloudStreamProtocol} the wire protocol.
 */
export function createStreamSession({ settings, language, sampleRate, emit }) {
  const url = `${websocketUrl(settings.baseURL)}?model=${encodeURIComponent(valueOf(settings.streamModel) || DEFAULT_STREAM_MODEL)}`
  const headers = {
    Authorization: `Bearer ${valueOf(settings.apiKey)}`,
    'OpenAI-Beta': 'realtime=v1',
  }
  const languageHint = mapLanguage(language)
  // Server event ids are unique per connection; the docs mark them required for client frames.
  let eventId = 0
  /** Completed utterances of this take, joined until `session.finished` delivers the final. */
  let accumulated = ''
  /** Whether the terminal transcript (or failure) was already delivered. */
  let settled = false
  /** @type {Map<string, string>} per-item previews for the OpenAI-style `.delta` variant. */
  const deltas = new Map()

  /**
   * @param {string} type - client event type.
   * @param {Record<string, unknown>} [payload] - event body without `type`/`event_id`.
   * @returns {void}
   */
  function send(type, payload = {}) {
    eventId += 1
    emit.send(JSON.stringify({ event_id: `event_${eventId}`, type, ...payload }))
  }

  /**
   * Handle one parsed server event.
   * @param {Record<string, any>} event - server event.
   * @returns {void}
   */
  function handleEvent(event) {
    // `session.finished` / a failure settled the take: later previews must not revive it.
    if (settled) return
    switch (event.type) {
      case 'conversation.item.input_audio_transcription.text': {
        // VAD endpointing emits these while the user is still speaking; `text` is the confirmed
        // prefix of the current utterance and `stash` the draft after it. The event only describes
        // the current utterance, so prefix the take's completed utterances to keep the live line
        // cumulative across utterance boundaries.
        const text = typeof event.text === 'string' ? event.text : ''
        const stash = typeof event.stash === 'string' ? event.stash : ''
        const preview = accumulated + text + stash
        if (preview !== '') emit.partial(preview)
        return
      }
      case 'conversation.item.input_audio_transcription.delta': {
        // OpenAI-style flavour of the same preview: per-item incremental deltas instead of
        // `text` + `stash`.
        const item = typeof event.item_id === 'string' ? event.item_id : ''
        const preview = (deltas.get(item) ?? '') + (typeof event.delta === 'string' ? event.delta : '')
        deltas.set(item, preview)
        if (preview !== '') emit.partial(preview)
        return
      }
      case 'conversation.item.input_audio_transcription.completed': {
        // One utterance of a multi-utterance take ended: keep it and let the preview show the
        // take so far. The final itself waits for `session.finished`.
        accumulated = appendSentence(accumulated, typeof event.transcript === 'string' ? event.transcript : '')
        emit.partial(accumulated)
        return
      }
      case 'conversation.item.input_audio_transcription.failed':
      case 'error':
        settled = true
        emit.fail(failureFrom(event.error))
        return
      case 'session.finished':
        // Terminal signal: the server flushed the last utterance after our `session.finish`.
        settled = true
        emit.final(accumulated)
        return
      default:
        // `session.created`/`session.updated`, `input_audio_buffer.*` and the VAD
        // speech_started/stopped markers carry no transcript.
        return
    }
  }

  return {
    url: () => url,
    headers: () => headers,

    open() {
      /** @type {Record<string, unknown>} */
      const session = {
        modalities: ['text'],
        input_audio_format: 'pcm',
        sample_rate: sampleRate,
        // VAD mode (docs default): the server endpoints utterances and streams previews, so one
        // held take may contain several `…transcription.completed` events.
        turn_detection: { type: 'server_vad', threshold: 0.2, silence_duration_ms: 400 },
      }
      // Omit the object entirely for "auto" so the model detects the language itself.
      if (languageHint !== undefined) session.input_audio_transcription = { language: languageHint }
      send('session.update', { session })
    },

    push(pcm) {
      send('input_audio_buffer.append', { audio: bytesToBase64(pcm) })
    },

    finish() {
      // VAD mode: the server flushes the current utterance itself, so only the session has to end.
      send('session.finish')
    },

    message(data) {
      const event = parseJsonObject(frameText(data))
      if (event === undefined) throw protocolError('dashscope', 'server frame is not a JSON object')
      handleEvent(event)
    },
  }
}
