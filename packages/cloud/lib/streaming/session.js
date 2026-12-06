/**
 * Vendor-neutral lifecycle for one live cloud recognition session.
 *
 * The service relays what the browser records while the user holds the composer: it calls
 * `start({ language })` once, `push(pcm)` roughly every 200 ms, then `finish()` (or `cancel()`).
 * A vendor module only implements its own wire protocol (`createStreamSession(context)` below);
 * this module owns everything that is the same for every websocket vendor:
 *
 * - credential resolution through `resolveProviderSettings` (same `missing-credential` error as
 *   the batch path, raised before a socket is opened),
 * - language validation against the catalog's advertised set,
 * - the handshake, socket teardown and a single terminal state machine,
 * - the cumulative partial transcript the overlay reads,
 * - the finish deadline: a vendor that never sends its final transcript becomes a `timeout`
 *   ProviderError, which makes the input component fall back to whole-recording recognition.
 *
 * The returned handle is exactly `provider.bviStreaming.start()` from docs/CONTRACTS.md.
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/session
 */
import { ProviderError, resolveProviderSettings } from '@ds-hu/dsh-bvi-core'

import { openSocket } from './socket.js'

/** PCM16LE mono rate the browser relay always sends. */
export const STREAM_SAMPLE_RATE = 16000

/** How long a vendor may take to answer `finish()` with its final transcript. */
export const FINISH_TIMEOUT_MS = 15_000

/** How long the HTTP upgrade may take before the live path falls back to batch. */
export const OPEN_TIMEOUT_MS = 10_000

/**
 * The provider-facing side of one live session: the session owns the socket and the lifecycle,
 * the vendor protocol owns the frames.
 *
 * `send` is installed before the protocol is constructed (it is a lazy closure over the socket),
 * so `open()`/`push()`/`finish()` can send without receiving a socket handle. Text frames take a
 * string, binary frames a Uint8Array; sending before the upgrade finished or after teardown
 * throws `ProviderError('network')` instead of crashing the host process.
 *
 * @typedef {object} CloudStreamEmit
 * @property {(text: string) => void} partial cumulative draft transcript for the overlay.
 * @property {(text: string) => void} final the take's final transcript; ends the session.
 * @property {(error: Error) => void} fail terminal protocol failure (the session closes).
 * @property {(data: string | Uint8Array) => void} send one websocket frame to the vendor.
 */

/**
 * One vendor implementation, created per live take.
 *
 * `url`/`headers` are called once after settings resolution; `open` runs after the upgrade and
 * must send the session/config frame; `push` receives one 16 kHz PCM16LE chunk; `finish` asks the
 * vendor to commit the last audio; `message` parses one text or binary server frame; `close`, when
 * present, runs after the server (or we) closed the socket and may still emit the final result.
 *
 * @typedef {object} CloudStreamProtocol
 * @property {() => string | Promise<string>} url
 * @property {() => Record<string, string> | undefined} [headers]
 * @property {() => void | Promise<void>} [open]
 * @property {(pcm: Uint8Array) => void} push
 * @property {() => void | Promise<void>} finish
 * @property {(data: string | Uint8Array) => void} message
 * @property {() => void} [close]
 */

/**
 * @typedef {object} CloudStreamSessionFactory
 * @property {(context: { settings: Record<string, string>, language: string, sampleRate: number, emit: CloudStreamEmit }) => CloudStreamProtocol} createStreamSession
 */

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable explanation.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the provider object extension for one cloud descriptor.
 *
 * @param {Record<string, any>} descriptor - runtime descriptor; needs `id`, `languages` and a
 *   `streamingAdapter` carrying `createStreamSession`.
 * @param {{
 *   readConfig?: () => Promise<Record<string, any>>,
 *   env?: Record<string, string|undefined>,
 *   openSocket?: typeof openSocket,
 *   finishTimeoutMs?: number,
 *   openTimeoutMs?: number,
 * }} [options] - configuration source, env fallback and test seams.
 * @returns {{ start: (options?: { language?: string }) => Promise<{
 *   push: (pcm: Uint8Array) => Promise<{ partial: string }>,
 *   finish: () => Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>,
 *   cancel: () => Promise<void>,
 * }> }} the `provider.bviStreaming` object.
 * @throws {TypeError} when the descriptor has no streaming adapter or a required option is malformed.
 */
