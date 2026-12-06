/**
 * Variant installation: verify, download, unpack and publish the files one model variant needs.
 *
 * The installation layer is the only writer of the model tree. It reuses already verified files,
 * downloads per-file HuggingFace sources or one release archive, unpacks archive-only variants,
 * installs the shared Silero VAD model when a family segments audio, and finally checks that every
 * pinned file is present with the expected size. Progress is reported as a sequence of small
 * state events (checking / downloading / extracting / verifying) that the provider maps onto the
 * official preparation phases; byte totals always describe the exact amount still to download.
 *
 * One installation per destination runs at a time: concurrent callers join the running task and
 * share its progress, and the underlying work is aborted only when every waiter has gone away.
 *
 * @module @ds-hu/dsh-bvi-local/provision/install
 */
import { basename, dirname, join } from 'node:path'
import { mkdir, rm, stat } from 'node:fs/promises'
import { downloadAsset, verifyAsset } from './download.js'
import { extractArchive, variantFilePath } from './archive.js'

/** Shared VAD asset lives in one place for every family. */
const SHARED_DIRECTORY = '_shared'
/** Downloaded release archives are cached by digest until unpacked. */
const ARCHIVE_DIRECTORY = '_archives'

/**
 * One failed installation, carrying a stable machine code.
 */
