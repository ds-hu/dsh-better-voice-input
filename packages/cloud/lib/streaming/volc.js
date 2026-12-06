/**
 * Volcengine (火山引擎) realtime ASR — the binary `bigmodel_async` websocket protocol.
 *
 * Ported from the reference app's `VolcStreamAsrEngine.kt`. Every client frame is
 * `4-byte header | u32be payload length | payload`; the header packs (version, header size),
 * (message type, flags) and (serialization, compression). The session opens with a gzipped JSON
 * full client request, streams gzipped PCM16LE audio-only requests and ends with an empty gzipped
 * audio frame whose flags say "last". Server responses are binary too: a full response carries
 * `sequence | payload size | gzip JSON` (`result.text` is the transcript) and an error response
 * carries `code | message size | message`; a final response has flags 0b11.
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/volc
 */
import { randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'

import { ProviderError } from '@ds-hu/dsh-bvi-core'

import { mapLanguage } from '../adapters/volc.js'
import { parseJsonObject, protocolError, vendorFailure } from './pcm.js'

const DEFAULT_BASE_URL = 'https://openspeech.bytedance.com'
const DEFAULT_STREAM_RESOURCE_ID = 'volc.seedasr.sauc.duration'
const DEFAULT_UID = 'bvi'
const STREAM_PATH = '/api/v3/sauc/bigmodel_async'
/** Fixed by the vendor; the model generation is selected through the resource id header. */
const MODEL_NAME = 'bigmodel'

// Binary protocol constants (reference VolcStreamAsrEngine.kt:55-75, 648-668).
const PROTOCOL_VERSION = 0x1
const HEADER_SIZE_UNITS = 0x1
const MSG_FULL_CLIENT_REQUEST = 0x1
const MSG_AUDIO_ONLY_REQUEST = 0x2
const MSG_FULL_SERVER_RESPONSE = 0x9
const MSG_ERROR_RESPONSE = 0xf
const SERIALIZATION_NONE = 0x0
const SERIALIZATION_JSON = 0x1
const COMPRESSION_NONE = 0x0
const COMPRESSION_GZIP = 0x1
const FLAG_AUDIO_LAST = 0x2
const FLAG_FINAL_MASK = 0x3
/** Known teardown noise: the server complains it cannot decode a frame it already processed. */
const BENIGN_DECODE_CODE = 45_000_000

/**
 * @param {unknown} value - configured setting.
 * @returns {string} trimmed string, or '' when unset.
 */
function valueOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * zlib returns a Buffer; hand the session a plain Uint8Array so binary frames are uniform.
 * @param {Uint8Array} bytes - raw payload.
 * @returns {Uint8Array} gzip-compressed payload.
 */
function gzip(bytes) {
  const compressed = gzipSync(bytes)
  return new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength)
}

/**
 * @param {Uint8Array} bytes - bytes to decode.
 * @returns {string} utf-8 text.
 */
function textOf(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
}

/**
 * Build one client frame. Header byte 0 = (version << 4) | header-size-in-32-bit-units;
 * byte 1 = (message type << 4) | flags; byte 2 = (serialization << 4) | compression; byte 3 = 0.
 * @param {{ messageType: number, flags?: number, serialization?: number, compression?: number, payload: Uint8Array }} part - frame fields.
 * @returns {Uint8Array} the complete frame.
 */
function clientFrame({ messageType, flags = 0, serialization = SERIALIZATION_NONE, compression = COMPRESSION_NONE, payload }) {
  const frame = new Uint8Array(8 + payload.byteLength)
  frame[0] = (PROTOCOL_VERSION << 4) | HEADER_SIZE_UNITS
  frame[1] = (messageType << 4) | flags
  frame[2] = (serialization << 4) | compression
  new DataView(frame.buffer).setUint32(4, payload.byteLength)
  frame.set(payload, 8)
  return frame
}

/**
 * Parse one binary server frame and relay its transcript or error.
 * Truncated frames are ignored like the reference: the socket delivers whole messages, so a
 * short frame is teardown noise rather than a transcript (VolcStreamAsrEngine.kt:545-562).
 * @param {Uint8Array} frame - websocket message.
 * @param {import('./session.js').CloudStreamEmit} emit - session callbacks.
 * @returns {void}
 */
