/**
 * Canonical intake and conversion helpers for browser recordings.
 *
 * The recorder always writes a 44-byte-header RIFF/WAVE file: PCM, 16 bit, mono, 16 kHz. These
 * helpers parse that container without Node crypto/audio dependencies (typed arrays only), reject
 * inconsistent headers before any sample reaches a provider, and convert between the wire bytes,
 * little-endian PCM16, Float32 samples and a different sample rate for local recognizers.
 *
 * @module @ds-hu/dsh-bvi-core/wav
 */

/** Default cap for one recording: 4 MiB ≈ 131 s of 16 kHz mono PCM16. */
export const MAX_WAV_BYTES = 4 * 1024 * 1024

/** Bytes in the canonical RIFF header (fmt + data chunk headers included). */
const HEADER_BYTES = 44
/** Canonical sample rate written by the browser recorder. */
const CANONICAL_SAMPLE_RATE = 16_000
/** Canonical channel count written by the browser recorder. */
const CANONICAL_CHANNELS = 1
/** Canonical PCM bit depth written by the browser recorder. */
const CANONICAL_BITS_PER_SAMPLE = 16

/** One rejected audio payload, carrying the stable code the API maps to an HTTP status. */
export class WavError extends Error {
  /**
   * @param {'too-large'|'not-wav'|'unsupported-format'|'empty'|'too-long'} code - stable code.
   * @param {string} message - human-readable explanation.
   * @param {ErrorOptions} [options] - native error options.
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'WavError'
    this.code = code
  }
}

/**
 * Accept the buffer shapes a caller may hand us.
 * @param {unknown} bytes - candidate audio.
 * @returns {Uint8Array} the bytes as a plain view.
 * @throws {WavError} when the value is not binary data.
 */
function asBytes(bytes) {
  if (bytes instanceof Uint8Array) return bytes
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes)
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  throw new WavError('not-wav', 'audio must be a Uint8Array or ArrayBuffer')
}

/**
 * @param {Uint8Array} bytes - buffer to read.
 * @param {number} offset - byte offset.
 * @param {number} length - byte count.
 * @returns {string} ASCII text of the range.
 */
function ascii(bytes, offset, length) {
  let out = ''
  for (let index = 0; index < length; index += 1) out += String.fromCharCode(bytes[offset + index])
  return out
}

/**
 * @param {Uint8Array} bytes - buffer to read.
 * @param {number} offset - byte offset.
 * @returns {number} little-endian unsigned 16-bit integer.
 */
function uint16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

/**
 * @param {Uint8Array} bytes - buffer to read.
 * @param {number} offset - byte offset.
 * @returns {number} little-endian unsigned 32-bit integer.
 */
function uint32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

/**
 * @param {Uint8Array} bytes - buffer to write.
 * @param {number} offset - byte offset.
 * @param {string} text - four-character chunk id.
 * @returns {void}
 */
function writeAscii(bytes, offset, text) {
  for (let index = 0; index < text.length; index += 1) bytes[offset + index] = text.charCodeAt(index)
}

/**
 * @param {Uint8Array} bytes - buffer to write.
 * @param {number} offset - byte offset.
 * @param {number} value - integer to write.
 * @returns {void}
 */
function writeUint16(bytes, offset, value) {
  bytes[offset] = value & 0xff
  bytes[offset + 1] = (value >>> 8) & 0xff
}

/**
 * @param {Uint8Array} bytes - buffer to write.
 * @param {number} offset - byte offset.
 * @param {number} value - integer to write.
 * @returns {void}
 */
function writeUint32(bytes, offset, value) {
  bytes[offset] = value & 0xff
  bytes[offset + 1] = (value >>> 8) & 0xff
  bytes[offset + 2] = (value >>> 16) & 0xff
  bytes[offset + 3] = (value >>> 24) & 0xff
}

/**
 * Parse one `fmt ` chunk.
 * @param {Uint8Array} bytes - file bytes.
 * @param {number} offset - first byte of the chunk body.
 * @param {number} size - chunk body length.
 * @returns {{ audioFormat: number, channels: number, sampleRate: number, byteRate: number, blockAlign: number, bitsPerSample: number }} format facts.
 * @throws {WavError} when the format is missing, truncated or inconsistent.
 */
