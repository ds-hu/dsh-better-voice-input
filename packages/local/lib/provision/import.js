/**
 * Import of an existing local model directory: verify model files in place instead of downloading
 * them.
 *
 * A user may already own the model files of one variant (a manual HuggingFace download, a copy from
 * another installation, a shared cache). This module validates such a directory against the pinned
 * catalog — every expected file must exist as a regular file with its exact byte count and SHA-256
 * digest — and never creates, copies, modifies or deletes anything below it. The shared Silero VAD
 * model, when the family segments audio with it, is still installed into the plugin data root,
 * exactly like a managed download.
 *
 * @module @ds-hu/dsh-bvi-local/provision/import
 */
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { variantFilePath } from './archive.js'
import { sha256File } from './download.js'
import { ensureSharedAsset, InstallError } from './install.js'

/**
 * @param {AbortSignal|undefined} signal - cancellation signal.
 * @returns {void}
 * @throws {Error} when the signal is already aborted.
 */
function throwIfAborted(signal) {
  if (signal !== undefined) signal.throwIfAborted()
}

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {unknown} error - thrown value.
 * @returns {string|undefined} filesystem error code, when the value carries one.
 */
function codeOf(error) {
  if (typeof error !== 'object' || error === null) return undefined
  const code = /** @type {{ code?: unknown }} */ (error).code
  return typeof code === 'string' ? code : undefined
}

/**
 * Verify one catalog variant in an existing directory and return its installed layout.
 *
 * The directory belongs to the user: it is only read (stat + streaming SHA-256), never written.
 * Every catalog file must be present with its pinned byte count and digest; the first mismatch
 * rejects the whole import and leaves the directory untouched. When the family needs the shared
 * VAD asset it is installed (or verified) under `root`, which is the only write of this module.
 * @param {{
 *   root: string,
 *   model: { id?: string, family: string },
 *   variant: { id: string, files: Array<{ relativePath: string, bytes: number, sha256: string }> },
 *   vadAsset?: { name: string, bytes: number, sha256: string, url?: string, mirrorURL?: string },
 *   directory: string,
 *   signal?: AbortSignal,
 *   onProgress?: (progress: Record<string, any>) => void,
 *   fetchImpl?: typeof fetch,
 *   downloadTimeoutMs?: number,
 * }} options - imported directory, catalog identity and transport overrides.
 * @returns {Promise<{ variantDir: string, files: Map<string, string>, vadPath: string|undefined }>}
 *   verified layout: the absolute variant directory, every catalog-relative path mapped to its
 *   absolute path, and the installed shared VAD path (undefined when the family needs no VAD).
 * @throws {InstallError} code `layout` when the directory itself is missing or unreadable, code
 *   `verify` when a catalog file is missing, unreadable or does not match its pinned identity.
 */
export async function verifyImportedVariant(options) {
  const { root, variant, vadAsset, directory, signal, onProgress, fetchImpl, downloadTimeoutMs } = options
  throwIfAborted(signal)
  const variantDir = resolve(directory)
  let info
  try {
    info = await stat(variantDir)
  } catch (error) {
    const code = codeOf(error)
    throw new InstallError('layout', code === 'ENOENT'
      ? `Imported model directory does not exist: ${variantDir}`
      : `Imported model directory is not readable: ${variantDir} (${messageOf(error)})`, { cause: error })
  }
  if (!info.isDirectory()) throw new InstallError('layout', `Imported model path is not a directory: ${variantDir}`)

  onProgress?.({ phase: 'verifying', step: 'verify' })
  /** @type {Map<string, string>} */
  const files = new Map()
  for (const file of variant.files) {
    throwIfAborted(signal)
    const path = variantFilePath(variantDir, file.relativePath)
    files.set(file.relativePath, path)
    let fileInfo
    try {
      fileInfo = await stat(path)
    } catch (error) {
      const code = codeOf(error)
      throw new InstallError('verify', code === 'ENOENT'
        ? `${file.relativePath}: missing from the imported model directory (expected ${file.bytes} bytes)`
        : `${file.relativePath}: unreadable (${messageOf(error)})`, { cause: error })
    }
    if (!fileInfo.isFile()) throw new InstallError('verify', `${file.relativePath}: not a regular file`)
    if (fileInfo.size !== file.bytes) {
      throw new InstallError('verify', `${file.relativePath}: expected ${file.bytes} bytes, found ${fileInfo.size} bytes`)
    }
    let sha256
    try {
      sha256 = await sha256File(path, { signal })
    } catch (error) {
      throwIfAborted(signal)
      throw new InstallError('verify', `${file.relativePath}: unreadable (${messageOf(error)})`, { cause: error })
    }
    if (sha256 !== file.sha256) {
      throw new InstallError('verify', `${file.relativePath}: expected SHA-256 ${file.sha256}, found ${sha256}`)
    }
  }

  const vadPath = vadAsset === undefined
    ? undefined
    : await ensureSharedAsset({ root, asset: vadAsset, signal, onProgress, fetchImpl, downloadTimeoutMs })
  return { variantDir, files, vadPath }
}