function handleServerFrame(frame, emit) {
  if (frame.byteLength < 8) return
  const headerSize = (frame[0] & 0x0f) * 4
  const messageType = (frame[1] >> 4) & 0x0f
  const flags = frame[1] & 0x0f
  const serialization = (frame[2] >> 4) & 0x0f
  const compression = frame[2] & 0x0f
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)

  if (messageType === MSG_FULL_SERVER_RESPONSE) {
    // sequence (4 bytes) | payload size (4 bytes) | payload
    const payloadSizeOffset = headerSize + 4
    const payloadOffset = headerSize + 8
    if (frame.byteLength < payloadOffset) return
    const payloadSize = view.getUint32(payloadSizeOffset)
    if (frame.byteLength < payloadOffset + payloadSize) return
    let payload = frame.subarray(payloadOffset, payloadOffset + payloadSize)
    if (compression === COMPRESSION_GZIP) {
      try {
        payload = gunzipSync(payload)
      } catch {
        throw protocolError('volc', 'failed to decompress a server response')
      }
    }
    if (serialization !== SERIALIZATION_JSON) return
    const message = parseJsonObject(textOf(payload))
    if (message === undefined) throw protocolError('volc', 'server response is not a JSON object')
    const text = typeof message.result?.text === 'string' ? message.result.text.trim() : ''
    if ((flags & FLAG_FINAL_MASK) === FLAG_FINAL_MASK) {
      // An empty final is a valid "no speech" result; the session ends with an empty transcript.
      emit.final(text)
      return
    }
    if (text !== '') emit.partial(text)
    return
  }

  if (messageType === MSG_ERROR_RESPONSE) {
    // code (4 bytes) | message size (4 bytes) | message
    const detailOffset = headerSize + 8
    if (frame.byteLength < detailOffset) return
    const code = view.getUint32(headerSize)
    const size = view.getUint32(headerSize + 4)
    const end = Math.min(detailOffset + size, frame.byteLength)
    const detail = textOf(frame.subarray(detailOffset, end)).trim()
    const lower = detail.toLowerCase()
    if (code === BENIGN_DECODE_CODE && (lower.includes('decode ws request failed') || lower.includes('unable to decode'))) return
    emit.fail(vendorFailure('volc', code, detail))
  }
}

/**
 * New console (`X-Api-Key`) or legacy console (`X-Api-App-Key` + `X-Api-Access-Key`); exactly
 * one scheme is used and a missing pair is reported before any socket is opened.
 * @param {Record<string, string>} settings - merged provider settings.
 * @returns {Record<string, string>} credential headers.
 * @throws {ProviderError} with code `missing-credential` when neither scheme is configured.
 */
function credentialHeaders(settings) {
  const apiKey = valueOf(settings.apiKey)
  if (apiKey !== '') return { 'X-Api-Key': apiKey }
  const appKey = valueOf(settings.appKey)
  const accessKey = valueOf(settings.accessKey)
  if (appKey !== '' && accessKey !== '') return { 'X-Api-App-Key': appKey, 'X-Api-Access-Key': accessKey }
  throw new ProviderError('missing-credential', 'volc: set an API key, or the legacy App Key and Access Key pair')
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
    throw new ProviderError('unsupported', 'volc: baseURL is not a valid URL')
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new ProviderError('unsupported', 'volc: baseURL must be an http(s) URL')
  }
  return `${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}${STREAM_PATH}`
}

/**
 * Build the protocol for one live take.
 * @param {{ settings: Record<string, string>, language: string, sampleRate: number, emit: import('./session.js').CloudStreamEmit }} context - session facts.
 * @returns {import('./session.js').CloudStreamProtocol} the wire protocol.
 */
export function createStreamSession({ settings, language, sampleRate, emit }) {
  const mappedLanguage = mapLanguage(language)
  const headers = {
    ...credentialHeaders(settings),
    'X-Api-Resource-Id': valueOf(settings.streamResourceId) || DEFAULT_STREAM_RESOURCE_ID,
    'X-Api-Connect-Id': randomUUID(),
  }
  const audio = { format: 'pcm', rate: sampleRate, bits: 16, channel: 1 }
  if (mappedLanguage !== undefined) audio.language = mappedLanguage
  const fullClientRequest = gzip(
    Buffer.from(
      JSON.stringify({
        user: { uid: valueOf(settings.uid) || DEFAULT_UID },
        audio,
        request: {
          model_name: MODEL_NAME,
          enable_itn: true,
          enable_punc: true,
          show_utterances: true,
          end_window_size: 800,
          force_to_speech_time: 1000,
        },
      }),
      'utf8',
    ),
  )

  return {
    url: () => websocketUrl(settings.baseURL),
    headers: () => headers,
    open() {
      emit.send(
        clientFrame({
          messageType: MSG_FULL_CLIENT_REQUEST,
          serialization: SERIALIZATION_JSON,
          compression: COMPRESSION_GZIP,
          payload: fullClientRequest,
        }),
      )
    },
    push(pcm) {
      emit.send(clientFrame({ messageType: MSG_AUDIO_ONLY_REQUEST, compression: COMPRESSION_GZIP, payload: gzip(pcm) }))
    },
    finish() {
      // Empty last audio frame (the reference gzips an empty PCM buffer too).
      emit.send(
        clientFrame({
          messageType: MSG_AUDIO_ONLY_REQUEST,
          flags: FLAG_AUDIO_LAST,
          compression: COMPRESSION_GZIP,
          payload: gzip(new Uint8Array(0)),
        }),
      )
    },
    message(data) {
      if (!(data instanceof Uint8Array)) throw protocolError('volc', 'expected a binary server frame')
      handleServerFrame(data, emit)
    },
  }
}
