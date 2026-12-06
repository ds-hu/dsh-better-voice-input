/**
 * OpenAI Realtime transcription (`intent=transcription`), also used by OpenAI-compatible gateways.
 *
 * Ported from the reference app's `OpenAiRealtimeAsrEngine.kt`: `session.update` configures the
 * take, audio chunks are base64 `input_audio_buffer.append` events, `finish()` commits the buffer
 * and the transcript is assembled from the item events — `input_audio_buffer.committed` gives the
 * speaking order, `...input_audio_transcription.delta` the live preview and
 * `...input_audio_transcription.completed` the stable text per item. The official endpoint only
 * accepts 24 kHz PCM, so the relay's 16 kHz chunks are upsampled there; custom hosts receive them
 * unchanged (the reference's `buildRealtimeWsUrl`/`resolveTargetSampleRate`).
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/openai
 */
import { ProviderError } from '@ds-hu/dsh-bvi-core'

import { mapLanguage } from '../adapters/openai.js'
import { bytesToBase64, parseJsonObject, protocolError, resamplePcm16, vendorFailure } from './pcm.js'

const DEFAULT_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_STREAM_MODEL = 'gpt-4o-mini-transcribe'
/** The official host wants 24 kHz; every other host is a gateway that takes the relay's 16 kHz. */
const OFFICIAL_HOST = 'api.openai.com'
const OFFICIAL_SAMPLE_RATE = 24_000
const GATEWAY_SAMPLE_RATE = 16_000

/**
 * @param {unknown} value - configured setting.
 * @returns {string} trimmed string, or '' when unset.
 */
function valueOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Rewrite a configured REST base URL into the realtime websocket endpoint. The `/v1/realtime`
 * suffix replaces everything after the last `v1` path segment so gateway prefixes survive.
 * @param {unknown} baseURL - configured base URL (default `https://api.openai.com/v1`).
 * @returns {{ url: string, rate: number }} websocket endpoint and required PCM sample rate.
 * @throws {ProviderError} when the configured URL is not http(s).
 */
function realtimeEndpoint(baseURL) {
  let base
  try {
    base = new URL(valueOf(baseURL) || DEFAULT_BASE_URL)
  } catch {
    throw new ProviderError('unsupported', 'openai: baseURL is not a valid URL')
  }
  let scheme
  if (base.protocol === 'https:') scheme = 'wss:'
  else if (base.protocol === 'http:') scheme = 'ws:'
  else throw new ProviderError('unsupported', 'openai: baseURL must be an http(s) URL')
  const segments = base.pathname.split('/').filter((segment) => segment !== '')
  const v1Index = segments.lastIndexOf('v1')
  const prefix = v1Index >= 0 ? segments.slice(0, v1Index) : []
  const path = `/${[...prefix, 'v1', 'realtime'].join('/')}`
  return {
    url: `${scheme}//${base.host}${path}?intent=transcription`,
    rate: base.hostname.toLowerCase() === OFFICIAL_HOST ? OFFICIAL_SAMPLE_RATE : GATEWAY_SAMPLE_RATE,
  }
}

/**
 * Build the `session.update` payload.
 * @param {{ streamModel: string, mappedLanguage: string | undefined, prompt: string, rate: number }} config - transcription configuration.
 * @returns {Record<string, any>} session.update event.
 */
function sessionUpdate({ streamModel, mappedLanguage, prompt, rate }) {
  const transcription = { model: streamModel }
  if (mappedLanguage !== undefined) transcription.language = mappedLanguage
  if (prompt !== '') transcription.prompt = prompt
  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate },
          noise_reduction: { type: 'near_field' },
          transcription,
          turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 },
        },
      },
    },
  }
}

/**
 * Merge a stable transcript with a trailing delta, dropping the overlap the server may repeat at
 * the seam (reference `mergeWithOverlapDedup`).
 * @param {string} stable - completed transcript of the item.
 * @param {string} tail - accumulated deltas of the item.
 * @returns {string} the item's text.
 */
function mergeOverlap(stable, tail) {
  if (stable === '' || tail === '') return stable + tail
  const limit = Math.min(stable.length, tail.length)
  for (let size = limit; size > 0; size -= 1) {
    if (stable.endsWith(tail.slice(0, size))) return stable + tail.slice(size)
  }
  return stable + tail
}

/**
 * The reference app strips the end markers some transcription models emit.
 * @param {string} text - assembled text.
 * @returns {string} text without `<end>`/`<fin>` markers.
 */
function stripEndMarkers(text) {
  return text.replaceAll('<end>', '').replaceAll('<fin>', '').trim()
}

/**
 * Per-take transcript state: committed item ids in speaking order plus their completed text and
 * in-flight deltas. Assembly always walks the commit order, so a VAD-segmented take reads in the
 * order it was spoken.
 * @returns {{ recordCommitted: (itemId: string, previousItemId: string | undefined) => void, appendDelta: (itemId: string, delta: string) => void, completeItem: (itemId: string, transcript: string) => void, text: () => string }}
 *   mutators and the cumulative text.
 */
