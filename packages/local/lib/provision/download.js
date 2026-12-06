/**
 * Streaming, verified downloads for local model assets.
 *
 * Every asset is identified by its exact byte count and SHA-256 digest (pinned in the model
 * catalog). This module writes the response into a unique `.part` file next to the destination,
 * hashes it while it streams, rejects HTML error pages and truncated transfers, and only then
 * renames it into place. A file that already matches its pinned identity is reused without any
 * network request, so a retried installation never re-downloads verified files.
 *
 * Source policy: the catalog file URL is tried first and its `mirrorURL` second. When the caller
 * passes explicit origins (`sources`, from the official preparation `downloadSource` choice) only
 * those origins are used — no fallback — and a size/HTTP failure surfaces instead of silently
 * switching hosts. SHA-256 mismatches are always a hard failure: the upstream identity changed and
 * retrying another origin could install a different model than the catalog describes.
 *
 * @module @ds-hu/dsh-bvi-local/provision/download
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** Default deadline for one file download; large variants (2 GB) need room on slow links. */
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30 * 60_000

/** Report progress at most once per MiB so callers never receive a listener storm. */
const PROGRESS_STEP_BYTES = 1024 * 1024

/** Response content types that mean a proxy or captive portal answered instead of the file. */
const HTML_CONTENT_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml)/i

/** One download that could not produce a verified file, carrying a stable machine code. */
export class DownloadError extends Error {
  /**
   * @param {'http'|'network'|'timeout'|'size'|'integrity'|'source'} code - stable code.
   * @param {string} message - human-readable explanation (no credentials, no signed query strings).
   * @param {{ cause?: unknown, status?: number, source?: string }} [options] - native error cause and diagnostics.
   */
  constructor(code, message, options = {}) {
    super(message, options)
    this.name = 'DownloadError'
    this.code = code
    /** @type {number|undefined} HTTP status of the failed response. */
    this.status = options.status
    /** @type {string|undefined} origin or URL that failed (never contains a query string). */
    this.source = options.source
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
 * @param {unknown} value - candidate.
 * @returns {value is Record<string, any>} whether the value is a plain object.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {string} url - absolute URL.
 * @returns {string} its origin.
 */
function originOf(url) {
  return new URL(url).origin
}

/**
 * Hash one whole file with SHA-256.
 * @param {string} path - existing regular file.
 * @param {{ signal?: AbortSignal }} [options] - cancellation signal.
 * @returns {Promise<string>} lowercase hexadecimal digest.
 */
export async function sha256File(path, { signal } = {}) {
  throwIfAborted(signal)
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path, signal === undefined ? {} : { signal })) {
    digest.update(chunk)
  }
  return digest.digest('hex')
}

/**
 * Compare one file with a pinned asset identity (byte count first, then SHA-256).
 *
 * A missing file is a normal negative answer; filesystem failures other than ENOENT propagate so
 * a permission problem is never mistaken for "not downloaded yet".
 * @param {string} path - candidate file.
 * @param {{ bytes: number, sha256: string }} asset - pinned identity.
 * @param {AbortSignal} [signal] - cancellation signal.
 * @returns {Promise<boolean>} whether the file already is exactly this asset.
 */
