/**
 * The official `ctx.speechToText` provider of one local model family.
 *
 * The provider owns everything the official seam expects for a downloadable local model:
 *
 * - `info` (id, display name, host-local location, languages, setup estimate, download origins),
 * - `preparation` — an official-word-list state machine (`unprepared`, `checking`, `downloading`,
 *   `loading`, `waking`, `ready`, `standby`, `cancelled`, `failed`) with snapshot/subscribe/
 *   prepare/cancel; preparation is idempotent per variant and one task runs at a time,
 * - `transcribe` — canonical WAV validation through the core helpers, a prepared/standby check,
 *   then one worker round-trip returning `{ text, audioSeconds, inferenceSeconds }`.
 * - `bviStreaming` — only on families whose catalog record declares `streaming: true` (X-ASR):
 *   a service-facing live session (`start({ language })` → `push/finish/cancel`) backed by the
 *   worker's private `/stream/*` routes. The batch `transcribe` path is untouched.
 *
 * The selected variant comes from the official `prepare(options)` call (`options.variant`, an
 * extension of the official type used by our service) with a fallback to the bundle's
 * `config.json` (`local[providerId].variant`), so a non-default variant also works when the
 * provider is driven directly (smoke tests, scripts).
 *
 * The second `prepare(options)` extension, `options.modelDir`, reuses a model directory the user
 * already has instead of downloading it: the provider verifies it in place through
 * `provision/import.js` and then starts the worker on that directory. Imported directories are
 * read-only for the host, and switching the source (imported ↔ managed) restarts the worker.
 *
 * All managed model files live under `<dataRoot>/<family>/<variant>/`; the shared Silero VAD model
 * lives under `<dataRoot>/_shared/`. The data root is the row's `config.dataRoot` (an absolute
 * model directory), never a guessed home directory.
 *
 * @module @ds-hu/dsh-bvi-local/provider
 */
import { isAbsolute, join, resolve } from 'node:path'
import { MAX_WAV_BYTES, ProviderError, validateWav } from '@ds-hu/dsh-bvi-core'
import { SHARED_ASSETS } from '@ds-hu/dsh-bvi-core/catalog/local.js'
import { verifyImportedVariant } from './provision/import.js'
import { downloadSourcesForVariant, ensureVariantInstalled } from './provision/install.js'
import { MAX_STREAM_CHUNK_BYTES, WorkerError, WorkerRuntime } from './worker/runtime.js'

/** Official preparation phases that describe work in progress. */
const IN_FLIGHT_PHASES = new Set(['checking', 'downloading', 'loading', 'waking', 'cancelling'])

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {unknown} value - candidate byte count.
 * @returns {number|undefined} a rounded non-negative byte count.
 */
function bytesOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined
}

/**
 * Map a worker/runtime failure onto the ProviderError taxonomy the service relays to the client.
 * @param {unknown} error - thrown value.
 * @returns {import('@ds-hu/dsh-bvi-core').ProviderError} stable provider failure.
 */
function streamFailureOf(error) {
  if (error instanceof ProviderError) return error
  const message = messageOf(error)
  const code = error instanceof WorkerError ? error.code : undefined
  switch (code) {
    case 'timeout':
      return new ProviderError('timeout', message, { cause: error })
    case 'http':
      return new ProviderError('http', message, { cause: error })
    case 'protocol':
      return new ProviderError('parse', message, { cause: error })
    case 'invalid-input':
    case 'not-ready':
    case 'queue-full':
    case 'disposed':
      return new ProviderError('unsupported', message, { cause: error })
    default:
      return new ProviderError('network', message, { cause: error })
  }
}

/** One live streaming session; the service relay forwards its three methods. */
class LocalStreamingSession {
  /** @type {'live'|'finishing'|'finished'|'failed'|'cancelled'} */
  #state = 'live'
  /** @type {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>|null} */
  #finishPromise = null

