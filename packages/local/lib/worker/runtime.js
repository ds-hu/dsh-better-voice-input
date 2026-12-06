/**
 * Host-side lifecycle of one family worker process.
 *
 * The provider owns one runtime per registered family. The runtime forks the worker entry, keeps
 * its stderr as the diagnostic tail, waits for the single-line `{"port":N}` readiness frame and a
 * loopback health check, serializes transcription requests through one in-flight slot, enforces an
 * inference deadline and an idle reclaim timer, and reports state transitions (`starting`,
 * `ready`, `idle`, `failed`) to the provider so the official preparation state stays honest.
 *
 * Every request carries the model input as a WAV body; the bearer token is per process and never
 * leaves this module. A crashed or timed-out worker is killed and marked `failed`; preparation can
 * start a fresh process without re-downloading anything. `dispose()` synchronously withdraws the
 * worker and joins its exit, so unloading the provider never leaves an orphan process.
 *
 * The streaming client (`startStream/pushStream/finishStream/cancelStream`) speaks the worker's
 * X-ASR `/stream/*` routes over the same transport. One live stream is tracked per runtime: it
 * suppresses the idle reclaim, keeps ordinary transcriptions waiting until it is released (the
 * native recognizer is shared), and is dropped when the worker crashes or the runtime is stopped.
 *
 * @module @ds-hu/dsh-bvi-local/worker/runtime
 */
import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

/** Largest stderr tail kept for error messages. */
const MAX_STDERR_BYTES = 64 * 1024
/** Largest readiness line accepted from the worker (the real one is ~20 bytes). */
const MAX_READY_LINE_BYTES = 4 * 1024

/** Default deadline for loading the model and publishing the port. */
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10 * 60_000
/** Default deadline for one transcription round-trip. */
export const DEFAULT_INFERENCE_TIMEOUT_MS = 120_000
/** Default idle reclaim: stop the worker after five quiet minutes (0 keeps it alive). */
export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000
/** Accepted but not yet finished transcriptions (the worker itself decodes one at a time). */
export const DEFAULT_MAX_PENDING = 4
/** Grace period between SIGTERM and SIGKILL. */
const DEFAULT_GRACE_MS = 1_000
/** Default worker entry next to this module. */
const DEFAULT_ENTRY_PATH = fileURLToPath(new URL('./entry.js', import.meta.url))
/** Largest raw PCM16LE chunk forwarded to a streaming worker (the service matches this bound). */
export const MAX_STREAM_CHUNK_BYTES = 1024 * 1024
/** Smallest meaningful streaming chunk (one mono 16 kHz PCM16 sample). */
const MIN_STREAM_CHUNK_BYTES = 2