function parseFormat(bytes, offset, size) {
  if (size < 16) throw new WavError('unsupported-format', 'WAV fmt chunk is truncated')
  const audioFormat = uint16(bytes, offset)
  const channels = uint16(bytes, offset + 2)
  const sampleRate = uint32(bytes, offset + 4)
  const byteRate = uint32(bytes, offset + 8)
  const blockAlign = uint16(bytes, offset + 12)
  const bitsPerSample = uint16(bytes, offset + 14)
  if (audioFormat !== 1) throw new WavError('unsupported-format', 'WAV audio format must be PCM')
  if (bitsPerSample !== CANONICAL_BITS_PER_SAMPLE) {
    throw new WavError('unsupported-format', `WAV bit depth must be ${CANONICAL_BITS_PER_SAMPLE}-bit PCM`)
  }
  if (channels === 0) throw new WavError('unsupported-format', 'WAV channel count must be positive')
  if (sampleRate === 0) throw new WavError('unsupported-format', 'WAV sample rate must be positive')
  if (blockAlign !== channels * (bitsPerSample / 8)) {
    throw new WavError('unsupported-format', 'WAV block alignment does not match its format')
  }
  if (byteRate !== sampleRate * blockAlign) {
    throw new WavError('unsupported-format', 'WAV byte rate does not match its format')
  }
  return { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample }
}

/**
 * Read the structure of one RIFF/WAVE file, walking its chunks.
 *
 * Canonical intake is PCM16; the walker also accepts extra chunks (the format and data chunks are
 * located, not assumed) but rejects a header whose declared sizes disagree with the bytes.
 * @param {unknown} input - WAV bytes.
 * @returns {{ sampleRate: number, channels: number, bitsPerSample: number, audioFormat: number,
 *   dataOffset: number, dataBytes: number, byteLength: number }} parsed container facts.
 * @throws {WavError} when the payload is empty, not a WAV file or structurally inconsistent.
 */
export function parseWav(input) {
  const bytes = asBytes(input)
  if (bytes.byteLength === 0) throw new WavError('empty', 'audio is empty')
  if (bytes.byteLength < HEADER_BYTES) throw new WavError('not-wav', 'audio is not a RIFF/WAVE file')
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    throw new WavError('not-wav', 'audio is not a RIFF/WAVE file')
  }
  if (uint32(bytes, 4) !== bytes.byteLength - 8) {
    throw new WavError('unsupported-format', 'WAV RIFF size does not match its byte length')
  }
  /** @type {ReturnType<typeof parseFormat>|undefined} */
  let format
  /** @type {{ offset: number, size: number }|undefined} */
  let data
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(bytes, offset, 4)
    const size = uint32(bytes, offset + 4)
    const body = offset + 8
    if (body + size > bytes.byteLength) {
      throw new WavError('unsupported-format', `WAV ${id.trim()} chunk overruns the file`)
    }
    if (id === 'fmt ') {
      if (format !== undefined) throw new WavError('unsupported-format', 'WAV has more than one fmt chunk')
      format = parseFormat(bytes, body, size)
    } else if (id === 'data') {
      if (data !== undefined) throw new WavError('unsupported-format', 'WAV has more than one data chunk')
      data = { offset: body, size }
    }
    // RIFF chunks are word aligned: odd-sized chunks are followed by one pad byte.
    offset = body + size + (size % 2)
  }
  if (format === undefined) throw new WavError('unsupported-format', 'WAV fmt chunk is missing')
  if (data === undefined) throw new WavError('unsupported-format', 'WAV data chunk is missing')
  if (data.offset + data.size !== bytes.byteLength) {
    throw new WavError('unsupported-format', 'WAV data chunk does not end the file')
  }
  return {
    sampleRate: format.sampleRate,
    channels: format.channels,
    bitsPerSample: format.bitsPerSample,
    audioFormat: format.audioFormat,
    dataOffset: data.offset,
    dataBytes: data.size,
    byteLength: bytes.byteLength,
  }
}

/**
 * Validate one recording against the canonical intake contract and the request limits.
 * @param {unknown} input - WAV bytes.
 * @param {{ maxAudioBytes?: number, maxDurationSeconds?: number }} [limits] - request limits.
 * @returns {{ sampleRate: number, channels: number, bitsPerSample: number, durationSeconds: number, dataBytes: number }} accepted recording facts.
 * @throws {WavError} with `too-large`, `empty`, `not-wav`, `unsupported-format` or `too-long`.
 */
export function validateWav(input, limits = {}) {
  const maxAudioBytes = Number.isFinite(limits.maxAudioBytes) ? Number(limits.maxAudioBytes) : MAX_WAV_BYTES
  const maxDurationSeconds = Number.isFinite(limits.maxDurationSeconds) ? Number(limits.maxDurationSeconds) : 120
  const bytes = asBytes(input)
  if (bytes.byteLength === 0) throw new WavError('empty', 'audio is empty')
  if (bytes.byteLength > maxAudioBytes) {
    throw new WavError('too-large', `audio exceeds ${maxAudioBytes} bytes`)
  }
  const parsed = parseWav(bytes)
  if (parsed.channels !== CANONICAL_CHANNELS) {
    throw new WavError('unsupported-format', `audio must have ${CANONICAL_CHANNELS} channel`)
  }
  if (parsed.sampleRate !== CANONICAL_SAMPLE_RATE) {
    throw new WavError('unsupported-format', `audio must be ${CANONICAL_SAMPLE_RATE} Hz`)
  }
  const durationSeconds = parsed.dataBytes / (parsed.sampleRate * parsed.channels * 2)
  if (durationSeconds > maxDurationSeconds) {
    throw new WavError('too-long', `audio exceeds ${maxDurationSeconds} seconds`)
  }
  return {
    sampleRate: parsed.sampleRate,
    channels: parsed.channels,
    bitsPerSample: parsed.bitsPerSample,
    durationSeconds,
    dataBytes: parsed.dataBytes,
  }
}