  /**
   * @param {WorkerRuntime} runtime - parent runtime of the prepared worker.
   * @param {string} streamId - opaque worker session id.
   * @param {() => void} onEnd - invoked once when the session stops holding the provider slot.
   */
  constructor(runtime, streamId, onEnd) {
    this.#runtime = runtime
    this.#streamId = streamId
    this.#onEnd = onEnd
  }

  /** @type {WorkerRuntime} */
  #runtime
  /** @type {string} */
  #streamId
  /** @type {() => void} */
  #onEnd

  /**
   * Append one PCM16LE mono 16 kHz chunk.
   * @param {Uint8Array} pcm - raw little-endian samples.
   * @returns {Promise<{ partial: string }>} cumulative transcript so far.
   * @throws {ProviderError} when the session is closed or the chunk is invalid.
   */
  async push(pcm) {
    if (this.#state !== 'live') throw new ProviderError('unsupported', 'The streaming session is not live')
    if (!(pcm instanceof Uint8Array) || pcm.byteLength < 2 || pcm.byteLength % 2 !== 0) {
      throw new ProviderError('unsupported', 'Streaming audio must be a non-empty Uint8Array of whole PCM16LE samples')
    }
    if (pcm.byteLength > MAX_STREAM_CHUNK_BYTES) {
      throw new ProviderError('unsupported', `Streaming audio chunks must not exceed ${MAX_STREAM_CHUNK_BYTES} bytes`)
    }
    try {
      return await this.#runtime.pushStream(this.#streamId, pcm)
    } catch (error) {
      throw streamFailureOf(error)
    }
  }

  /**
   * Finish the session. The first call settles the transcript; later calls join that settlement.
   * @returns {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>} final transcript.
   * @throws {ProviderError} when the session is closed or the worker failed.
   */
  finish() {
    if (this.#finishPromise !== null) return this.#finishPromise
    if (this.#state !== 'live') return Promise.reject(new ProviderError('unsupported', 'The streaming session is not live'))
    this.#state = 'finishing'
    this.#finishPromise = (async () => {
      try {
        const result = await this.#runtime.finishStream(this.#streamId)
        this.#state = 'finished'
        return result
      } catch (error) {
        this.#state = 'failed'
        throw streamFailureOf(error)
      } finally {
        this.#onEnd()
      }
    })()
    return this.#finishPromise
  }

  /**
   * Abort the session and release the worker stream. Idempotent; a finished session is untouched.
   * @returns {Promise<void>} resolves after the worker acknowledged (or after a failure was swallowed).
   */
  async cancel() {
    if (this.#state === 'cancelled' || this.#state === 'finished' || this.#state === 'failed') return
    if (this.#state === 'finishing') {
      try {
        await this.#finishPromise
      } catch {
        // A finish that already failed is reported to its caller, not to the cancelling one.
      }
      return
    }
    this.#state = 'cancelled'
    try {
      await this.#runtime.cancelStream(this.#streamId)
    } catch {
      // The worker may be gone; cancelling must still release the provider slot.
    } finally {
      this.#onEnd()
    }
  }
}

/**
 * @param {{ runtime: { segmentation: string } }} model - catalog record.
 * @returns {boolean} whether preparing this family must also install the shared VAD model.
 */
function needsVad(model) {
  return model.runtime.segmentation === 'vad' || model.runtime.segmentation === 'vad-long'
}

/**
 * One local-model provider: official metadata, preparation state machine and worker-backed
 * transcription.
 */
export class LocalProvider {
  /** @type {{ phase: string, [key: string]: any }} */
  #state = { phase: 'unprepared' }
  /** @type {Set<Function>} */
  #listeners = new Set()
  /** @type {{ variant: Record<string, any>, variantDir: string, vadPath: string|undefined, modelDir: string|undefined }|null} */
  #active = null
  /** @type {{ explicit: boolean, variantId: string|undefined, modelDir: string|undefined, downloadSource: string|undefined, controller: AbortController, promise: Promise<void> }|null} */
  #preparing = null
  /** @type {Promise<void>|null} */
  #wakePromise = null
  /** @type {LocalStreamingSession|null} */
  #stream = null
  /** @type {boolean} */
  #disposed = false

  /**
   * @param {{
   *   model: Record<string, any>,
   *   dataRoot: string,
   *   readSelectedVariant?: (providerId: string) => Promise<string|undefined>,
   *   fetchImpl?: typeof fetch,
   *   downloadTimeoutMs?: number,
   *   workerOptions?: Record<string, any>,
   *   logger?: (message: string) => void,
   * }} options - catalog record, model root and transport overrides.
   */
  constructor(options) {
    this.#options = {
      model: options.model,
      dataRoot: options.dataRoot,
      readSelectedVariant: options.readSelectedVariant ?? (async () => undefined),
      fetchImpl: options.fetchImpl,
      downloadTimeoutMs: options.downloadTimeoutMs,
      workerOptions: options.workerOptions ?? {},
      logger: options.logger ?? (() => undefined),
    }
    this.#runtime = new WorkerRuntime({
      family: this.#options.model.family,
      logger: this.#options.logger,
      ...this.#options.workerOptions,
    })
    this.#runtimeUnsubscribe = this.#runtime.subscribe(() => this.#onRuntimeChange())
    this.info = {
      id: this.#options.model.id,
      name: this.#options.model.name.zh,
      location: 'host-local',
      languages: this.#options.model.languages,
      setupEstimate: this.#options.model.setupEstimate,
      downloadSources: this.#options.model.downloadSources,
    }
    this.preparation = {
      snapshot: () => this.snapshot(),
      subscribe: (listener) => this.subscribe(listener),
      prepare: (options) => this.prepare(options),
      cancel: () => this.cancel(),
    }
    // Our own extension object: only the families that declare `streaming: true` get one, and
    // official consumers ignore it. The service checks it before accepting /stream/start.
    this.bviStreaming = this.#options.model.streaming === true
      ? { start: (options) => this.#startStream(options) }
      : undefined
  }