export class InstallError extends Error {
  /**
   * @param {'verify'|'archive'|'download'|'layout'} code - stable code.
   * @param {string} message - human-readable explanation.
   * @param {ErrorOptions} [options] - native error options.
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'InstallError'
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
  const error = new Error('The installation was cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * Absolute directory that holds one variant's model files.
 * @param {string} root - model root (`config.dataRoot`).
 * @param {{ family: string }} model - catalog record.
 * @param {{ id: string }} variant - catalog variant.
 * @returns {string} absolute variant directory.
 */
export function variantDirectory(root, model, variant) {
  return join(root, model.family, variant.id)
}

/**
 * Absolute path of one shared asset (currently only the Silero VAD model).
 * @param {string} root - model root.
 * @param {{ name: string }} asset - shared-asset record.
 * @returns {string} absolute asset path.
 */
export function sharedAssetPath(root, asset) {
  return join(root, SHARED_DIRECTORY, asset.name)
}

/**
 * Absolute cache path for one release archive, keyed by its pinned digest.
 * @param {string} root - model root.
 * @param {{ sha256: string }} archive - archive identity.
 * @returns {string} absolute archive path.
 */
export function archiveCachePath(root, archive) {
  return join(root, ARCHIVE_DIRECTORY, `${archive.sha256}.zip`)
}

/**
 * Map every expected catalog file of one variant to its absolute installed path.
 * @param {string} root - model root.
 * @param {{ family: string }} model - catalog record.
 * @param {{ id: string, files: Array<{ relativePath: string }> }} variant - catalog variant.
 * @returns {Map<string, string>} relative catalog path -> absolute path.
 */
export function installedFilePaths(root, model, variant) {
  const directory = variantDirectory(root, model, variant)
  /** @type {Map<string, string>} */
  const paths = new Map()
  for (const file of variant.files) paths.set(file.relativePath, variantFilePath(directory, file.relativePath))
  return paths
}

/** HuggingFace file URLs are served by either pinned HF host through a path rewrite. */
const HUGGING_FACE_ORIGINS = new Set(['https://huggingface.co', 'https://hf-mirror.com'])

/**
 * Origins that can serve the selected variant.
 *
 * Per-file HuggingFace variants are reachable from both pinned HF hosts (the downloader rewrites
 * the URL path onto the chosen origin), while an archive variant is only reachable from the host
 * that publishes the release asset. The result keeps the catalog order so the UI's source picker
 * is stable.
 * @param {{ downloadSources?: string[] }} model - catalog record.
 * @param {{ files?: Array<{ url?: string }>, archive?: { url: string } }} variant - catalog variant.
 * @returns {string[]} applicable origins in catalog order.
 */
export function downloadSourcesForVariant(model, variant) {
  /** @type {Set<string>} */
  const fileOrigins = new Set()
  for (const file of variant.files ?? []) {
    if (typeof file.url === 'string' && file.url !== '') fileOrigins.add(new URL(file.url).origin)
  }
  const archiveOrigin = variant.archive === undefined ? undefined : new URL(variant.archive.url).origin
  return (model.downloadSources ?? []).filter((source) => {
    let origin
    try {
      origin = new URL(source).origin
    } catch {
      return false
    }
    if (archiveOrigin !== undefined && origin === archiveOrigin) return true
    if (fileOrigins.has(origin)) return true
    return HUGGING_FACE_ORIGINS.has(origin) && [...fileOrigins].some((fileOrigin) => HUGGING_FACE_ORIGINS.has(fileOrigin))
  })
}

/**
 * @template T
 * @param {string} key - destination key of the single-flight task.
 * @param {(signal: AbortSignal, report: (progress: Record<string, any>) => void) => Promise<T>} run - installation work; `report` forwards progress to every waiting caller.
 * @param {{ signal?: AbortSignal, onProgress?: (progress: Record<string, any>) => void }} options - caller cancellation and progress listener.
 * @returns {Promise<T>} result shared by every caller of the same destination.
 */
const active = new Map()

async function joinSingleFlight(key, run, options = {}) {
  /** @type {{ controller: AbortController, listeners: Set<Function>, waiters: number, promise: Promise<any> }} */
  let entry = active.get(key)
  if (entry === undefined) {
    const created = {
      controller: new AbortController(),
      listeners: new Set(),
      waiters: 0,
      /** @type {Promise<any>} */
      promise: Promise.resolve(),
    }
    /* c8 ignore next 3 -- broadcast runs only while a caller waits on the shared task */
    const report = (progress) => {
      for (const listener of created.listeners) listener(progress)
    }
    created.promise = (async () => {
      try {
        return await run(created.controller.signal, report)
      } finally {
        if (active.get(key) === created) active.delete(key)
      }
    })()
    // A caller may abort before joining; keep the shared task from becoming an unhandled rejection.
    void created.promise.catch(() => undefined)
    active.set(key, created)
    entry = created
  }
  const task = entry
  task.waiters += 1
  const listener = options.onProgress
  if (listener !== undefined) task.listeners.add(listener)
  const signal = options.signal
  const aborted = new Promise((_, reject) => {
    if (signal === undefined) return
    if (signal.aborted) {
      reject(abortReasonOf(signal))
      return
    }
    const onAbort = () => reject(abortReasonOf(/** @type {AbortSignal} */ (signal)))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([task.promise, aborted])
  } finally {
    task.waiters -= 1
    if (listener !== undefined) task.listeners.delete(listener)
    if (task.waiters === 0 && !task.controller.signal.aborted) {
      task.controller.abort(new Error('Model installation cancelled'))
    }
  }
}

/**
 * Make one shared asset available and verified, joining a concurrent installation of the same
 * destination when one is already running.
 * @param {{
 *   root: string,
 *   asset: { name: string, bytes: number, sha256: string, url?: string, mirrorURL?: string },
 *   signal?: AbortSignal,
 *   onProgress?: (progress: Record<string, any>) => void,
 *   fetchImpl?: typeof fetch,
 *   downloadTimeoutMs?: number,
 * }} options - shared asset request.
 * @returns {Promise<string>} verified asset path.
 */
export async function ensureSharedAsset(options) {
  const { root, asset, signal } = options
  const destination = sharedAssetPath(root, asset)
  throwIfAborted(signal)
  if (await verifyAsset(destination, asset, signal)) return destination
  const key = `shared:${root}:${asset.sha256}`
  return await joinSingleFlight(key, async (installSignal, report) => {
    await mkdir(dirname(destination), { recursive: true })
    if (!(await verifyAsset(destination, asset, installSignal))) {
      await downloadAsset({
        asset,
        destination,
        resource: asset.name,
        signal: installSignal,
        onProgress: report,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.downloadTimeoutMs,
      })
    }
    return destination
  }, { signal, onProgress: options.onProgress })
}

/**
 * Verify every pinned file of a variant and report which ones are missing.
 * @param {{ root: string, model: { family: string }, variant: { id: string, files: Array<{ relativePath: string, bytes: number, sha256: string }> } }} options - variant identity.
 * @param {AbortSignal} [signal] - cancellation signal.
 * @returns {Promise<{ complete: boolean, missing: Array<{ relativePath: string, bytes: number, sha256: string }> }>} verification result.
 */
export async function verifyVariant({ root, model, variant }, signal) {
  throwIfAborted(signal)
  const paths = installedFilePaths(root, model, variant)
  /** @type {Array<{ relativePath: string, bytes: number, sha256: string }>} */
  const missing = []
  for (const file of variant.files) {
    if (!(await verifyAsset(/** @type {string} */ (paths.get(file.relativePath)), file, signal))) missing.push(file)
  }
  return { complete: missing.length === 0, missing }
}

/**
 * Perform the installation work for one variant.
 * @param {{
 *   root: string,
 *   model: { family: string, downloadSources?: string[] },
 *   variant: { id: string, bytes: number, files: Array<{ relativePath: string, bytes: number, sha256: string, url?: string, mirrorURL?: string }>, archive?: { url: string, bytes: number, sha256: string, innerLayout: Record<string, string> } },
 *   vadAsset?: { name: string, bytes: number, sha256: string, url?: string, mirrorURL?: string },
 *   sources?: readonly string[],
 *   signal: AbortSignal,
 *   onProgress: (progress: Record<string, any>) => void,
 *   fetchImpl?: typeof fetch,
 *   downloadTimeoutMs?: number,
 * }} options - installation request.
 * @returns {Promise<{ variantDir: string, files: Map<string, string>, vadPath: string|undefined }>} installed layout.
 */
async function performInstall(options) {
  const { root, model, variant, vadAsset, sources, signal, onProgress } = options
  const destination = variantDirectory(root, model, variant)
  const paths = installedFilePaths(root, model, variant)

  onProgress({ phase: 'checking', step: 'model' })
  /** @type {Array<{ relativePath: string, bytes: number, sha256: string }>} */
  const missing = []
  for (const file of variant.files) {
    if (!(await verifyAsset(/** @type {string} */ (paths.get(file.relativePath)), file, signal))) missing.push(file)
  }
  const vadDestination = vadAsset === undefined ? undefined : sharedAssetPath(root, vadAsset)
  const needVad = vadDestination !== undefined && !(await verifyAsset(vadDestination, /** @type {any} */ (vadAsset), signal))
  if (missing.length === 0 && !needVad) {
    onProgress({ phase: 'verifying', step: 'verify' })
    return { variantDir: destination, files: paths, vadPath: vadDestination }
  }

  /** @type {Array<{ kind: 'file'|'archive'|'vad', asset: any, destination: string, label: string }>} */
  const actions = []
  if (missing.length > 0) {
    if (variant.archive !== undefined) {
      actions.push({
        kind: 'archive',
        asset: variant.archive,
        destination: archiveCachePath(root, variant.archive),
        label: basename(new URL(variant.archive.url).pathname),
      })
    } else {
      for (const file of missing) {
        actions.push({
          kind: 'file',
          asset: file,
          destination: /** @type {string} */ (paths.get(file.relativePath)),
          label: file.relativePath,
        })
      }
    }
  }
  if (needVad) {
    actions.push({ kind: 'vad', asset: vadAsset, destination: /** @type {string} */ (vadDestination), label: /** @type {any} */ (vadAsset).name })
  }
  const totalBytes = actions.reduce((sum, action) => sum + action.asset.bytes, 0)
  let completedBefore = 0
  for (const action of actions) {
    throwIfAborted(signal)
    const report = (progress) => onProgress({
      phase: 'downloading',
      step: action.kind === 'vad' ? 'vad' : 'model',
      resource: action.label,
      completedBytes: completedBefore + progress.completedBytes,
      totalBytes,
    })
    if (action.kind === 'vad') {
      await ensureSharedAsset({
        root,
        asset: action.asset,
        signal,
        onProgress: report,
        fetchImpl: options.fetchImpl,
        downloadTimeoutMs: options.downloadTimeoutMs,
      })
    } else {
      await downloadAsset({
        asset: action.asset,
        destination: action.destination,
        resource: action.label,
        signal,
        onProgress: report,
        sources: action.kind === 'vad' ? undefined : sources,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.downloadTimeoutMs,
      })
    }
    completedBefore += action.asset.bytes
    onProgress({ phase: 'downloading', step: action.kind === 'vad' ? 'vad' : 'model', resource: action.label, completedBytes: completedBefore, totalBytes })
  }

  const archiveAction = actions.find((action) => action.kind === 'archive')
  if (variant.archive !== undefined && archiveAction !== undefined) {
    onProgress({ phase: 'extracting', step: 'model', resource: archiveAction.label, completedBytes: 0, totalBytes: variant.bytes })
    await extractArchive({
      archivePath: archiveAction.destination,
      innerLayout: variant.archive.innerLayout,
      files: variant.files,
      destination,
      signal,
      onProgress: (progress) => onProgress({
        phase: 'extracting',
        step: 'model',
        resource: progress.relativePath,
        completedBytes: progress.completedBytes,
        totalBytes: progress.totalBytes,
      }),
    })
    await rm(archiveAction.destination, { force: true })
  }

  onProgress({ phase: 'verifying', step: 'verify' })
  for (const file of variant.files) {
    const path = /** @type {string} */ (paths.get(file.relativePath))
    let info
    try {
      info = await stat(path)
    } catch (error) {
      throw new InstallError('verify', `Installed file is missing: ${file.relativePath}`, { cause: error })
    }
    if (!info.isFile() || info.size !== file.bytes) {
      throw new InstallError('verify', `Installed file has the wrong size: ${file.relativePath}`)
    }
  }
  if (vadDestination !== undefined && !(await verifyAsset(vadDestination, /** @type {any} */ (vadAsset), signal))) {
    throw new InstallError('verify', `Shared VAD asset failed verification: ${String(/** @type {any} */ (vadAsset).name)}`)
  }
  onProgress({ phase: 'verifying', step: 'verify', completedBytes: 0, totalBytes: 0 })
  return { variantDir: destination, files: paths, vadPath: vadDestination }
}

/**
 * Install one catalog variant (and the shared VAD asset when the family needs it), joining a
 * concurrent installation of the same destination.
 *
 * Reuses verified files; downloads the pinned per-file sources, or the release archive of
 * archive-only variants and unpacks only its whitelisted members. Cancelling all callers aborts
 * the active download; already published files stay valid for the next attempt.
 * @param {{
 *   root: string,
 *   model: { family: string, downloadSources?: string[] },
 *   variant: { id: string, bytes: number, files: Array<{ relativePath: string, bytes: number, sha256: string, url?: string, mirrorURL?: string }>, archive?: { url: string, bytes: number, sha256: string, innerLayout: Record<string, string> } },
 *   vadAsset?: { name: string, bytes: number, sha256: string, url?: string, mirrorURL?: string },
 *   downloadSource?: string,
 *   signal?: AbortSignal,
 *   onProgress?: (progress: Record<string, any>) => void,
 *   fetchImpl?: typeof fetch,
 *   downloadTimeoutMs?: number,
 * }} options - installation request.
 * @returns {Promise<{ variantDir: string, files: Map<string, string>, vadPath: string|undefined }>} installed layout.
 * @throws {InstallError|import('./download').DownloadError|import('./archive').ArchiveError} when installation fails or is cancelled.
 */
export async function ensureVariantInstalled(options) {
  const { root, model, variant } = options
  throwIfAborted(options.signal)
  const sources = options.downloadSource === undefined ? undefined : [options.downloadSource]
  const key = `variant:${variantDirectory(root, model, variant)}`
  return await joinSingleFlight(key, async (installSignal, report) => performInstall({
    root,
    model,
    variant,
    vadAsset: options.vadAsset,
    sources,
    signal: installSignal,
    onProgress: report,
    fetchImpl: options.fetchImpl,
    downloadTimeoutMs: options.downloadTimeoutMs,
  }), { signal: options.signal, onProgress: options.onProgress })
}
