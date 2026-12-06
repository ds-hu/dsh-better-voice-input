/**
 * Soniox realtime transcription — websocket JSON/binary protocol.
 *
 * The shared session owns the socket and the lifecycle; this module only speaks the vendor's
 * frames. Ported from the reference `SonioxStreamAsrEngine.kt`:
 * - Upgrade with `Authorization: Bearer <apiKey>` (lines 154-160); the key never appears in a
 *   frame or an error message.
 * - `open` sends one JSON config frame: raw PCM16LE mono 16 kHz, endpoint detection and language
 *   identification on, `language_hints`/`language_hints_strict` only for a concrete language
 *   (lines 393-420).
 * - `push` sends the PCM bytes as binary frames (lines 333-361).
 * - `finish` sends `{type:'finalize'}` followed by an empty text frame as end-of-stream
 *   (lines 552-600).
 * - Server `tokens[]` are folded into the stable buffer with the overlap-deduplicating merge
 *   (lines 470-519): `is_final` tokens append, non-final tokens form the cumulative preview,
 *   `<end>`/`<fin>` markers are stripped and `finished:true` yields the final transcript.
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/soniox
 */
import { mapLanguage } from '../adapters/soniox.js'
import { parseJsonObject, protocolError, vendorFailure } from './pcm.js'

const VENDOR = 'soniox'
const DEFAULT_STREAM_MODEL = 'stt-rt-v6'
const SAMPLE_RATE = 16000

// Soniox splits its hosts: the async/batch API lives on `api.soniox.com` (the catalog's shared
// `baseURL` default), the realtime websocket on `stt-rt.soniox.com` (reference Prefs.kt:2608).
// A configured baseURL other than that async default means the user pointed at a proxy.
const ASYNC_BASE_URL = 'https://api.soniox.com'
const REALTIME_BASE_URL = 'https://stt-rt.soniox.com'

/**
 * @param {unknown} baseURL - configured async base URL; empty or the catalog default means
 *   "use the vendor's realtime host".
 * @returns {string} websocket URL for the realtime channel.
 */
function realtimeUrl(baseURL) {
  const configured = String(baseURL ?? '').replace(/\/+$/u, '')
  const base = configured === '' || configured === ASYNC_BASE_URL ? REALTIME_BASE_URL : configured
  return `${base.replace(/^http/u, 'ws')}/transcribe-websocket`
}

/**
 * @param {unknown} value - stored select value (`'true'`/`'false'`, or a boolean in tests).
 * @returns {boolean} whether the setting is enabled.
 */
function isEnabled(value) {
  return value === true || value === 'true'
}

/**
 * @param {Record<string, string>} settings - merged provider settings.
 * @param {string} language - unified language selection.
 * @returns {Record<string, any>} the config frame sent right after the upgrade.
 */
function configFrame(settings, language) {
  const frame = {
    model: settings.streamModel || DEFAULT_STREAM_MODEL,
    audio_format: 'pcm_s16le',
    sample_rate: SAMPLE_RATE,
    num_channels: 1,
    enable_endpoint_detection: true,
    enable_language_identification: true,
  }
  const languageCode = mapLanguage(language)
  if (languageCode !== undefined) {
    frame.language_hints = [languageCode]
    // Reference only sends the strict flag when it is on (and only with hints).
    if (isEnabled(settings.strictHints)) frame.language_hints_strict = true
  }
  return frame
}

/**
 * Join `stable` and `tail`, removing the longest suffix of `stable` that repeats the prefix of
 * `tail` (the reference `mergeWithOverlapDedup`).
 *
 * @param {string} stable - already-committed transcript.
 * @param {string} tail - freshly received tokens.
 * @returns {string} the merged text.
 */
function mergeWithOverlapDedup(stable, tail) {
  if (stable === '') return tail
  if (tail === '') return stable
  for (let overlap = Math.min(stable.length, tail.length); overlap > 0; overlap -= 1) {
    if (stable.endsWith(tail.slice(0, overlap))) return stable + tail.slice(overlap)
  }
  return stable + tail
}

/**
 * Drop Soniox's end markers and trailing whitespace (the reference `stripEndMarker`).
 *
 * @param {string} text - raw transcript text.
 * @returns {string} clean text.
 */
function stripEndMarker(text) {
  return text.replace(/<end>/gu, '').replace(/<fin>/gu, '').trimEnd()
}

/**
 * @param {string | Uint8Array} data - server frame.
 * @returns {string} UTF-8 frame text.
 */
function frameText(data) {
  if (typeof data === 'string') return data
  if (data instanceof Uint8Array) return Buffer.from(data).toString('utf8')
  throw protocolError(VENDOR, 'received a server frame of an unsupported type')
}

/**
 * Create the Soniox wire protocol for one live take.
 *
 * @param {{
 *   settings: Record<string, string>,
 *   language: string,
 *   emit: {
 *     send: (data: string | Uint8Array) => void,
 *     partial: (text: string) => void,
 *     final: (text: string) => void,
 *     fail: (error: Error) => void,
 *   },
 * }} context - live take context owned by the shared session.
 * @returns {{
 *   url: () => string,
 *   headers: () => Record<string, string>,
 *   open: () => void,
 *   push: (pcm: Uint8Array) => void,
 *   finish: () => void,
 *   message: (data: string | Uint8Array) => void,
 * }} the vendor protocol.
 */
export function createStreamSession({ settings, language, emit }) {
  /** Final (`is_final`) tokens accumulated so far; only this becomes the final transcript. */
  let stable = ''
  let settled = false

  return {
    url() {
      return realtimeUrl(settings.baseURL)
    },

    headers() {
      return { Authorization: `Bearer ${settings.apiKey}` }
    },

    open() {
      emit.send(JSON.stringify(configFrame(settings, language)))
    },

    push(pcm) {
      emit.send(pcm)
    },

    finish() {
      // The reference also flushes its prebuffer here; the shared session keeps no prebuffer.
      emit.send(JSON.stringify({ type: 'finalize' }))
      emit.send('')
    },

    message(data) {
      const frame = parseJsonObject(frameText(data))
      if (frame === undefined) throw protocolError(VENDOR, 'received an unparsable server frame')
      if (settled) return
      if (frame.error_code !== undefined || frame.error_message !== undefined) {
        settled = true
        const detail = typeof frame.error_message === 'string' ? frame.error_message : 'stream failed'
        emit.fail(vendorFailure(VENDOR, frame.error_code, detail))
        return
      }

      let finalDelta = ''
      let previewDelta = ''
      for (const token of Array.isArray(frame.tokens) ? frame.tokens : []) {
        if (token === null || typeof token !== 'object') continue
        const text = typeof token.text === 'string' ? token.text : ''
        if (text === '' || text.trim() === '<end>') continue
        if (token.is_final === true) finalDelta += text
        else previewDelta += text
      }
      if (finalDelta !== '') {
        const merged = mergeWithOverlapDedup(stable, finalDelta)
        // A fully overlapping duplicate must not grow (and duplicate) the stable buffer.
        if (merged.length > stable.length) stable = merged
      }

      const stableText = stripEndMarker(stable)
      const preview = previewDelta === '' ? stableText : stripEndMarker(mergeWithOverlapDedup(stableText, previewDelta))
      if (preview !== '') emit.partial(preview)
      if (frame.finished === true) {
        settled = true
        emit.final(stableText)
      }
    },
  }
}