/** A worker that is unavailable, crashed, timed out or rejected input, with a stable code. */
export class WorkerError extends Error {
  /**
   * @param {'not-ready'|'queue-full'|'timeout'|'crash'|'protocol'|'http'|'invalid-input'|'disposed'} code - stable code.
   * @param {string} message - human-readable explanation.
   * @param {ErrorOptions} [options] - native error options.
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'WorkerError'
    this.code = code
  }
}

/**
 * @param {AbortSignal|undefined} signal - cancellation signal.
 * @returns {void}
 * @throws {Error} when the signal is already aborted.
 */
function throwIfAborted(signal) {
  if (signal !== undefined) signal.throwIfAborted()
}

/**
 * @param {AbortSignal} signal - aborted signal.
 * @returns {Error} the abort reason or a plain abort error.
 */
function abortReasonOf(signal) {
  const reason = signal.reason
  if (reason instanceof Error) return reason
  const error = new Error('The local speech worker request was cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {unknown} value - candidate.
 * @returns {value is Record<string, any>} whether the value is a plain JSON object.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Manages one worker process for one local model family. */
export class WorkerRuntime {
  /** @type {Set<Function>} */
  #listeners = new Set()
  /** @type {'idle'|'starting'|'ready'|'failed'} */
  #state = 'idle'
  /** @type {string|undefined} */
  #message
  /** @type {{ child: import('node:child_process').ChildProcess, port: number, token: string, variantId: string }|null} */
  #worker = null
  /** @type {Promise<void>|null} */
  #starting = null
  /** @type {Promise<unknown>} */
  #tail = Promise.resolve()
  /** @type {number} */
  #pending = 0
  /** @type {NodeJS.Timeout|undefined} */
  #idleTimer
  /** @type {boolean} */
  #disposed = false
  /** @type {AbortController} */
  #lifetime = new AbortController()
  /** @type {boolean} */
  #stopping = false
  /** @type {{ id: string, language: string }|null} */
  #stream = null
  /** @type {Set<() => void>} */
  #streamWaiters = new Set()

  /**
   * @param {{
   *   family: string,
   *   entryPath?: string,
   *   handshakeTimeoutMs?: number,
   *   inferenceTimeoutMs?: number,
   *   idleTimeoutMs?: number,
   *   maxPending?: number,
   *   graceMs?: number,
   *   forkImpl?: typeof fork,
   *   fetchImpl?: typeof fetch,
   *   logger?: (message: string) => void,
   * }} options - family identity and lifecycle tuning.
   */
  constructor(options) {
    this.#options = {
      family: options.family,
      entryPath: options.entryPath ?? DEFAULT_ENTRY_PATH,
      handshakeTimeoutMs: options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
      inferenceTimeoutMs: options.inferenceTimeoutMs ?? DEFAULT_INFERENCE_TIMEOUT_MS,
      idleTimeoutMs: options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
      maxPending: options.maxPending ?? DEFAULT_MAX_PENDING,
      graceMs: options.graceMs ?? DEFAULT_GRACE_MS,
      forkImpl: options.forkImpl ?? fork,
      fetchImpl: options.fetchImpl ?? fetch,
      logger: options.logger ?? (() => undefined),
    }
  }

  /** @type {{ family: string, entryPath: string, handshakeTimeoutMs: number, inferenceTimeoutMs: number, idleTimeoutMs: number, maxPending: number, graceMs: number, forkImpl: typeof fork, fetchImpl: typeof fetch, logger: (message: string) => void }} */
  #options

  /**
   * Observe runtime state transitions.
   * @param {() => void} listener - invalidation callback.
   * @returns {() => void} unsubscribe function.
   */
  subscribe(listener) {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /**
   * @returns {{ state: 'idle'|'starting'|'ready'|'failed', message?: string, streaming: boolean }} latest runtime state.
   */
  snapshot() {
    const snapshot = { state: this.#state, streaming: this.#stream !== null }
    return this.#message === undefined ? snapshot : { ...snapshot, message: this.#message }
  }

  /**
   * @param {'idle'|'starting'|'ready'|'failed'} state - next state.
   * @param {string} [message] - diagnostic for `failed`.
   * @returns {void}
   */
  #setState(state, message) {
    if (this.#state === state && this.#message === message) return
    this.#state = state
    this.#message = message
    for (const listener of this.#listeners) listener()
  }

  /**
   * @returns {void}
   */
  #clearIdle() {
    if (this.#idleTimer !== undefined) {
      clearTimeout(this.#idleTimer)
      this.#idleTimer = undefined
    }
  }

  /**
   * @returns {void}
   */
  #scheduleIdle() {
    this.#clearIdle()
    const { idleTimeoutMs } = this.#options
    if (!(idleTimeoutMs > 0) || this.#disposed || this.#state !== 'ready' || this.#pending > 0 || this.#stream !== null) return
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = undefined
      if (this.#state !== 'ready' || this.#pending > 0) return
      void this.stop('idle').catch(() => undefined)
    }, idleTimeoutMs)
    this.#idleTimer.unref?.()
  }

  /**
   * Release the live streaming session and wake the transcriptions waiting on it.
   * @returns {void}
   */
  #releaseStream() {
    this.#stream = null
    for (const resolve of this.#streamWaiters) resolve()
    this.#streamWaiters.clear()
    this.#scheduleIdle()
  }

  /**
   * Resolve once no streaming session is live.
   * @param {AbortSignal|undefined} signal - caller cancellation.
   * @returns {Promise<void>} resolves when the stream was released.
   */
  #streamIdle(signal) {
    if (this.#stream === null) return Promise.resolve()
    return raceWithAbort(new Promise((resolve) => { this.#streamWaiters.add(resolve) }), signal)
  }

  /**
   * Validate that a known live stream is being addressed on a ready worker.
   * @param {string} streamId - opaque session id returned by `startStream`.
   * @returns {{ id: string, language: string }} the live session.
   * @throws {WorkerError} when the runtime, worker or session is not in the expected state.
   */
  #requireStream(streamId) {
    if (this.#disposed) throw new WorkerError('disposed', 'The local speech worker runtime is disposed')
    if (this.#state !== 'ready' || this.#worker === null) {
      throw new WorkerError('not-ready', this.#state === 'failed' && this.#message !== undefined
        ? this.#message
        : 'The local speech worker is not running; prepare the model first')
    }
    const stream = this.#stream
    if (stream === null) throw new WorkerError('not-ready', 'No local streaming session is active')
    if (stream.id !== streamId) throw new WorkerError('invalid-input', `Unknown local streaming session: ${String(streamId)}`)
    return stream
  }

  /**
   * Map a non-200 streaming answer onto the runtime error taxonomy.
   * @param {number} status - HTTP status.
   * @param {Record<string, any>} payload - parsed body.
   * @param {string} action - short infinitive for the fallback message.
   * @returns {WorkerError} the mapped failure.
   */
  #streamFailure(status, payload, action) {
    const detail = typeof payload.error === 'string' ? payload.error : `Local speech worker returned HTTP ${status}`
    if (status === 400 || status === 404 || status === 413 || status === 415) return new WorkerError('invalid-input', detail)
    if (status === 409 || status === 429) return new WorkerError('queue-full', detail)
    return new WorkerError('http', `${detail} (while trying to ${action})`)
  }

  /**
   * POST one authenticated loopback request and parse the JSON answer.
   * @param {string} path - route with query string.
   * @param {{ body?: Uint8Array, contentType?: string, signal?: AbortSignal, timeoutMs?: number, label?: string }} [options] - body, headers and cancellation.
   * @returns {Promise<{ status: number, payload: Record<string, any> }>} response status and parsed body.
   * @throws {WorkerError} when the worker is not ready, timed out or the transport failed.
   */
  async #request(path, options = {}) {
    const info = this.#worker
    if (this.#disposed) throw new WorkerError('disposed', 'The local speech worker runtime is disposed')
    if (this.#state !== 'ready' || info === null) {
      throw new WorkerError('not-ready', this.#state === 'failed' && this.#message !== undefined
        ? this.#message
        : 'The local speech worker is not running; prepare the model first')
    }
    const label = options.label ?? 'Local speech worker request'
    const timeoutMs = options.timeoutMs ?? this.#options.inferenceTimeoutMs
    const timeout = AbortSignal.timeout(timeoutMs)
    let timedOut = false
    timeout.addEventListener('abort', () => { timedOut = true }, { once: true })
    const combined = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
    /** @type {Record<string, string>} */
    const headers = { authorization: `Bearer ${info.token}` }
    if (options.contentType !== undefined) headers['content-type'] = options.contentType
    if (options.body !== undefined) headers['content-length'] = String(options.body.byteLength)
    /** @type {Response} */
    let response
    try {
      response = await this.#options.fetchImpl(`http://127.0.0.1:${info.port}${path}`, {
        method: 'POST',
        headers,
        body: options.body,
        signal: combined,
      })
    } catch (error) {
      if (options.signal !== undefined && options.signal.aborted) throw abortReasonOf(options.signal)
      if (timedOut) {
        await this.stop('timeout').catch(() => undefined)
        throw new WorkerError('timeout', `${label} timed out after ${timeoutMs} ms`)
      }
      throw new WorkerError('crash', `${label} failed: ${messageOf(error)}`, { cause: error })
    }
    const payload = await response.json().catch(() => ({}))
    if (!isPlainObject(payload)) return { status: response.status, payload: {} }
    return { status: response.status, payload }
  }

  /**
   * Wait for the worker's single readiness line, its exit, or cancellation.
   * @param {import('node:child_process').ChildProcess} child - running worker.
   * @param {AbortSignal} signal - combined caller + deadline signal.
   * @param {() => string} stderrTail - current stderr tail for diagnostics.
   * @returns {Promise<number>} loopback port.
   */
  #handshake(child, signal, stderrTail) {
    return new Promise((resolve, reject) => {
      /** @type {string} */
      let buffer = ''
      let settled = false
      const finish = (settle, value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        child.stdout?.off('data', onData)
        child.off('exit', onExit)
        child.off('error', onError)
        settle(value)
      }
      const onAbort = () => finish(reject, abortReasonOf(signal))
      const onExit = (code, signalName) => {
        const tail = stderrTail()
        finish(reject, new WorkerError('crash', `Local speech worker exited before it was ready (${signalName ?? `code ${code}`})${tail === '' ? '' : `: ${tail}`}`))
      }
      const onError = (error) => finish(reject, new WorkerError('crash', `Local speech worker could not start: ${messageOf(error)}`, { cause: error }))
      const onData = (chunk) => {
        buffer += chunk.toString('utf8')
        const newline = buffer.indexOf('\n')
        if (newline < 0) {
          if (buffer.length > MAX_READY_LINE_BYTES) {
            finish(reject, new WorkerError('protocol', `Local speech worker printed an oversized readiness line: ${buffer.slice(0, 200)}`))
          }
          return
        }
        const line = buffer.slice(0, newline).trim()
        /** @type {unknown} */
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch {
          finish(reject, new WorkerError('protocol', `Local speech worker printed an unexpected readiness line: ${line.slice(0, 200)}`))
          return
        }
        const port = isPlainObject(parsed) ? parsed.port : undefined
        if (!Number.isSafeInteger(port) || /** @type {number} */ (port) <= 0 || /** @type {number} */ (port) > 65_535) {
          finish(reject, new WorkerError('protocol', `Local speech worker reported an invalid port: ${line.slice(0, 200)}`))
          return
        }
        finish(resolve, /** @type {number} */ (port))
      }
      if (signal.aborted) {
        finish(reject, abortReasonOf(signal))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      child.stdout?.on('data', onData)
      child.once('exit', onExit)
      child.once('error', onError)
    })
  }

  /**
   * Start one worker process and wait until it accepts requests.
   * @param {{ variantId: string, variantDir: string, threads: number, vadPath?: string, maxAudioBytes?: number }} request - model layout for the worker.
   * @param {AbortSignal|undefined} signal - preparation cancellation.
   * @returns {Promise<void>} resolves when the worker is ready.
   */
  async #start(request, signal) {
    throwIfAborted(signal)
    const deadline = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; deadline.abort() }, this.#options.handshakeTimeoutMs)
    timer.unref?.()
    const combined = signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal])
    const token = randomBytes(32).toString('hex')
    const payload = {
      family: this.#options.family,
      variantId: request.variantId,
      variantDir: request.variantDir,
      config: {
        threads: request.threads,
        vadPath: request.vadPath,
        maxAudioBytes: request.maxAudioBytes,
      },
    }
    let stderrTail = ''
    /** @type {import('node:child_process').ChildProcess|undefined} */
    let child
    const kill = () => {
      try {
        if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      } catch {
        // The process is already gone; the handshake failure is the useful error.
      }
    }
    try {
      child = this.#options.forkImpl(this.#options.entryPath, [JSON.stringify(payload)], {
        env: {
          ...process.env,
          BVI_SPEECH_TOKEN: token,
          ELECTRON_RUN_AS_NODE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        serialization: 'json',
        windowsHide: true,
      })
      child.stderr?.on('data', (chunk) => {
        stderrTail += chunk.toString('utf8')
        if (stderrTail.length > MAX_STDERR_BYTES) stderrTail = stderrTail.slice(-MAX_STDERR_BYTES)
      })
      // Nothing else is expected on stdout; drain it so the worker can never block on a full pipe.
      child.stdout?.on('data', () => undefined)
      const port = await this.#handshake(child, combined, () => stderrTail.trim())
      let health
      try {
        health = await this.#options.fetchImpl(`http://127.0.0.1:${port}/health`, {
          headers: { authorization: `Bearer ${token}` },
          signal: combined,
        })
      } catch (error) {
        throwIfAborted(signal)
        throw new WorkerError('protocol', `Local speech worker health check failed: ${messageOf(error)}`, { cause: error })
      }
      if (!health.ok) throw new WorkerError('protocol', `Local speech worker health check returned HTTP ${health.status}`)
      const info = { child, port, token, variantId: request.variantId }
      this.#worker = info
      child.once('exit', (code, signalName) => {
        if (this.#worker !== info) return
        this.#worker = null
        this.#clearIdle()
        if (this.#disposed) {
          this.#setState('idle')
          this.#releaseStream()
          return
        }
        if (this.#stopping) {
          this.#releaseStream()
          return
        }
        const tail = stderrTail.trim()
        const detail = `Local speech worker exited (${signalName ?? `code ${code}`})${tail === '' ? '' : `: ${tail}`}`
        this.#options.logger(detail)
        this.#setState('failed', detail)
        this.#releaseStream()
      })
      this.#setState('ready')
      this.#scheduleIdle()
    } catch (error) {
      kill()
      this.#worker = null
      if (signal !== undefined && signal.aborted) {
        if (!this.#disposed) this.#setState('idle')
        throw abortReasonOf(signal)
      }
      if (this.#lifetime.signal.aborted) {
        if (!this.#disposed) this.#setState('idle')
        throw abortReasonOf(this.#lifetime.signal)
      }
      const failure = timedOut
        ? new WorkerError('timeout', `Local speech worker did not become ready within ${this.#options.handshakeTimeoutMs} ms${stderrTail.trim() === '' ? '' : `: ${stderrTail.trim()}`}`)
        : error instanceof WorkerError
          ? error
          : new WorkerError('crash', `Unable to start the local speech worker: ${messageOf(error)}`, { cause: error })
      if (!this.#disposed) this.#setState('failed', failure.message)
      throw failure
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Ensure a worker for this variant is running, restarting a crashed or idle one when needed.
   * @param {{ variantId: string, variantDir: string, threads: number, vadPath?: string, maxAudioBytes?: number }} request - model layout.
   * @param {AbortSignal} [signal] - preparation cancellation.
   * @returns {Promise<void>} resolves when the worker is ready.
   */
  async ensureStarted(request, signal) {
    if (this.#disposed) throw new WorkerError('disposed', 'The local speech worker runtime is disposed')
    throwIfAborted(signal)
    if (this.#lifetime.signal.aborted) throw abortReasonOf(this.#lifetime.signal)
    const allowed = signal === undefined
      ? this.#lifetime.signal
      : AbortSignal.any([signal, this.#lifetime.signal])
    if (this.#starting !== null) {
      await raceWithAbort(this.#starting, signal)
      if (this.#state === 'ready' && this.#worker?.variantId === request.variantId) return
    }
    if (this.#state === 'ready' && this.#worker !== null) {
      if (this.#worker.variantId === request.variantId) {
        this.#clearIdle()
        return
      }
      await this.stop('switch-variant')
      throwIfAborted(signal)
    }
    this.#clearIdle()
    this.#setState('starting')
    const starting = this.#start(request, allowed)
    this.#starting = starting
    try {
      await starting
    } finally {
      if (this.#starting === starting) this.#starting = null
    }
  }

  /**
   * Recognize one canonical WAV recording.
   *
   * A live streaming session owns the recognizer until it finishes or is cancelled, so a batch
   * transcription issued meanwhile waits for it instead of racing the same native model.
   * @param {{ audio: Uint8Array, language: string, signal?: AbortSignal }} request - audio and language hint.
   * @returns {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>} transcript.
   * @throws {WorkerError} when the worker is unavailable, busy, timed out or rejected the audio.
   */
  async transcribe(request) {
    const { audio, language, signal } = request
    if (this.#disposed) throw new WorkerError('disposed', 'The local speech worker runtime is disposed')
    if (this.#state !== 'ready' || this.#worker === null) {
      throw new WorkerError('not-ready', this.#state === 'failed' && this.#message !== undefined
        ? this.#message
        : 'The local speech worker is not running; prepare the model first')
    }
    if (this.#stream !== null) await this.#streamIdle(signal)
    if (this.#pending >= this.#options.maxPending) {
      throw new WorkerError('queue-full', `The local speech worker already has ${this.#pending} pending transcriptions`)
    }
    this.#pending += 1
    this.#clearIdle()
    const job = async () => {
      const { status, payload } = await this.#request(`/transcribe?language=${encodeURIComponent(language)}`, {
        body: audio,
        contentType: 'audio/wav',
        signal,
        label: 'Local transcription',
      })
      if (status === 200) {
        if (typeof payload.text !== 'string' || typeof payload.audioSeconds !== 'number' || typeof payload.inferenceSeconds !== 'number') {
          throw new WorkerError('protocol', 'Local speech worker returned an invalid transcript payload')
        }
        return { text: payload.text, audioSeconds: payload.audioSeconds, inferenceSeconds: payload.inferenceSeconds }
      }
      const detail = typeof payload.error === 'string' ? payload.error : `Local speech worker returned HTTP ${status}`
      if (status === 400 || status === 413) throw new WorkerError('invalid-input', detail)
      if (status === 429) throw new WorkerError('queue-full', detail)
      throw new WorkerError('http', detail)
    }
    const run = this.#tail.then(job, job)
    this.#tail = run.then(() => undefined, () => undefined)
    try {
      return await run
    } finally {
      this.#pending -= 1
      if (this.#pending === 0) this.#scheduleIdle()
    }
  }

  /**
   * Open one live streaming session on the X-ASR worker.
   * @param {{ language?: string, signal?: AbortSignal }} [request] - selected language and cancellation.
   * @returns {Promise<{ streamId: string }>} opaque worker session id.
   * @throws {WorkerError} when the worker is not ready or already has a live stream.
   */
  async startStream(request = {}) {
    const language = typeof request.language === 'string' && request.language !== '' ? request.language : 'auto'
    if (this.#disposed) throw new WorkerError('disposed', 'The local speech worker runtime is disposed')
    if (this.#stream !== null) throw new WorkerError('queue-full', 'A local streaming session is already active')
    const { status, payload } = await this.#request(`/stream/start?language=${encodeURIComponent(language)}`, {
      signal: request.signal,
      label: 'Local streaming start',
    })
    if (status !== 200) throw this.#streamFailure(status, payload, 'start the streaming session')
    if (typeof payload.streamId !== 'string' || payload.streamId === '') {
      throw new WorkerError('protocol', 'Local speech worker returned an invalid streaming session')
    }
    this.#stream = { id: payload.streamId, language }
    this.#clearIdle()
    return { streamId: payload.streamId }
  }

  /**
   * Push one raw PCM16LE mono 16 kHz chunk into the live session.
   * @param {string} streamId - opaque session id returned by `startStream`.
   * @param {Uint8Array} pcm - PCM16LE bytes.
   * @param {{ signal?: AbortSignal }} [request] - caller cancellation.
   * @returns {Promise<{ partial: string }>} cumulative transcript so far (may be empty).
   * @throws {WorkerError} when the session is gone or the chunk is invalid.
   */
  async pushStream(streamId, pcm, request = {}) {
    this.#requireStream(streamId)
    if (!(pcm instanceof Uint8Array) || pcm.byteLength < MIN_STREAM_CHUNK_BYTES || pcm.byteLength % 2 !== 0) {
      throw new WorkerError('invalid-input', 'Streaming audio must be a non-empty Uint8Array of whole PCM16LE samples')
    }
    if (pcm.byteLength > MAX_STREAM_CHUNK_BYTES) {
      throw new WorkerError('invalid-input', `Streaming audio chunks must not exceed ${MAX_STREAM_CHUNK_BYTES} bytes`)
    }
    const { status, payload } = await this.#request(`/stream/chunk?stream=${encodeURIComponent(streamId)}`, {
      body: pcm,
      contentType: 'application/octet-stream',
      signal: request.signal,
      label: 'Local streaming chunk',
    })
    if (status !== 200) throw this.#streamFailure(status, payload, 'push streaming audio')
    if (typeof payload.partial !== 'string') {
      throw new WorkerError('protocol', 'Local speech worker returned an invalid streaming partial')
    }
    return { partial: payload.partial }
  }

  /**
   * Finish the live session with the documented drain protocol and return the final transcript.
   * @param {string} streamId - opaque session id returned by `startStream`.
   * @param {{ signal?: AbortSignal }} [request] - caller cancellation.
   * @returns {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>} final transcript.
   * @throws {WorkerError} when the session is gone or the worker failed.
   */
  async finishStream(streamId, request = {}) {
    const stream = this.#requireStream(streamId)
    const started = performance.now()
    try {
      const { status, payload } = await this.#request(`/stream/finish?stream=${encodeURIComponent(streamId)}`, {
        signal: request.signal,
        label: 'Local streaming finish',
      })
      if (status !== 200) throw this.#streamFailure(status, payload, 'finish the streaming session')
      if (typeof payload.text !== 'string' || typeof payload.audioSeconds !== 'number' || !Number.isFinite(payload.audioSeconds)) {
        throw new WorkerError('protocol', 'Local speech worker returned an invalid streaming transcript')
      }
      return {
        text: payload.text,
        audioSeconds: payload.audioSeconds,
        inferenceSeconds: (performance.now() - started) / 1000,
      }
    } finally {
      if (this.#stream === stream) this.#releaseStream()
    }
  }

  /**
   * Cancel the live session. Tolerant: a session that is already gone answers `{ ok: false }`.
   * @param {string} streamId - opaque session id returned by `startStream`.
   * @param {{ signal?: AbortSignal }} [request] - caller cancellation.
   * @returns {Promise<{ ok: boolean }>} whether the worker acknowledged the cancel.
   * @throws {WorkerError} when the worker itself is not running.
   */
  async cancelStream(streamId, request = {}) {
    const stream = this.#stream
    if (stream === null || stream.id !== streamId) return { ok: false }
    try {
      const { status, payload } = await this.#request(`/stream/cancel?stream=${encodeURIComponent(streamId)}`, {
        signal: request.signal,
        label: 'Local streaming cancel',
      })
      if (status !== 200) throw this.#streamFailure(status, payload, 'cancel the streaming session')
      return { ok: true }
    } finally {
      if (this.#stream === stream) this.#releaseStream()
    }
  }

  /**
   * Stop the worker process (idle reclaim, variant switch, timeout or dispose).
   * @param {string} [reason] - diagnostic reason passed to the logger.
   * @returns {Promise<void>} resolves after the child process exited.
   */
  async stop(reason = 'stop') {
    this.#clearIdle()
    this.#releaseStream()
    const info = this.#worker
    if (info === null) {
      if (!this.#disposed && this.#state === 'starting') this.#setState('idle')
      return
    }
    this.#stopping = true
    this.#worker = null
    try {
      const exited = new Promise((resolve) => { info.child.once('exit', resolve) })
      info.child.kill('SIGTERM')
      const killTimer = setTimeout(() => {
        if (info.child.exitCode === null && info.child.signalCode === null) info.child.kill('SIGKILL')
      }, this.#options.graceMs)
      killTimer.unref?.()
      await exited
      clearTimeout(killTimer)
      if (reason !== 'stop') this.#options.logger(`Local speech worker stopped (${reason})`)
    } finally {
      this.#stopping = false
      if (this.#state === 'ready' || this.#state === 'starting') this.#setState('idle')
    }
  }

  /**
   * Stop the worker and refuse future starts. Idempotent.
   * @returns {Promise<void>} resolves after the worker exited.
   */
  async dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.#lifetime.abort(new Error('The local speech worker runtime was disposed'))
    this.#clearIdle()
    this.#releaseStream()
    const starting = this.#starting
    if (starting !== null) {
      try {
        await starting
      } catch {
        // The start was aborted above; the worker child is killed by its own error path.
      }
    }
    const info = this.#worker
    if (info !== null) {
      this.#worker = null
      const exited = new Promise((resolve) => { info.child.once('exit', resolve) })
      info.child.kill('SIGTERM')
      const killTimer = setTimeout(() => {
        if (info.child.exitCode === null && info.child.signalCode === null) info.child.kill('SIGKILL')
      }, this.#options.graceMs)
      killTimer.unref?.()
      await exited
      clearTimeout(killTimer)
    }
    this.#setState('idle')
    this.#listeners.clear()
  }
}

/**
 * Wait for `promise` but reject early when the caller's signal aborts.
 * @template T
 * @param {Promise<T>} promise - task to join.
 * @param {AbortSignal|undefined} signal - caller cancellation.
 * @returns {Promise<T>} the task result.
 */
function raceWithAbort(promise, signal) {
  if (signal === undefined) return promise
  if (signal.aborted) return Promise.reject(abortReasonOf(signal))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortReasonOf(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}