export function createCloudStreaming(descriptor, options = {}) {
  if (typeof descriptor?.streamingAdapter?.createStreamSession !== 'function') {
    throw new TypeError(`${descriptor?.id ?? 'cloud provider'}: descriptor has no streaming adapter`)
  }
  const readConfig = options.readConfig ?? (async () => ({ providers: {} }))
  if (typeof readConfig !== 'function') throw new TypeError('createCloudStreaming: readConfig must be a function')
  const env = options.env ?? process.env
  const openSocketImpl = options.openSocket ?? openSocket
  if (typeof openSocketImpl !== 'function') throw new TypeError('createCloudStreaming: openSocket must be a function')
  const finishTimeoutMs = typeof options.finishTimeoutMs === 'number' && options.finishTimeoutMs > 0 ? options.finishTimeoutMs : FINISH_TIMEOUT_MS
  const openTimeoutMs = typeof options.openTimeoutMs === 'number' && options.openTimeoutMs > 0 ? options.openTimeoutMs : OPEN_TIMEOUT_MS

  return {
    start: (startOptions) =>
      startCloudSession(descriptor, { readConfig, env, openSocket: openSocketImpl, finishTimeoutMs, openTimeoutMs }, startOptions),
  }
}

/**
 * @returns {{ promise: Promise<string>, resolve: (text: string) => void, reject: (error: Error) => void }} one settlement slot.
 */
function createFinalSlot() {
  /** @type {(text: string) => void} */
  let resolve = () => {}
  /** @type {(error: Error) => void} */
  let reject = () => {}
  const promise = new Promise((resolveFn, rejectFn) => {
    resolve = resolveFn
    reject = rejectFn
  })
  // A cancelled session settles this promise with nobody awaiting it; keep Node quiet and still
  // deliver the settlement to every awaiting finish() call.
  promise.catch(() => {})
  return { promise, resolve, reject }
}

/**
 * @param {Record<string, any>} descriptor - runtime descriptor.
 * @param {{ readConfig: () => Promise<Record<string, any>>, env: Record<string, string|undefined>, openSocket: typeof openSocket, finishTimeoutMs: number, openTimeoutMs: number }} runtime
 * @param {{ language?: string } | undefined} startOptions - requested language from the service.
 * @returns {Promise<any>} the live session handle.
 */
