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
   * @returns {{ state: 'idle'|'starting'|'ready'|'failed', message?: string }} latest runtime state.
   */
  snapshot() {
    return this.#message === undefined ? { state: this.#state } : { state: this.#state, message: this.#message }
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
    if (!(idleTimeoutMs > 0) || this.#disposed || this.#state !== 'ready' || this.#pending > 0) return
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = undefined
      if (this.#state !== 'ready' || this.#pending > 0) return
      void this.stop('idle').catch(() => undefined)
    }, idleTimeoutMs)
    this.#idleTimer.unref?.()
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
          return
        }
        if (this.#stopping) return
        const tail = stderrTail.trim()
        const detail = `Local speech worker exited (${signalName ?? `code ${code}`})${tail === '' ? '' : `: ${tail}`}`
        this.#options.logger(detail)
        this.#setState('failed', detail)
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
   * @param {{ audio: Uint8Array, language: string, signal?: AbortSignal }} request - audio and language hint.
   * @returns {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>} transcript.
   * @throws {WorkerError} when the worker is unavailable, busy, timed out or rejected the audio.
   */
  async transcribe(request) {
    const { audio, language, signal } = request
    if (this.#disposed) throw new WorkerError('disposed', 'The local speech worker runtime is disposed')
    const info = this.#worker
    if (this.#state !== 'ready' || info === null) {
      throw new WorkerError('not-ready', this.#state === 'failed' && this.#message !== undefined
        ? this.#message
        : 'The local speech worker is not running; prepare the model first')
    }
    if (this.#pending >= this.#options.maxPending) {
      throw new WorkerError('queue-full', `The local speech worker already has ${this.#pending} pending transcriptions`)
    }
    this.#pending += 1
    this.#clearIdle()
    const timeout = AbortSignal.timeout(this.#options.inferenceTimeoutMs)
    let timedOut = false
    timeout.addEventListener('abort', () => { timedOut = true }, { once: true })
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const url = `http://127.0.0.1:${info.port}/transcribe?language=${encodeURIComponent(language)}`
    const job = async () => {
      combined.throwIfAborted()
      let response
      try {
        response = await this.#options.fetchImpl(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${info.token}`,
            'content-type': 'audio/wav',
            'content-length': String(audio.byteLength),
          },
          body: audio,
          signal: combined,
        })
      } catch (error) {
        if (signal !== undefined && signal.aborted) throw abortReasonOf(signal)
        if (timedOut) {
          await this.stop('timeout').catch(() => undefined)
          throw new WorkerError('timeout', `Local transcription timed out after ${this.#options.inferenceTimeoutMs} ms`)
        }
        throw new WorkerError('crash', `Local speech worker request failed: ${messageOf(error)}`, { cause: error })
      }
      /** @type {Record<string, any>} */
      const payload = await response.json().catch(() => ({}))
      if (response.status === 200) {
        if (typeof payload.text !== 'string' || typeof payload.audioSeconds !== 'number' || typeof payload.inferenceSeconds !== 'number') {
          throw new WorkerError('protocol', 'Local speech worker returned an invalid transcript payload')
        }
        return { text: payload.text, audioSeconds: payload.audioSeconds, inferenceSeconds: payload.inferenceSeconds }
      }
      const detail = typeof payload.error === 'string' ? payload.error : `Local speech worker returned HTTP ${response.status}`
      if (response.status === 400 || response.status === 413) throw new WorkerError('invalid-input', detail)
      if (response.status === 429) throw new WorkerError('queue-full', detail)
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
   * Stop the worker process (idle reclaim, variant switch, timeout or dispose).
   * @param {string} [reason] - diagnostic reason passed to the logger.
   * @returns {Promise<void>} resolves after the child process exited.
   */
  async stop(reason = 'stop') {
    this.#clearIdle()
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