function createTranscriptState() {
  /** @type {string[]} */
  const order = []
  /** @type {Map<string, string>} */
  const completed = new Map()
  /** @type {Map<string, string>} */
  const deltas = new Map()

  /** @param {string} itemId - committed item. */
  function trackItem(itemId) {
    if (order.includes(itemId)) return
    order.push(itemId)
  }

  return {
    recordCommitted(itemId, previousItemId) {
      if (order.includes(itemId)) return
      const previousIndex = previousItemId === undefined ? -1 : order.indexOf(previousItemId)
      if (previousIndex >= 0 && previousIndex < order.length - 1) order.splice(previousIndex + 1, 0, itemId)
      else order.push(itemId)
    },
    appendDelta(itemId, delta) {
      // A delta for an item whose committed event was lost still belongs to the take.
      trackItem(itemId)
      deltas.set(itemId, (deltas.get(itemId) ?? '') + delta)
    },
    completeItem(itemId, transcript) {
      trackItem(itemId)
      const text = transcript.trim()
      if (text !== '') completed.set(itemId, text)
      deltas.delete(itemId)
    },
    text() {
      const parts = []
      for (const itemId of order) {
        const text = mergeOverlap(completed.get(itemId) ?? '', deltas.get(itemId) ?? '')
        if (text !== '') parts.push(text)
      }
      let joined = ''
      for (const part of parts) {
        if (joined !== '' && !/\s$/u.test(joined)) joined += ' '
        joined += part
      }
      return stripEndMarkers(joined)
    },
  }
}

/**
 * Build the protocol for one live take.
 * @param {{ settings: Record<string, string>, language: string, sampleRate: number, emit: import('./session.js').CloudStreamEmit }} context - session facts.
 * @returns {import('./session.js').CloudStreamProtocol} the wire protocol.
 */
export function createStreamSession({ settings, language, sampleRate, emit }) {
  const endpoint = realtimeEndpoint(settings.baseURL)
  const mappedLanguage = mapLanguage(language)
  const apiKey = valueOf(settings.apiKey)
  const streamModel = valueOf(settings.streamModel) || DEFAULT_STREAM_MODEL
  const prompt = valueOf(settings.prompt)
  const transcript = createTranscriptState()
  let finishing = false
  let finalized = false
  /** @type {string | null} */
  let finalItemId = null

  /** Emit the assembled take exactly once. */
  function finalize() {
    if (finalized) return
    finalized = true
    emit.final(transcript.text())
  }

  /**
   * @param {Record<string, any>} event - parsed `error` event.
   * @returns {void}
   */
  function handleError(event) {
    const detail = event.error
    const error = typeof detail === 'object' && detail !== null ? detail : {}
    const message = valueOf(error.message) || valueOf(event.message) || valueOf(detail) || 'request failed'
    const lower = message.toLowerCase()
    // server_vad may already have committed the buffer when finish() commits it again. The server
    // rejects the redundant commit with "buffer too small"; the take itself is complete, so use
    // the text assembled so far instead of failing (reference OpenAiRealtimeAsrEngine.kt:563-575).
    if (finishing && (lower.includes('buffer too small') || lower.includes('buffer is empty'))) {
      finalize()
      return
    }
    emit.fail(vendorFailure('openai', error.code, message))
  }

  /**
   * @param {Record<string, any>} event - parsed server event.
   * @returns {void}
   */
  function handleEvent(event) {
    switch (event.type) {
      case 'input_audio_buffer.committed': {
        const itemId = valueOf(event.item_id)
        if (itemId === '') return
        transcript.recordCommitted(itemId, valueOf(event.previous_item_id) || undefined)
        if (finishing && finalItemId === null) finalItemId = itemId
        return
      }
      case 'conversation.item.input_audio_transcription.delta': {
        const itemId = valueOf(event.item_id)
        if (itemId === '' || typeof event.delta !== 'string' || event.delta === '') return
        transcript.appendDelta(itemId, event.delta)
        emit.partial(transcript.text())
        return
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const itemId = valueOf(event.item_id)
        if (itemId === '') return
        transcript.completeItem(itemId, typeof event.transcript === 'string' ? event.transcript : '')
        emit.partial(transcript.text())
        if (!finishing) return
        // A gateway may omit the committed event for our finish commit; the first completed item
        // after finish() is then the take's final item.
        if (finalItemId === null) finalItemId = itemId
        if (finalItemId === itemId) finalize()
        return
      }
      default:
        // session.created/updated, speech_started/stopped and item lifecycle events carry no text.
    }
  }

  return {
    url: () => endpoint.url,
    headers: () => (apiKey === '' ? undefined : { Authorization: `Bearer ${apiKey}` }),
    open() {
      emit.send(JSON.stringify(sessionUpdate({ streamModel, mappedLanguage, prompt, rate: endpoint.rate })))
    },
    push(pcm) {
      const audio = endpoint.rate === sampleRate ? pcm : resamplePcm16(pcm, sampleRate, endpoint.rate)
      emit.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: bytesToBase64(audio) }))
    },
    finish() {
      if (finishing) return
      finishing = true
      emit.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
    },
    message(data) {
      if (typeof data !== 'string') throw protocolError('openai', 'expected a text server frame')
      const event = parseJsonObject(data)
      if (event === undefined) throw protocolError('openai', 'server frame is not a JSON object')
      if (event.error !== undefined || event.type === 'error') {
        handleError(event)
        return
      }
      handleEvent(event)
    },
    close() {
      // A gateway may close the socket right after finish() without a final event; keep the text
      // that was already transcribed instead of failing a take whose audio was committed.
      if (finalized || !finishing) return
      if (transcript.text() === '') return
      finalize()
    },
  }
}
