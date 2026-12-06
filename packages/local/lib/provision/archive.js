/**
 * Minimal streaming ZIP reader for the archive-only model variants.
 *
 * Three catalog variants (FunASR Nano MLT, Qwen3-ASR 1.7B and the optional punctuation model)
 * are only distributed as GitHub release zips, so the local component has to unpack them without
 * adding a dependency. This module reads the end-of-central-directory record and the central
 * directory to locate members, then streams exactly the whitelisted members through
 * `node:zlib`'s raw inflater into a temporary directory. Stored and deflated members are
 * supported; ZIP64 and multi-volume archives are rejected explicitly.
 *
 * Security rules: the whitelist is the archive-internal layout recorded in the model catalog, so
 * a member is extracted only when its **exact** central-directory name is listed there. Every
 * other member is ignored (`__MACOSX/`, `.DS_Store`, README files, test audio). Absolute paths,
 * drive letters, `..` segments, backslashes, encrypted members and symlinks reject the whole
 * archive before anything is written. Each extracted member is hashed while streaming and must
 * match the catalog's byte count and SHA-256 digest.
 *
 * @module @ds-hu/dsh-bvi-local/provision/archive
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw } from 'node:zlib'

/** End-of-central-directory signature (`PK\x05\x06`). */
const EOCD_SIGNATURE = 0x06054b50
/** Central-directory file header signature (`PK\x01\x02`). */
const CENTRAL_SIGNATURE = 0x02014b50
/** Local file header signature (`PK\x03\x04`). */
const LOCAL_SIGNATURE = 0x04034b50
/** Bytes in an end-of-central-directory record without a trailing comment. */
const EOCD_MIN_BYTES = 22
/** Largest ZIP comment allowed by the specification; bounds the tail scan. */
const MAX_COMMENT_BYTES = 0xffff
/** Bytes in a central-directory record without name/extra/comment fields. */
const CENTRAL_HEADER_BYTES = 46
/** Bytes in a local file header without name/extra fields. */
const LOCAL_HEADER_BYTES = 30
/** Defensive cap on the member count of a model archive. */
const MAX_ENTRIES = 100_000

/** One archive that cannot be used, carrying a stable machine code. */
export class ArchiveError extends Error {
  /**
   * @param {'format'|'unsafe-entry'|'layout'|'integrity'} code - stable code.
   * @param {string} message - human-readable explanation.
   * @param {ErrorOptions} [options] - native error options.
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'ArchiveError'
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
 * @param {string} name - central-directory member name.
 * @returns {boolean} whether the member is packaging noise that is always ignored.
 */
export function isIgnoredEntry(name) {
  if (name === '' || name.endsWith('/')) return true
  const segments = name.split('/')
  if (segments.includes('__MACOSX')) return true
  const basename = segments[segments.length - 1]
  return basename === '.DS_Store' || basename.startsWith('._')
}

/**
 * Reject member names that could escape the extraction directory.
 * @param {string} name - central-directory member name.
 * @returns {string} the validated POSIX-style relative path.
 * @throws {ArchiveError} when the name is absolute, contains a traversal segment, a backslash or a
 *   drive prefix, or has empty segments.
 */
export function safeEntryName(name) {
  if (name === '' || name.startsWith('/') || name.startsWith('\\')) {
    throw new ArchiveError('unsafe-entry', `zip member has an absolute path: ${JSON.stringify(name)}`)
  }
  if (name.includes('\\')) throw new ArchiveError('unsafe-entry', `zip member uses a backslash path: ${JSON.stringify(name)}`)
  if (/^[A-Za-z]:/.test(name)) throw new ArchiveError('unsafe-entry', `zip member has a drive letter: ${JSON.stringify(name)}`)
  for (const character of name) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint < 0x20 || codePoint === 0x7f) {
      throw new ArchiveError('unsafe-entry', `zip member name has control characters: ${JSON.stringify(name)}`)
    }
  }
  const segments = name.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new ArchiveError('unsafe-entry', `zip member has a traversal segment: ${JSON.stringify(name)}`)
    }
  }
  return segments.join('/')
}

/**
 * @param {string} path - candidate file.
 * @returns {Promise<number>} file size in bytes.
 */
async function sizeOf(path) {
  const info = await stat(path)
  if (!info.isFile()) throw new ArchiveError('format', `archive is not a regular file: ${path}`)
  return info.size
}

/**
 * Read and validate the central directory of one ZIP archive.
 * @param {string} archivePath - local ZIP file.
 * @returns {Promise<{ size: number, entries: Array<{ name: string, method: number, compressedBytes: number, bytes: number, localOffset: number }> }>} usable members (directories, packaging noise and unsafe names are handled here).
 * @throws {ArchiveError} when the file is not a supported single-volume ZIP archive or a member is unsafe.
 */
