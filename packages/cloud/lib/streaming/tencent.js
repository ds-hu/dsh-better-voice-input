/**
 * Tencent Cloud (腾讯云) realtime speech recognition — `wss://{host}/asr/v2/{appId}?{signed query}`.
 *
 * Ported from the reference app's `TencentStreamAsrEngine.kt` (`buildWsUrl` at lines 230-261,
 * result handling at 303-317 and 336-376). The handshake is a GET whose query is HMAC-SHA1 signed
 * with the SecretKey (doc https://cloud.tencent.com/document/product/1093/48982#signature): the
 * signing string is `<host>/asr/v2/<appId>?<sorted query>` without scheme or method. After the
 * upgrade the client streams raw PCM16LE binary frames and closes with a JSON `{"type": "end"}`
 * text frame. Server frames are JSON `{code, message, result:{slice_type, voice_text_str}, final}`
 * where `slice_type` 1 is a still-changing segment, 2 a committed segment and `final: 1` the end
 * of the audio stream.
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/tencent
 */
import { randomUUID } from 'node:crypto'

import { ProviderError } from '@ds-hu/dsh-bvi-core'

import { buildSortedQuery, createSignature, mapLanguage } from '../adapters/tencent.js'
import { asJsonObject, parseJsonObject, protocolError, vendorFailure } from './pcm.js'

const DEFAULT_BASE_URL = 'https://asr.cloud.tencent.com'
const DEFAULT_ENGINE = '16k_zh'
const REALTIME_PATH = '/asr/v2'
/** 1 = PCM; the relay always sends 16 kHz PCM16LE mono, so VAD stays on. */
const VOICE_FORMAT_PCM = '1'
const NEED_VAD = '1'
const SIGNATURE_TTL_SECONDS = 86_400
/** The documented end-of-audio text frame (reference TencentStreamAsrEngine.kt:464). */
const END_FRAME = '{"type": "end"}'

/**
 * @param {unknown} value - configured setting.
 * @returns {string} trimmed string, or '' when unset.
 */
function valueOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * @param {unknown} baseURL - configured base URL.
 * @returns {{ origin: string, host: string }} websocket origin and the host used in the signature.
 * @throws {ProviderError} when the configured URL is not http(s).
 */
function websocketEndpoint(baseURL) {
  let base
  try {
    base = new URL(valueOf(baseURL) || DEFAULT_BASE_URL)
  } catch {
    throw new ProviderError('unsupported', 'tencent: baseURL is not a valid URL')
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new ProviderError('unsupported', 'tencent: baseURL must be an http(s) URL')
  }
  return { origin: `${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}`, host: base.host }
}

/**
 * Build the protocol for one live take.
 * @param {{ settings: Record<string, string>, language: string, sampleRate: number, emit: import('./session.js').CloudStreamEmit }} context - session facts.
 * @returns {import('./session.js').CloudStreamProtocol} the wire protocol.
 */
export function createStreamSession({ settings, language, emit }) {
  const { origin, host } = websocketEndpoint(settings.baseURL)
  const appId = valueOf(settings.appId)
  const path = `${REALTIME_PATH}/${encodeURIComponent(appId)}`
  const timestamp = Math.floor(Date.now() / 1000)
  // Connection facts are fixed here, so url() hands the session one signed handshake and the
  // signature can be verified from the URL alone.
  const params = {
    engine_model_type: mapLanguage(language) || valueOf(settings.engineType) || DEFAULT_ENGINE,
    expired: String(timestamp + SIGNATURE_TTL_SECONDS),
    needvad: NEED_VAD,
    nonce: String(1_000_000 + Math.floor(Math.random() * 9_000_000)),
    secretid: valueOf(settings.secretId),
    timestamp: String(timestamp),
    voice_format: VOICE_FORMAT_PCM,
    // A fresh id is required per connection; dashes are stripped like the reference.
    voice_id: randomUUID().replace(/-/gu, ''),
  }
  const sortedQuery = buildSortedQuery(params)
  // The realtime handshake has no HTTP-method prefix in its signing string.
  const signature = createSignature({ secretKey: valueOf(settings.secretKey), host, path, sortedQuery, method: '' })
  const url = `${origin}${path}?${sortedQuery}&signature=${encodeURIComponent(signature)}`

  /** Committed segments (`slice_type` 2) in arrival order. */
  let accumulated = ''
  let finished = false

  /**
   * @param {string} text - one JSON server frame.
   * @returns {void}
   */
  function handleFrame(text) {
    const event = parseJsonObject(text)
    if (event === undefined) throw protocolError('tencent', 'server frame is not a JSON object')
    if (finished) return
    const code = Number(event.code ?? 0)
    if (code !== 0) {
      emit.fail(vendorFailure('tencent', code, valueOf(event.message)))
      return
    }
    const result = asJsonObject(event.result)
    const segment = typeof result?.voice_text_str === 'string' ? result.voice_text_str : ''
    switch (result?.slice_type) {
      case 1:
        // Interim result: the segment text is cumulative for the current sentence only.
        if (segment !== '') emit.partial(accumulated + segment)
        break
      case 2:
        // Committed result: this segment will not change again.
        if (segment !== '') {
          accumulated += segment
          emit.partial(accumulated)
        }
        break
      default:
        break
    }
    if (Number(event.final) === 1) {
      // The final frame carries the newest full text; fall back to the committed segments when it
      // is empty, then settle even with an empty transcript (a silent take is a valid result).
      finished = true
      emit.final(segment !== '' ? segment : accumulated)
    }
  }

  return {
    url: () => url,

    push(pcm) {
      emit.send(pcm)
    },

    finish() {
      emit.send(END_FRAME)
    },

    message(data) {
      // The realtime channel answers with JSON text frames; binary is tolerated for proxies.
      const text = typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
      handleFrame(text)
    },

    close() {
      // The server may close the socket after the `end` frame without a final event; committed
      // text is still a valid result then (reference TencentStreamAsrEngine.kt:420-433), while an
      // empty take stays unsettled so the shared session falls back to batch recognition.
      if (finished || accumulated === '') return
      finished = true
      emit.final(accumulated)
    },
  }
}
