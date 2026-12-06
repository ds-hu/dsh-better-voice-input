/**
 * ElevenLabs realtime streaming (Scribe Live) — websocket JSON protocol.
 *
 * The shared session owns the socket and the lifecycle; this module only turns the relay's PCM16
 * chunks into the vendor's JSON frames. Ported from the reference
 * `ElevenLabsStreamAsrEngine.kt`:
 * - URL `wss://<baseURL>/v1/speech-to-text/realtime` with `model_id`, `audio_format=pcm_16000`,
 *   `sample_rate=16000` and `commit_strategy=vad`, plus `language_code` only for a concrete
 *   language (reference lines 130-146), authenticated by the `xi-api-key` header (line 157).
 * - `push` sends one `input_audio_chunk` text frame with base64 PCM16LE and `commit:false`
 *   (lines 336-349); `finish` sends the same frame with empty audio and `commit:true`
 *   (lines 351-364).
 * - `partial_transcript.text` is the cumulative draft; `committed_transcript*.text` is the newest
 *   full snapshot and only that snapshot becomes the final transcript (lines 366-401, 415-427).
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/elevenlabs
 */
import { ProviderError } from '@ds-hu/dsh-bvi-core'

import { mapLanguage } from '../adapters/elevenlabs.js'
import { bytesToBase64, parseJsonObject, protocolError, vendorFailure } from './pcm.js'

const VENDOR = 'elevenlabs'
const DEFAULT_BASE_URL = 'https://api.elevenlabs.io'
const DEFAULT_STREAM_MODEL = 'scribe_v3_live'
const SAMPLE_RATE = 16000

/**
 * @param {unknown} baseURL - configured HTTP(S)/WS(S) base URL.
 * @returns {string} websocket origin without trailing slashes.
 */
function websocketBase(baseURL) {
  return String(baseURL || DEFAULT_BASE_URL).replace(/\/+$/u, '').replace(/^http/u, 'ws')
}

/**
 * @param {Record<string, any>} frame - vendor error frame.
 * @returns {string} readable vendor explanation.
 */
function errorDetail(frame) {
  for (const value of [frame.error, frame.message]) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return 'the realtime stream failed'
}

/**
 * Map an `error`/`auth_error` frame onto the provider taxonomy.
 *
 * @param {string} type - frame `message_type`.
 * @param {Record<string, any>} frame - vendor error frame.
 * @returns {ProviderError} terminal provider failure.
 */
function failureOf(type, frame) {
  const detail = errorDetail(frame)
  for (const candidate of [frame.status, frame.code]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return vendorFailure(VENDOR, candidate, detail)
    }
  }
  // No numeric status/code: an auth rejection is a transport-level failure, any other error frame
  // only reports a broken protocol state.
  if (type === 'auth_error') return new ProviderError('network', `${VENDOR}: ${detail}`)
  return protocolError(VENDOR, detail)
}

/**
 * Create the ElevenLabs wire protocol for one live take.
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
 *   push: (pcm: Uint8Array) => void,
 *   finish: () => void,
 *   message: (data: string | Uint8Array) => void,
 *   close: () => void,
 * }} the vendor protocol.
 */
export function createStreamSession({ settings, language, emit }) {
  /** Newest `committed_transcript*.text` snapshot; only it may become the final transcript. */
  let committed = ''
  let finishing = false
  let settled = false

  /**
   * @param {string} audio - base64 PCM16LE payload.
   * @param {boolean} commit - whether the frame asks the vendor to commit the buffered audio.
   * @returns {void}
   */
  function sendAudioChunk(audio, commit) {
    emit.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: audio,
        commit,
        sample_rate: SAMPLE_RATE,
      }),
    )
  }

  /** The reference's `emitFinalIfNeeded`: settle with the newest committed snapshot. */
  function settleFinal() {
    if (settled) return
    settled = true
    emit.final(committed.trim())
  }

  return {
    url() {
      const params = [
        `model_id=${encodeURIComponent(settings.streamModel || DEFAULT_STREAM_MODEL)}`,
        'audio_format=pcm_16000',
        `sample_rate=${SAMPLE_RATE}`,
        'commit_strategy=vad',
      ]
      const languageCode = mapLanguage(language)
      if (languageCode !== undefined) params.push(`language_code=${encodeURIComponent(languageCode)}`)
      return `${websocketBase(settings.baseURL)}/v1/speech-to-text/realtime?${params.join('&')}`
    },

    headers() {
      return { 'xi-api-key': settings.apiKey }
    },

    push(pcm) {
      sendAudioChunk(bytesToBase64(pcm), false)
    },

    finish() {
      // Empty audio + commit asks the vendor to flush its buffer; the committed frame that
      // follows is the final transcript (the reference closes the socket 150 ms after this).
      finishing = true
      sendAudioChunk('', true)
    },

    message(data) {
      if (typeof data !== 'string') throw protocolError(VENDOR, 'expected a text JSON frame')
      const frame = parseJsonObject(data)
      if (frame === undefined) throw protocolError(VENDOR, 'received an unparsable server frame')
      const type = typeof frame.message_type === 'string' ? frame.message_type : ''
      if (type === 'session_started' || settled) return
      if (type === 'partial_transcript') {
        const text = typeof frame.text === 'string' ? frame.text : ''
        if (text !== '') emit.partial(text)
        return
      }
      if (type === 'committed_transcript' || type === 'committed_transcript_with_timestamps') {
        const text = typeof frame.text === 'string' ? frame.text : ''
        if (text !== '') committed = text
        if (finishing) settleFinal()
        else if (text !== '') emit.partial(text)
        return
      }
      if (type === 'error' || type === 'auth_error') {
        settled = true
        emit.fail(failureOf(type, frame))
      }
      // Unknown message types are ignored so a new vendor event cannot break the take.
    },

    close() {
      // The server may close right after the commit instead of sending another committed frame;
      // like the reference we then settle with the newest snapshot. Never settle an empty one, so
      // a silent take still falls back to whole-recording recognition.
      if (finishing && committed !== '') settleFinal()
    },
  }
}