export async function readZipEntries(archivePath) {
  const size = await sizeOf(archivePath)
  const tailBytes = Math.min(size, EOCD_MIN_BYTES + MAX_COMMENT_BYTES)
  const tail = Buffer.alloc(tailBytes)
  const handle = await open(archivePath, 'r')
  try {
    await handle.read(tail, 0, tailBytes, size - tailBytes)
    let eocd = -1
    for (let offset = tailBytes - EOCD_MIN_BYTES; offset >= 0; offset -= 1) {
      if (tail.readUInt32LE(offset) === EOCD_SIGNATURE) {
        eocd = offset
        break
      }
    }
    if (eocd < 0) throw new ArchiveError('format', 'not a zip archive: no end-of-central-directory record')
    const diskNumber = tail.readUInt16LE(eocd + 4)
    const directoryDisk = tail.readUInt16LE(eocd + 6)
    const entriesOnDisk = tail.readUInt16LE(eocd + 8)
    const totalEntries = tail.readUInt16LE(eocd + 10)
    const directoryBytes = tail.readUInt32LE(eocd + 12)
    const directoryOffset = tail.readUInt32LE(eocd + 16)
    if (totalEntries === 0xffff || entriesOnDisk === 0xffff || directoryBytes === 0xffffffff || directoryOffset === 0xffffffff) {
      throw new ArchiveError('format', 'zip64 archives are not supported')
    }
    if (diskNumber !== 0 || directoryDisk !== 0 || entriesOnDisk !== totalEntries) {
      throw new ArchiveError('format', 'multi-volume zip archives are not supported')
    }
    if (totalEntries > MAX_ENTRIES) throw new ArchiveError('format', `zip archive has too many members (${totalEntries})`)
    if (directoryOffset + directoryBytes > size) throw new ArchiveError('format', 'zip central directory overruns the archive')
    const directory = Buffer.alloc(directoryBytes)
    if (directoryBytes > 0) await handle.read(directory, 0, directoryBytes, directoryOffset)
    /** @type {Array<{ name: string, method: number, compressedBytes: number, bytes: number, localOffset: number }>} */
    const entries = []
    let offset = 0
    for (let index = 0; index < totalEntries; index += 1) {
      if (offset + CENTRAL_HEADER_BYTES > directoryBytes || directory.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
        throw new ArchiveError('format', 'corrupt zip central directory')
      }
      const flags = directory.readUInt16LE(offset + 8)
      const method = directory.readUInt16LE(offset + 10)
      const compressedBytes = directory.readUInt32LE(offset + 20)
      const bytes = directory.readUInt32LE(offset + 24)
      const nameBytes = directory.readUInt16LE(offset + 28)
      const extraBytes = directory.readUInt16LE(offset + 30)
      const commentBytes = directory.readUInt16LE(offset + 32)
      const externalAttributes = directory.readUInt32LE(offset + 38)
      const localOffset = directory.readUInt32LE(offset + 42)
      const nameEnd = offset + CENTRAL_HEADER_BYTES + nameBytes
      if (nameEnd > directoryBytes) throw new ArchiveError('format', 'corrupt zip central directory')
      const name = directory.toString('utf8', offset + CENTRAL_HEADER_BYTES, nameEnd)
      if ((flags & 0x0001) !== 0) throw new ArchiveError('unsafe-entry', `encrypted zip members are not supported: ${JSON.stringify(name)}`)
      const unixMode = (externalAttributes >>> 16) & 0xffff
      if ((unixMode & 0xf000) === 0xa000) throw new ArchiveError('unsafe-entry', `zip members may not be symbolic links: ${JSON.stringify(name)}`)
      if (!isIgnoredEntry(name)) {
        safeEntryName(name)
        entries.push({ name, method, compressedBytes, bytes, localOffset })
      }
      offset = nameEnd + extraBytes + commentBytes
    }
    return { size, entries }
  } finally {
    await handle.close()
  }
}

/**
 * Stream one storable/deflated member into a file while hashing it.
 * @param {{
 *   archivePath: string,
 *   archiveBytes: number,
 *   entry: { name: string, method: number, compressedBytes: number, bytes: number, localOffset: number },
 *   targetPath: string,
 *   expected: { bytes: number, sha256: string },
 *   signal?: AbortSignal,
 * }} options - extraction request.
 * @returns {Promise<void>} when the member is written and verified.
 * @throws {ArchiveError} when headers, compression or the pinned identity disagree.
 */