/**
 * Extract the raw little-endian PCM16 sample bytes from a WAV file.
 * @param {unknown} input - WAV bytes.
 * @returns {Uint8Array} a copy of the data chunk (interleaved when multi-channel).
 * @throws {WavError} when the file is not a supported WAV container.
 */
export function wavToPcm16(input) {
  const bytes = asBytes(input)
  const parsed = parseWav(bytes)
  return bytes.slice(parsed.dataOffset, parsed.dataOffset + parsed.dataBytes)
}

/**
 * Decode a mono WAV recording into Float32 samples in `[-1, 1]`.
 * @param {unknown} input - WAV bytes.
 * @returns {Float32Array} mono samples.
 * @throws {WavError} when the file is not mono PCM16.
 */
export function wavToFloat32(input) {
  const bytes = asBytes(input)
  const parsed = parseWav(bytes)
  if (parsed.channels !== 1) throw new WavError('unsupported-format', 'audio must be mono')
  const count = Math.floor(parsed.dataBytes / 2)
  const samples = new Float32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset + parsed.dataOffset, count * 2)
  for (let index = 0; index < count; index += 1) samples[index] = view.getInt16(index * 2, true) / 32768
  return samples
}

/**
 * Encode mono Float32 samples as a canonical 16 kHz PCM16 WAV.
 * @param {Float32Array|number[]} samples - mono samples in `[-1, 1]`; out-of-range values clamp.
 * @param {number} [sampleRate] - sample rate written into the header.
 * @returns {Uint8Array} complete WAV bytes with the 44-byte header.
 * @throws {TypeError} when the samples or the sample rate are not supported.
 */
export function encodeWav(samples, sampleRate = CANONICAL_SAMPLE_RATE) {
  if (!(samples instanceof Float32Array) && !Array.isArray(samples)) {
    throw new TypeError('samples must be a Float32Array or an array of numbers')
  }
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) throw new TypeError('sampleRate must be a positive integer')
  const count = samples.length
  const dataBytes = count * 2
  const bytes = new Uint8Array(HEADER_BYTES + dataBytes)
  writeAscii(bytes, 0, 'RIFF')
  writeUint32(bytes, 4, HEADER_BYTES - 8 + dataBytes)
  writeAscii(bytes, 8, 'WAVE')
  writeAscii(bytes, 12, 'fmt ')
  writeUint32(bytes, 16, 16)
  writeUint16(bytes, 20, 1)
  writeUint16(bytes, 22, 1)
  writeUint32(bytes, 24, sampleRate)
  writeUint32(bytes, 28, sampleRate * 2)
  writeUint16(bytes, 32, 2)
  writeUint16(bytes, 34, 16)
  writeAscii(bytes, 36, 'data')
  writeUint32(bytes, 40, dataBytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    const raw = Number(samples[index])
    const value = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0
    view.setInt16(HEADER_BYTES + index * 2, value < 0 ? Math.round(value * 32768) : Math.round(value * 32767), true)
  }
  return bytes
}

/**
 * Linearly resample mono Float32 samples.
 * @param {Float32Array|number[]} samples - source samples.
 * @param {number} fromRate - source sample rate in Hz.
 * @param {number} toRate - target sample rate in Hz.
 * @returns {Float32Array} resampled samples.
 * @throws {TypeError} when the samples or a sample rate are not supported.
 */
export function resampleLinear(samples, fromRate, toRate) {
  if (!(samples instanceof Float32Array) && !Array.isArray(samples)) {
    throw new TypeError('samples must be a Float32Array or an array of numbers')
  }
  if (!Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) {
    throw new TypeError('sample rates must be positive numbers')
  }
  const source = samples instanceof Float32Array ? samples : Float32Array.from(samples, Number)
  if (source.length === 0) return new Float32Array(0)
  if (fromRate === toRate) return source.slice()
  const length = Math.max(1, Math.round((source.length * toRate) / fromRate))
  const ratio = fromRate / toRate
  const out = new Float32Array(length)
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio
    const lower = Math.min(Math.floor(position), source.length - 1)
    const upper = Math.min(lower + 1, source.length - 1)
    const fraction = position - lower
    out[index] = source[lower] + (source[upper] - source[lower]) * fraction
  }
  return out
}