async function startCloudSession(descriptor, runtime, startOptions) {
  const settings = resolveProviderSettings(await runtime.readConfig(), descriptor, runtime.env)
  const requested = typeof startOptions?.language === 'string' && startOptions.language !== '' ? startOptions.language : 'auto'
  const languages = Array.isArray(descriptor.languages) ? descriptor.languages : []
  if (languages.length > 0 && !languages.includes(requested)) {
    throw new ProviderError('unsupported', `${descriptor.id} does not support language "${requested}"`)
  }

  const finalSlot = createFinalSlot()
  /** @type {{ phase: 'opening'|'live'|'finishing'|'finished'|'failed'|'cancelled', partial: string, finalText: string | null, failure: Error | null, bytes: number, startedAt: number, socket: { close: (reason?: string) => void } | null }} */
  const state = {
    phase: 'opening',
    partial: '',
    finalText: null,
    failure: null,
    bytes: 0,
    startedAt: Date.now(),
    socket: null,
  }

  /** Stop using the socket and release it; safe to call twice. */
  function closeSocket() {
    const socket = state.socket
    state.socket = null
    if (socket === null) return
    try {
      socket.close('session ended')
    } catch {
      /* the socket may already be closed by the vendor */
    }
  }

  /**
   * Move to the terminal failure state once, releasing the socket.
   * @param {unknown} error - terminal failure.
   * @returns {ProviderError} the normalized failure.
   */
  function failSession(error) {
    const failure = error instanceof ProviderError ? error : new ProviderError('network', messageOf(error), { cause: error })
    if (state.failure !== null || state.phase === 'finished' || state.phase === 'cancelled') return failure
    state.failure = failure
    state.phase = 'failed'
    finalSlot.reject(failure)
    closeSocket()
    return failure
  }

  /**
   * Send one frame on the live socket. Lazy on purpose: the protocol is constructed before the
   * upgrade, but may only send after it (from open/push/finish/message callbacks).
   * @param {string | Uint8Array} data - text frame or binary bytes.
   * @returns {void}
   */
  function sendFrame(data) {
    const socket = state.socket
    if (socket === null || state.failure !== null) {
      throw new ProviderError('network', 'the streaming connection is not open')
    }
    if (typeof data === 'string') {
      socket.sendText(data)
      return
    }
    if (data instanceof Uint8Array) {
      socket.sendBinary(data)
      return
    }
    throw new ProviderError('unsupported', 'streaming frames must be a string or Uint8Array')
  }

  /** @type {CloudStreamEmit} */
  const emit = {
    partial(text) {
      if (state.phase !== 'live') return
      if (typeof text === 'string' && text !== '') state.partial = text
    },
    final(text) {
      if (state.phase === 'finished' || state.phase === 'failed' || state.phase === 'cancelled') return
      state.finalText = typeof text === 'string' ? text : ''
      state.phase = 'finished'
      finalSlot.resolve(state.finalText)
      closeSocket()
    },
    fail(error) {
      failSession(error)
    },
    send: sendFrame,
  }

  /** @type {CloudStreamProtocol} */
  let protocol
  try {
    protocol = descriptor.streamingAdapter.createStreamSession({
      settings,
      language: requested,
      sampleRate: STREAM_SAMPLE_RATE,
      emit,
    })
  } catch (error) {
    throw error instanceof ProviderError ? error : new ProviderError('unsupported', messageOf(error), { cause: error })
  }
  if (typeof protocol?.url !== 'function' || typeof protocol.push !== 'function' || typeof protocol.finish !== 'function' || typeof protocol.message !== 'function') {
    throw new ProviderError('unsupported', `${descriptor.id}: streaming adapter returned an invalid protocol object`)
  }

  let url
  try {
    url = await protocol.url()
  } catch (error) {
    throw error instanceof ProviderError ? error : new ProviderError('unsupported', messageOf(error), { cause: error })
  }
  if (typeof url !== 'string' || !/^wss?:\/\//u.test(url)) {
    throw new ProviderError('unsupported', `${descriptor.id}: streaming adapter returned an invalid websocket URL`)
  }
  let headers
  try {
    headers = typeof protocol.headers === 'function' ? protocol.headers() : undefined
  } catch (error) {
    throw error instanceof ProviderError ? error : new ProviderError('unsupported', messageOf(error), { cause: error })
  }

  try {
    state.socket = await runtime.openSocket(url, {
      headers,
      timeoutMs: runtime.openTimeoutMs,
      onMessage(data) {
        if (state.phase !== 'live' && state.phase !== 'finishing') return
        try {
          protocol.message(data)
        } catch (error) {
          failSession(error instanceof ProviderError ? error : new ProviderError('parse', messageOf(error), { cause: error }))
        }
      },
      onError(error) {
        if (state.phase === 'live' || state.phase === 'finishing') failSession(error)
      },
      onClose() {
        if (state.phase === 'finished' || state.phase === 'failed' || state.phase === 'cancelled') return
        try {
          protocol.close?.()
        } catch (error) {
          failSession(error instanceof ProviderError ? error : new ProviderError('parse', messageOf(error), { cause: error }))
          return
        }
        if (state.phase === 'finished') return
        failSession(new ProviderError('network', `${descriptor.id}: the streaming connection closed before the final transcript`))
      },
    })
  } catch (error) {
    throw error instanceof ProviderError ? error : new ProviderError('network', messageOf(error), { cause: error })
  }

  if (state.failure !== null) throw state.failure
  try {
    await protocol.open?.()
  } catch (error) {
    throw failSession(error instanceof ProviderError ? error : new ProviderError('network', messageOf(error), { cause: error }))
  }
  if (state.failure !== null) throw state.failure
  // An early `final` (or a close) may already have settled the take; never revive it.
  if (state.phase === 'opening') state.phase = 'live'

  /**
   * @returns {{ text: string, audioSeconds: number, inferenceSeconds: number }} the final result facts.
   */
  function result() {
    return {
      text: state.finalText === null ? '' : state.finalText,
      audioSeconds: state.bytes / (STREAM_SAMPLE_RATE * 2),
      inferenceSeconds: Math.max(0, Date.now() - state.startedAt) / 1000,
    }
  }

  /** @type {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }> | null} */
  let finishPromise = null

  return {
    /**
     * Append one PCM16LE mono 16 kHz chunk and return the cumulative draft.
     * @param {Uint8Array} pcm - raw samples from the browser relay.
     * @returns {Promise<{ partial: string }>} cumulative transcript so far.
     */
    async push(pcm) {
      if (state.failure !== null) throw state.failure
      if (state.phase !== 'live') throw new ProviderError('unsupported', 'the streaming session is not live')
      if (!(pcm instanceof Uint8Array) || pcm.byteLength < 2 || pcm.byteLength % 2 !== 0) {
        throw new ProviderError('unsupported', 'streaming audio must be a non-empty Uint8Array of whole PCM16LE samples')
      }
      state.bytes += pcm.byteLength
      try {
        protocol.push(pcm)
      } catch (error) {
        throw failSession(error instanceof ProviderError ? error : new ProviderError('network', messageOf(error), { cause: error }))
      }
      return { partial: state.partial }
    },

    /**
     * Ask the vendor for the final transcript, waiting up to the finish deadline.
     * @returns {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>} final transcript.
     */
    finish() {
      if (finishPromise !== null) return finishPromise
      finishPromise = (async () => {
        if (state.phase === 'finished') return result()
        if (state.phase === 'failed') throw state.failure
        if (state.phase === 'cancelled') throw new ProviderError('unsupported', 'the streaming session was cancelled')
        if (state.phase !== 'live') throw new ProviderError('unsupported', 'the streaming session is not live')
        state.phase = 'finishing'
        try {
          await protocol.finish()
        } catch (error) {
          throw failSession(error instanceof ProviderError ? error : new ProviderError('network', messageOf(error), { cause: error }))
        }
        /** @type {NodeJS.Timeout | undefined} */
        let timer
        try {
          await Promise.race([
            finalSlot.promise,
            new Promise((_, reject) => {
              // Deliberately not unref'ed: the deadline is the only guarantee that a finish()
              // promise settles, so it must be able to fire even when it is the last handle.
              timer = setTimeout(
                () => reject(new ProviderError('timeout', `${descriptor.id} did not return a final transcript in time`)),
                runtime.finishTimeoutMs,
              )
            }),
          ])
        } catch (error) {
          throw failSession(error instanceof ProviderError ? error : new ProviderError('timeout', messageOf(error), { cause: error }))
        } finally {
          if (timer !== undefined) clearTimeout(timer)
        }
        if (state.failure !== null) throw state.failure
        closeSocket()
        return result()
      })()
      return finishPromise
    },

    /**
     * Abort the take; idempotent and safe after finish/failure.
     * @returns {Promise<void>} resolves after the socket was released.
     */
    async cancel() {
      if (state.phase === 'cancelled' || state.phase === 'finished' || state.phase === 'failed') {
        closeSocket()
        return
      }
      state.phase = 'cancelled'
      try {
        await protocol.close?.()
      } catch {
        /* teardown must not throw back into the relay */
      }
      closeSocket()
      finalSlot.reject(new ProviderError('unsupported', 'the streaming session was cancelled'))
    },
  }
}