async function extractEntry(options) {
  const { archivePath, archiveBytes, entry, targetPath, expected, signal } = options
  throwIfAborted(signal)
  const handle = await open(archivePath, 'r')
  let dataOffset
  try {
    const header = Buffer.alloc(LOCAL_HEADER_BYTES)
    await handle.read(header, 0, LOCAL_HEADER_BYTES, entry.localOffset)
    if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new ArchiveError('format', `zip local header is missing for ${entry.name}`)
    const nameBytes = header.readUInt16LE(26)
    const extraBytes = header.readUInt16LE(28)
    const name = Buffer.alloc(nameBytes)
    if (nameBytes > 0) await handle.read(name, 0, nameBytes, entry.localOffset + LOCAL_HEADER_BYTES)
    if (name.toString('utf8') !== entry.name) throw new ArchiveError('format', `zip local header disagrees with the central directory for ${entry.name}`)
    dataOffset = entry.localOffset + LOCAL_HEADER_BYTES + nameBytes + extraBytes
  } finally {
    await handle.close()
  }
  if (dataOffset + entry.compressedBytes > archiveBytes) throw new ArchiveError('format', `zip member overruns the archive: ${entry.name}`)
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ArchiveError('format', `zip member ${entry.name} uses unsupported compression method ${entry.method}`)
  }
  const digest = createHash('sha256')
  let completedBytes = 0
  const hashing = new Transform({
    /**
     * @param {Buffer} chunk - inflated bytes.
     * @param {BufferEncoding} _encoding - unused.
     * @param {(error?: Error|null, data?: Buffer) => void} callback - stream continuation.
     * @returns {void}
     */
    transform(chunk, _encoding, callback) {
      completedBytes += chunk.length
      if (completedBytes > expected.bytes) {
        callback(new ArchiveError('integrity', `zip member ${entry.name} is larger than its pinned ${expected.bytes} bytes`))
        return
      }
      digest.update(chunk)
      callback(null, chunk)
    },
  })
  const source = createReadStream(archivePath, {
    start: dataOffset,
    end: dataOffset + entry.compressedBytes - 1,
    signal,
  })
  const target = createWriteStream(targetPath, { flags: 'wx', mode: 0o600 })
  try {
    if (entry.method === 0) {
      await pipeline(source, hashing, target, { signal })
    } else {
      await pipeline(source, createInflateRaw(), hashing, target, { signal })
    }
  } catch (error) {
    if (error instanceof ArchiveError) throw error
    if (signal !== undefined && signal.aborted) throw signal.reason instanceof Error ? signal.reason : error
    throw new ArchiveError('format', `unable to extract zip member ${entry.name}`, { cause: error })
  }
  if (completedBytes !== expected.bytes) {
    throw new ArchiveError('integrity', `zip member ${entry.name} produced ${completedBytes} bytes, expected ${expected.bytes}`)
  }
  if (digest.digest('hex') !== expected.sha256) {
    throw new ArchiveError('integrity', `zip member ${entry.name} failed SHA-256 verification`)
  }
}

/**
 * Extract the whitelisted members of one archive into a dedicated variant directory.
 *
 * The archive is unpacked into a sibling temporary directory; only after every whitelisted member
 * matches its pinned byte count and SHA-256 digest is the destination directory replaced by an
 * atomic rename.
 * @param {{
 *   archivePath: string,
 *   innerLayout: Record<string, string>,
 *   files: Array<{ relativePath: string, bytes: number, sha256: string }>,
 *   destination: string,
 *   signal?: AbortSignal,
 *   onProgress?: (progress: { relativePath: string, completedBytes: number, totalBytes: number }) => void,
 * }} options - archive, catalog layout and destination directory.
 * @returns {Promise<void>} when the destination holds the verified variant files.
 * @throws {ArchiveError} when the archive does not match the catalog or the caller aborts.
 */
export async function extractArchive(options) {
  const { archivePath, innerLayout, files, destination, signal } = options
  throwIfAborted(signal)
  const { size, entries } = await readZipEntries(archivePath)
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  /** @type {Array<{ entry: { name: string, method: number, compressedBytes: number, bytes: number, localOffset: number }, file: { relativePath: string, bytes: number, sha256: string } }>} */
  const plan = []
  for (const file of files) {
    const archiveName = innerLayout[file.relativePath]
    if (typeof archiveName !== 'string' || archiveName === '') {
      throw new ArchiveError('layout', `catalog layout has no archive path for ${file.relativePath}`)
    }
    const entry = byName.get(archiveName)
    if (entry === undefined) throw new ArchiveError('layout', `archive is missing ${archiveName}`)
    plan.push({ entry, file })
  }
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  const temporary = `${destination}.extract-${process.pid}-${randomUUID()}`
  let completedBytes = 0
  try {
    await mkdir(temporary, { recursive: true })
    for (const { entry, file } of plan) {
      throwIfAborted(signal)
      const targetPath = resolve(temporary, ...file.relativePath.split('/'))
      const root = resolve(temporary) + sep
      if (targetPath !== resolve(temporary) && !targetPath.startsWith(root)) {
        throw new ArchiveError('unsafe-entry', `catalog path escapes the extraction directory: ${file.relativePath}`)
      }
      await mkdir(dirname(targetPath), { recursive: true })
      await extractEntry({ archivePath, archiveBytes: size, entry, targetPath, expected: file, signal })
      completedBytes += file.bytes
      options.onProgress?.({ relativePath: file.relativePath, completedBytes, totalBytes })
    }
    throwIfAborted(signal)
    await rm(destination, { recursive: true, force: true })
    await mkdir(dirname(destination), { recursive: true })
    await rename(temporary, destination)
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

/**
 * @param {string} directory - variant directory.
 * @param {string} relativePath - catalog-relative file path.
 * @returns {string} joined absolute path.
 */
export function variantFilePath(directory, relativePath) {
  return join(directory, ...relativePath.split('/'))
}