export async function verifyAsset(path, asset, signal) {
  throwIfAborted(signal)
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size !== asset.bytes) return false
    return (await sha256File(path, { signal })) === asset.sha256
  } catch (error) {
    if (isPlainObject(error) && /** @type {any} */ (error).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Build the ordered list of URLs to try for one asset.
 *
 * Without `sources` the pinned URL wins over its mirror. With `sources` each requested origin is
 * mapped onto the asset path and no other origin is added: the user's explicit choice controls
 * reachability, exactly like the official seam's `downloadSource` option.
 * @param {{ url?: string, mirrorURL?: string }} asset - pinned per-file source.
 * @param {readonly string[]} [sources] - explicit origins chosen by the caller.
 * @returns {string[]} candidate URLs in attempt order (deduplicated, may be empty when the assets
 *   has no per-file source — archive assets are downloaded by the installation layer instead).
 * @throws {DownloadError} when an explicit source is not an absolute URL.
 */
export function candidateUrls(asset, sources) {
  const primary = typeof asset.url === 'string' && asset.url !== '' ? asset.url : undefined
  const mirror = typeof asset.mirrorURL === 'string' && asset.mirrorURL !== '' ? asset.mirrorURL : undefined
  const pinned = [...new Set([primary, mirror].filter((url) => url !== undefined))]
  if (sources === undefined || sources.length === 0) return pinned
  const base = new URL(primary ?? pinned[0] ?? 'https://invalid.invalid/')
  /** @type {string[]} */
  const urls = []
  for (const source of sources) {
    let origin
    try {
      origin = originOf(source)
    } catch {
      throw new DownloadError('source', `Invalid download source: ${String(source)}`)
    }
    const direct = pinned.find((url) => originOf(url) === origin)
    urls.push(direct ?? new URL(base.pathname + base.search, origin).href)
  }
  return [...new Set(urls)]
}

/**
 * Stream one URL into a temporary file and publish it atomically once verified.
 * @param {string} url - source URL.
 * @param {{
 *   asset: { bytes: number, sha256: string },
 *   destination: string,
 *   resource: string,
 *   partPath: string,
 *   signal?: AbortSignal,
 *   onProgress?: (progress: { resource: string, completedBytes: number, totalBytes: number }) => void,
 *   fetchImpl: typeof fetch,
 *   timeoutMs: number,
 * }} options - download request.
 * @returns {Promise<string>} the source URL that served the verified file.
 */
async function downloadOnce(url, options) {
  const { asset, destination, resource, partPath, fetchImpl, timeoutMs } = options
  const timeout = AbortSignal.timeout(timeoutMs)
  let timedOut = false
  timeout.addEventListener('abort', () => { timedOut = true }, { once: true })
  const combined = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  /** @type {Response} */
  let response
  try {
    response = await fetchImpl(url, { signal: combined, redirect: 'follow' })
  } catch (error) {
    throwIfAborted(options.signal)
    if (timedOut) throw new DownloadError('timeout', `Downloading ${resource} timed out after ${timeoutMs} ms`, { cause: error, source: originOf(url) })
    throw new DownloadError('network', `Unable to download ${resource} from ${originOf(url)}`, { cause: error, source: originOf(url) })
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new DownloadError('http', `Downloading ${resource} from ${originOf(url)} returned HTTP ${response.status}`, {
      status: response.status, source: originOf(url),
    })
  }
  const contentType = response.headers.get('content-type') ?? ''
  if (HTML_CONTENT_TYPE.test(contentType)) {
    await response.body?.cancel().catch(() => undefined)
    throw new DownloadError('http', `Downloading ${resource} from ${originOf(url)} returned an HTML page instead of the model file`, {
      source: originOf(url),
    })
  }
  // `Content-Length` is optional (HF's CDN answers with chunked transfer encoding for some
  // redirects), so a missing header means "unknown", never zero. Only a declared numeric value is
  // comparable with the pinned size.
  const declaredHeader = response.headers.get('content-length')
  const declaredLength = declaredHeader === null || declaredHeader.trim() === '' ? undefined : Number(declaredHeader)
  if (declaredLength !== undefined && Number.isFinite(declaredLength) && declaredLength !== asset.bytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new DownloadError('size', `Downloading ${resource} from ${originOf(url)} declared ${declaredLength} bytes, expected ${asset.bytes}`, {
      source: originOf(url),
    })
  }
  if (response.body === null) throw new DownloadError('http', `Downloading ${resource} from ${originOf(url)} returned no body`, { source: originOf(url) })

  await rm(partPath, { force: true })
  const digest = createHash('sha256')
  let completedBytes = 0
  let reportedBytes = 0
  const report = () => options.onProgress?.({ resource, completedBytes, totalBytes: asset.bytes })
  const hashing = new Transform({
    /**
     * @param {Buffer} chunk - received bytes.
     * @param {BufferEncoding} _encoding - unused.
     * @param {(error?: Error|null, data?: Buffer) => void} callback - stream continuation.
     * @returns {void}
     */
    transform(chunk, _encoding, callback) {
      completedBytes += chunk.length
      if (completedBytes > asset.bytes) {
        callback(new DownloadError('integrity', `Downloading ${resource} exceeded its pinned ${asset.bytes} bytes`, { source: originOf(url) }))
        return
      }
      digest.update(chunk)
      if (completedBytes - reportedBytes >= PROGRESS_STEP_BYTES) {
        reportedBytes = completedBytes
        report()
      }
      callback(null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), hashing,
      createWriteStream(partPath, { flags: 'wx', mode: 0o600 }), { signal: combined })
  } catch (error) {
    throwIfAborted(options.signal)
    if (timedOut) throw new DownloadError('timeout', `Downloading ${resource} timed out after ${timeoutMs} ms`, { cause: error, source: originOf(url) })
    if (error instanceof DownloadError) throw error
    throw new DownloadError('network', `Downloading ${resource} from ${originOf(url)} was interrupted`, { cause: error, source: originOf(url) })
  }
  report()
  if (completedBytes !== asset.bytes) {
    throw new DownloadError('size', `Downloading ${resource} from ${originOf(url)} produced ${completedBytes} bytes, expected ${asset.bytes}`, {
      source: originOf(url),
    })
  }
  const sha256 = digest.digest('hex')
  if (sha256 !== asset.sha256) {
    throw new DownloadError('integrity', `${resource} failed SHA-256 verification (expected ${asset.sha256}, received ${sha256})`, {
      source: originOf(url),
    })
  }
  throwIfAborted(options.signal)
  await rename(partPath, destination)
  return url
}

/**
 * Download one asset into its destination.
 *
 * Reuses a destination that already matches the pinned identity. A fresh download is written to
 * `<destination>.<pid>.<random>.part`, verified against both the byte count and SHA-256, then
 * renamed atomically; the partial file is always removed on failure.
 * @param {{
 *   asset: { bytes: number, sha256: string, url?: string, mirrorURL?: string },
 *   destination: string,
 *   resource?: string,
 *   signal?: AbortSignal,
 *   onProgress?: (progress: { resource: string, completedBytes: number, totalBytes: number }) => void,
 *   sources?: readonly string[],
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} options - the pinned asset, destination path and transport overrides.
 * @returns {Promise<{ path: string, source: string, skipped: boolean }>} verified file location and serving source.
 * @throws {DownloadError} when no source can produce the verified file or the caller aborts.
 */
export async function downloadAsset(options) {
  const { asset, destination, signal } = options
  if (!isPlainObject(asset) || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0
    || typeof asset.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(asset.sha256)) {
    throw new DownloadError('source', `Invalid asset identity for ${options.resource ?? destination}`)
  }
  throwIfAborted(signal)
  if (await verifyAsset(destination, asset, signal)) return { path: destination, source: 'cache', skipped: true }
  const urls = candidateUrls(asset, options.sources)
  if (urls.length === 0) {
    throw new DownloadError('source', `No per-file download source is pinned for ${options.resource ?? basename(destination)}`)
  }
  const resource = options.resource ?? basename(destination)
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Number(options.timeoutMs)
    : DEFAULT_DOWNLOAD_TIMEOUT_MS
  await mkdir(dirname(destination), { recursive: true })
  const partPath = `${destination}.${process.pid}.${randomUUID()}.part`
  /** @type {DownloadError|undefined} */
  let lastError
  /** @type {Map<string, number>} */
  const sizeRetries = new Map(urls.map((url) => [url, 1]))
  try {
    for (const url of urls) {
      for (;;) {
        try {
          const source = await downloadOnce(url, {
            asset, destination, resource, partPath, signal, onProgress: options.onProgress,
            fetchImpl, timeoutMs,
          })
          return { path: destination, source, skipped: false }
        } catch (error) {
          if (!(error instanceof DownloadError)) throw error
          if (error.code === 'integrity' || error.code === 'source') throw error
          throwIfAborted(signal)
          lastError = error
          const retries = sizeRetries.get(url) ?? 0
          if (error.code === 'size' && retries > 0) {
            sizeRetries.set(url, retries - 1)
            continue
          }
          break
        } finally {
          await rm(partPath, { force: true })
        }
      }
    }
  } finally {
    await rm(partPath, { force: true })
  }
  throw lastError ?? new DownloadError('network', `No download source is available for ${resource}`)
}

/**
 * Verify a list of expected files under one directory.
 * @param {Array<{ relativePath: string, bytes: number, sha256: string }>} files - pinned file list.
 * @param {string} directory - variant directory that should hold them.
 * @param {AbortSignal} [signal] - cancellation signal.
 * @returns {Promise<Array<{ relativePath: string, verified: boolean }>>} one entry per expected file.
 */
export async function verifyFiles(files, directory, signal) {
  throwIfAborted(signal)
  /** @type {Array<{ relativePath: string, verified: boolean }>} */
  const results = []
  for (const file of files) {
    const path = join(directory, file.relativePath)
    results.push({ relativePath: file.relativePath, verified: await verifyAsset(path, file, signal) })
  }
  return results
}