  /** @type {{ model: Record<string, any>, dataRoot: string, readSelectedVariant: (providerId: string) => Promise<string|undefined>, fetchImpl?: typeof fetch, downloadTimeoutMs?: number, workerOptions: Record<string, any>, logger: (message: string) => void }} */
  #options
  /** @type {WorkerRuntime} */
  #runtime
  /** @type {() => void} */
  #runtimeUnsubscribe

  /** @type {{ id: string, name: string, location: 'host-local', languages: string[], setupEstimate?: Record<string, number>, downloadSources: string[] }} */
  info

  /** @type {{ snapshot: () => { phase: string, [key: string]: any }, subscribe: (listener: () => void) => () => void, prepare: (options?: { variant?: string, modelDir?: string|null, downloadSource?: string, signal?: AbortSignal }) => Promise<void>, cancel: () => Promise<void> }} */
  preparation

  /** @type {{ start: (options?: { language?: string }) => Promise<{ push: (pcm: Uint8Array) => Promise<{ partial: string }>, finish: () => Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>, cancel: () => Promise<void> }> }|undefined} */
  bviStreaming

  /**
   * Latest official preparation state (a detached copy).
   * @returns {{ phase: string, [key: string]: any }} preparation snapshot.
   */
  snapshot() {
    return { ...this.#state }
  }

  /**
   * Observe preparation-state changes.
   * @param {() => void} listener - invalidation callback.
   * @returns {() => void} unsubscribe function.
   */
  subscribe(listener) {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /**
   * @param {{ phase: string, [key: string]: any }} state - next official state.
   * @returns {void}
   */
  #publish(state) {
    this.#state = state
    for (const listener of this.#listeners) {
      try {
        listener()
      } catch (error) {
        this.#options.logger(`bvi-local: preparation listener failed: ${messageOf(error)}`)
      }
    }
  }

  /**
   * React to worker lifecycle changes that happen outside a preparation task (idle reclaim and
   * crashes), keeping the official preparation state honest.
   * @returns {void}
   */
  #onRuntimeChange() {
    if (this.#preparing !== null || this.#wakePromise !== null) return
    const runtime = this.#runtime.snapshot()
    if (runtime.state === 'failed') {
      this.#publish({
        phase: 'failed',
        message: runtime.message ?? 'The local speech worker stopped unexpectedly',
        variant: this.#active?.variant.id,
      })
    } else if (runtime.state === 'idle' && this.#state.phase === 'ready') {
      this.#publish({ phase: 'standby', variant: this.#active?.variant.id })
    }
  }

  /**
   * Resolve the variant a preparation task should install.
   * @param {{ explicit: boolean, variantId: string|undefined }} task - preparation task.
   * @returns {Promise<Record<string, any>>} catalog variant.
   * @throws {Error} when the explicitly requested variant does not exist.
   */
  async #resolveVariant(task) {
    const model = this.#options.model
    if (task.explicit) {
      const variant = model.variants.find((entry) => entry.id === task.variantId)
      if (variant === undefined) throw new Error(`Unknown local model variant: ${model.id}/${String(task.variantId)}`)
      return variant
    }
    let selected
    try {
      selected = await this.#options.readSelectedVariant(model.id)
    } catch (error) {
      this.#options.logger(`bvi-local: unable to read the selected variant of ${model.id}: ${messageOf(error)}`)
    }
    const found = model.variants.find((entry) => entry.id === selected)
    return found ?? model.variants.find((entry) => entry.id === model.defaultVariant) ?? model.variants[0]
  }

  /**
   * Reject a download origin the selected variant cannot be fetched from.
   * @param {Record<string, any>} variant - catalog variant.
   * @param {string|undefined} source - origin chosen by the user.
   * @returns {void}
   * @throws {Error} when the source is unknown or cannot serve this variant.
   */
  #assertDownloadSource(variant, source) {
    if (source === undefined) return
    if (!this.#options.model.downloadSources.includes(source)) {
      throw new Error(`Unknown download source for ${this.#options.model.id}: ${source}`)
    }
    if (!downloadSourcesForVariant(this.#options.model, variant).includes(source)) {
      throw new Error(`Variant ${variant.id} of ${this.#options.model.id} is not available from ${source}`)
    }
  }

  /**
   * Validate and normalize the `modelDir` preparation extension.
   * @param {unknown} value - requested model directory; `null` forces the managed download and
   *   `undefined` keeps the current source while the provider is ready or standing by.
   * @returns {string|null|undefined} normalized absolute directory, `null` for the managed
   *   download, or `undefined` when the caller did not choose a source.
   * @throws {Error} when the value is not a non-empty absolute directory path without NUL bytes.
   */
  #resolveModelDir(value) {
    if (value === undefined) return undefined
    if (value === null) return null
    if (typeof value !== 'string') throw new Error(`${this.#options.model.id}: modelDir must be an absolute directory path`)
    const trimmed = value.trim()
    if (trimmed === '') throw new Error(`${this.#options.model.id}: modelDir must be a non-empty absolute path`)
    if (trimmed.includes('\0')) throw new Error(`${this.#options.model.id}: modelDir must not contain NUL bytes`)
    if (!isAbsolute(trimmed)) throw new Error(`${this.#options.model.id}: modelDir must be an absolute path: ${trimmed}`)
    return resolve(trimmed)
  }

  /**
   * Map an installation progress event onto the official preparation state.
   * @param {Record<string, any>} progress - installation event.
   * @returns {void}
   */
  #publishInstallProgress(progress) {
    const variant = this.#preparing?.variantId
    switch (progress.phase) {
      case 'checking':
        this.#publish({ phase: 'checking', step: progress.step ?? 'check', startedAt: Date.now(), variant })
        return
      case 'downloading':
        this.#publish({
          phase: 'downloading',
          step: progress.step,
          resource: typeof progress.resource === 'string' ? progress.resource : this.#options.model.name.zh,
          completedBytes: bytesOf(progress.completedBytes) ?? 0,
          totalBytes: bytesOf(progress.totalBytes),
          variant,
        })
        return
      case 'extracting':
        this.#publish({
          phase: 'loading',
          step: 'model',
          resource: typeof progress.resource === 'string' ? progress.resource : this.#options.model.name.zh,
          completedBytes: bytesOf(progress.completedBytes) ?? 0,
          totalBytes: bytesOf(progress.totalBytes),
          startedAt: Date.now(),
          variant,
        })
        return
      case 'verifying':
        this.#publish({ phase: 'checking', step: 'verify', startedAt: Date.now(), variant })
        return
      default:
        return
    }
  }

  /**
   * Install (or verify an imported) variant and start its worker, publishing official phases as it
   * goes.
   *
   * A source switch (managed download ↔ imported directory) and a variant switch both stop the
   * previous worker before the new layout is prepared, because the worker process pins the model
   * files it was started with.
   * @param {{ explicit: boolean, variantId: string|undefined, modelDir: string|undefined, downloadSource: string|undefined, controller: AbortController }} task - preparation task.
   * @returns {Promise<void>} resolves when the state is terminal (`ready`, `failed` or `cancelled`).
   */
  async #runPreparation(task) {
    const model = this.#options.model
    let variant
    try {
      variant = await this.#resolveVariant(task)
      task.variantId = variant.id
      if (task.controller.signal.aborted) throw task.controller.signal.reason
      const modelDir = task.modelDir
      if (modelDir === undefined) {
        this.#assertDownloadSource(variant, task.downloadSource)
        this.#publish({ phase: 'checking', step: 'check', startedAt: Date.now(), variant: variant.id })
      } else {
        this.#publish({ phase: 'checking', step: 'import', startedAt: Date.now(), variant: variant.id })
      }
      const active = this.#active
      if (this.#runtime.snapshot().state === 'ready' && active !== null) {
        const sourceChanged = active.modelDir !== modelDir
        if (active.variant.id !== variant.id || sourceChanged) {
          await this.#runtime.stop(sourceChanged ? 'source-switch' : 'variant-switch')
        }
      }
      const vadAsset = needsVad(model) ? SHARED_ASSETS.vad : undefined
      /** @type {{ variantDir: string, files: Map<string, string>, vadPath: string|undefined }} */
      let install
      if (modelDir === undefined) {
        install = await ensureVariantInstalled({
          root: this.#options.dataRoot,
          model,
          variant,
          vadAsset,
          downloadSource: task.downloadSource,
          signal: task.controller.signal,
          onProgress: (progress) => this.#publishInstallProgress(progress),
          fetchImpl: this.#options.fetchImpl,
          downloadTimeoutMs: this.#options.downloadTimeoutMs,
        })
      } else {
        install = await verifyImportedVariant({
          root: this.#options.dataRoot,
          model,
          variant,
          vadAsset,
          directory: modelDir,
          signal: task.controller.signal,
          onProgress: (progress) => this.#publishInstallProgress(progress),
          fetchImpl: this.#options.fetchImpl,
          downloadTimeoutMs: this.#options.downloadTimeoutMs,
        })
      }
      if (task.controller.signal.aborted) throw task.controller.signal.reason
      this.#publish({ phase: 'loading', step: 'load', startedAt: Date.now(), variant: variant.id })
      await this.#runtime.ensureStarted({
        variantId: variant.id,
        variantDir: install.variantDir,
        threads: model.runtime.threads,
        vadPath: install.vadPath,
        maxAudioBytes: MAX_WAV_BYTES,
      }, task.controller.signal)
      if (task.controller.signal.aborted) throw task.controller.signal.reason
      this.#active = { variant, variantDir: install.variantDir, vadPath: install.vadPath, modelDir }
      this.#publish({ phase: 'ready', variant: variant.id })
    } catch (error) {
      const cancelled = task.controller.signal.aborted
      if (!cancelled) this.#options.logger(`bvi-local: preparing ${model.id} failed: ${messageOf(error)}`)
      try {
        await this.#runtime.stop('prepare-failed')
      } catch {
        // The worker is already gone; the preparation error is the useful one.
      }
      if (cancelled) this.#publish({ phase: 'cancelled', variant: task.variantId })
      else this.#publish({ phase: 'failed', message: messageOf(error), variant: task.variantId })
    }
  }

  /**
   * Start (or join) preparation of one variant.
   *
   * Idempotent when the requested variant is already prepared or being prepared. A second call
   * that asks for a *different* variant (or a different model source) while one is in flight is
   * rejected instead of silently joining the wrong work.
   *
   * `options.modelDir` selects where the model files come from: a string is an absolute directory
   * that is verified in place, `null` forces the managed download under `dataRoot`, and an omitted
   * value keeps the current source as long as the provider is ready or standing by.
   * @param {{ variant?: string, modelDir?: string|null, downloadSource?: string, signal?: AbortSignal }} [options] - official options
   *   plus our `variant` and `modelDir` extensions.
   * @returns {Promise<void>} resolves when the preparation task reaches a terminal phase; it never
   *   rejects (failures are published as the official `failed` state).
   * @throws {Error} when the provider was disposed, the requested variant or directory is invalid,
   *   or another variant/source is already being prepared.
   */
  prepare(options = {}) {
    if (this.#disposed) throw new Error(`bvi-local: provider ${this.#options.model.id} is disposed`)
    const requested = typeof options.variant === 'string' && options.variant !== '' ? options.variant : undefined
    if (requested !== undefined && !this.#options.model.variants.some((entry) => entry.id === requested)) {
      throw new Error(`Unknown local model variant: ${this.#options.model.id}/${requested}`)
    }
    const modelDir = this.#resolveModelDir(options.modelDir)
    // The effective source: an imported directory, or undefined for the managed download. The raw
    // value still distinguishes "keep the current source" (undefined) from "force managed" (null).
    const requestedDir = modelDir === null ? undefined : modelDir
    const current = this.#preparing
    if (current !== null) {
      if (requested !== undefined && current.variantId !== undefined && current.variantId !== requested) {
        throw new Error(`${this.#options.model.id}: ${current.variantId} is already being prepared; cancel it first`)
      }
      if (modelDir !== undefined && requestedDir !== current.modelDir) {
        throw new Error(`${this.#options.model.id}: another model source is already being prepared; cancel it first`)
      }
      return current.promise
    }
    if (this.#state.phase === 'ready' || this.#state.phase === 'standby') {
      const active = this.#active
      if (active !== null && (requested === undefined || requested === active.variant.id)) {
        if (modelDir === undefined) return Promise.resolve()
        if (requestedDir === active.modelDir) return Promise.resolve()
      }
    }
    const controller = new AbortController()
    /** @type {{ explicit: boolean, variantId: string|undefined, modelDir: string|undefined, downloadSource: string|undefined, controller: AbortController, promise: Promise<void> }} */
    const task = {
      explicit: requested !== undefined,
      variantId: requested,
      modelDir: requestedDir,
      downloadSource: typeof options.downloadSource === 'string' && options.downloadSource !== '' ? options.downloadSource : undefined,
      controller,
      promise: Promise.resolve(),
    }
    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        controller.abort(options.signal.reason)
      } else {
        options.signal.addEventListener('abort', () => { controller.abort(options.signal?.reason) }, { once: true })
      }
    }
    this.#preparing = task
    task.promise = this.#runPreparation(task).finally(() => {
      if (this.#preparing === task) this.#preparing = null
    })
    return task.promise
  }

  /**
   * Cancel the active preparation task and wait until its resources settle.
   * @returns {Promise<void>} resolves when the state is `cancelled` (or after the final failure).
   */
  async cancel() {
    const task = this.#preparing
    if (task === null) return
    if (IN_FLIGHT_PHASES.has(this.#state.phase)) {
      this.#publish({ ...this.#state, phase: 'cancelling', startedAt: Date.now() })
    }
    task.controller.abort(new Error('Local model preparation was cancelled'))
    try {
      await task.promise
    } catch {
      // Preparation resolves instead of rejecting; this guard keeps cancel() total.
    }
  }

  /**
   * Wake a worker that was reclaimed after the idle timeout.
   * @param {{ variant: Record<string, any>, variantDir: string, vadPath: string|undefined, modelDir: string|undefined }} active - installed layout.
   * @returns {Promise<void>} resolves when the worker is ready again.
   */
  async #wake(active) {
    if (this.#wakePromise !== null) return await this.#wakePromise
    const model = this.#options.model
    this.#publish({ phase: 'waking', startedAt: Date.now(), variant: active.variant.id })
    const promise = (async () => {
      try {
        await this.#runtime.ensureStarted({
          variantId: active.variant.id,
          variantDir: active.variantDir,
          threads: model.runtime.threads,
          vadPath: active.vadPath,
          maxAudioBytes: MAX_WAV_BYTES,
        })
        this.#publish({ phase: 'ready', variant: active.variant.id })
      } catch (error) {
        this.#publish({ phase: 'failed', message: messageOf(error), variant: active.variant.id })
        throw error
      } finally {
        this.#wakePromise = null
      }
    })()
    this.#wakePromise = promise
    return await promise
  }

  /**
   * Open a live streaming session for the service relay.
   *
   * The catalog flag `streaming: true` is what lets the service offer this; an unprepared
   * provider, an in-flight preparation or a second concurrent session are rejected with the
   * ProviderError taxonomy. A reclaimed (standby) worker is woken exactly like the batch path.
   * @param {{ language?: string }} [options] - selected language, already validated by the caller.
   * @returns {Promise<{ push: (pcm: Uint8Array) => Promise<{ partial: string }>, finish: () => Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>, cancel: () => Promise<void> }>} live session handle.
   * @throws {ProviderError} when streaming cannot start.
   */
  async #startStream(options = {}) {
    const model = this.#options.model
    if (this.#disposed) throw new ProviderError('unsupported', `bvi-local: provider ${model.id} is disposed`)
    if (this.#preparing !== null) throw new ProviderError('unsupported', `${model.name.zh} is still being prepared; wait until it is ready`)
    if (this.#stream !== null) throw new ProviderError('unsupported', `${model.name.zh} already has an active streaming session`)
    const active = this.#active
    if (active === null) throw new ProviderError('unsupported', `${model.name.zh} is not prepared; download the model first`)
    if (this.#state.phase !== 'ready' && this.#state.phase !== 'standby') {
      throw new ProviderError('unsupported', this.#state.phase === 'failed'
        ? `${model.name.zh} is unavailable: ${typeof this.#state.message === 'string' ? this.#state.message : 'the local speech worker stopped'}`
        : `${model.name.zh} is not prepared; download the model first`)
    }
    const language = typeof options.language === 'string' && options.language !== '' ? options.language : 'auto'
    if (!model.languages.includes(language)) {
      throw new ProviderError('unsupported', `${model.name.zh} does not support language: ${language}`)
    }
    try {
      if (this.#runtime.snapshot().state !== 'ready') await this.#wake(active)
      const { streamId } = await this.#runtime.startStream({ language })
      const session = new LocalStreamingSession(this.#runtime, streamId, () => {
        if (this.#stream === session) this.#stream = null
      })
      this.#stream = session
      return {
        push: (pcm) => session.push(pcm),
        finish: () => session.finish(),
        cancel: () => session.cancel(),
      }
    } catch (error) {
      throw streamFailureOf(error)
    }
  }

  /**
   * Recognize one recording through the prepared worker.
   * @param {{ audio: Uint8Array, language?: string }} input - official speech input.
   * @param {AbortSignal} [signal] - caller cancellation.
   * @returns {Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>} transcript.
   * @throws {import('@ds-hu/dsh-bvi-core').WavError} when the audio is not canonical intake.
   * @throws {Error} when no model is prepared or the worker cannot run.
   */
  async transcribe(input, signal) {
    const model = this.#options.model
    // Validating here keeps every malformed payload out of the worker process.
    validateWav(input?.audio)
    if (this.#disposed) throw new Error(`bvi-local: provider ${model.id} is disposed`)
    if (this.#preparing !== null) throw new Error(`${model.name.zh} is still being prepared; wait until it is ready`)
    const active = this.#active
    if (active === null) throw new Error(`${model.name.zh} is not prepared; download the model first`)
    const runtime = this.#runtime.snapshot()
    if (this.#state.phase !== 'ready' && this.#state.phase !== 'standby') {
      throw new Error(this.#state.phase === 'failed'
        ? `${model.name.zh} is unavailable: ${typeof this.#state.message === 'string' ? this.#state.message : 'the local speech worker stopped'}`
        : `${model.name.zh} is not prepared; download the model first`)
    }
    if (runtime.state !== 'ready') await this.#wake(active)
    if (signal !== undefined) signal.throwIfAborted()
    const language = typeof input?.language === 'string' && input.language !== '' ? input.language : 'auto'
    const result = await this.#runtime.transcribe({ audio: /** @type {Uint8Array} */ (input?.audio), language, signal })
    return {
      text: result.text,
      audioSeconds: result.audioSeconds,
      inferenceSeconds: result.inferenceSeconds,
    }
  }

  /**
   * Stop the worker and refuse future calls. Idempotent; called from the registration disposer.
   * @returns {Promise<void>} resolves after every resource settled.
   */
  async dispose() {
    if (this.#disposed) return
    this.#disposed = true
    const task = this.#preparing
    if (task !== null) {
      task.controller.abort(new Error('Local speech provider unloaded'))
      try {
        await task.promise
      } catch {
        // Preparation resolves instead of rejecting.
      }
    }
    if (this.#wakePromise !== null) {
      try {
        await this.#wakePromise
      } catch {
        // The worker is being torn down anyway.
      }
    }
    const stream = this.#stream
    if (stream !== null) {
      try {
        await stream.cancel()
      } catch {
        // The worker is being torn down anyway.
      }
      this.#stream = null
    }
    await this.#runtime.dispose()
    this.#runtimeUnsubscribe()
    this.#listeners.clear()
  }
}

/**
 * Build one local provider from a catalog record.
 * @param {{
 *   model: Record<string, any>,
 *   dataRoot: string,
 *   readSelectedVariant?: (providerId: string) => Promise<string|undefined>,
 *   fetchImpl?: typeof fetch,
 *   downloadTimeoutMs?: number,
 *   workerOptions?: Record<string, any>,
 *   logger?: (message: string) => void,
 * }} options - catalog record, model root and transport overrides.
 * @returns {LocalProvider} provider implementing the official seam.
 */
export function createLocalProvider(options) {
  return new LocalProvider(options)
}

/**
 * Directory of one variant inside the model root (exported for scripts and diagnostics).
 * @param {string} dataRoot - model root.
 * @param {{ family: string }} model - catalog record.
 * @param {{ id: string }} variant - catalog variant.
 * @returns {string} absolute variant directory.
 */
export function providerVariantDirectory(dataRoot, model, variant) {
  return join(dataRoot, model.family, variant.id)
}
