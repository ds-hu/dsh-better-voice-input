/**
 * Audio wire-format helpers.
 *
 * The service layer validates and forwards one canonical container: a 16 kHz mono PCM16
 * WAV with the standard 44-byte header. Every vendor accepts WAV (only the transport
 * differs: multipart file, JSON base64 or raw body), so adapters only re-wrap these bytes;
 * no resampling or transcoding dependency is needed for v0.1.
 */

import { providerError } from './_http.js'

/** Canonical sample rate produced by the browser recorder. */
export const CANONICAL_SAMPLE_RATE = 16_000

/** Bytes per second of canonical PCM16 mono audio. */
export const CANONICAL_BYTES_PER_SECOND = CANONICAL_SAMPLE_RATE * 2

/** Byte length of the canonical WAV header (RIFF + fmt + data chunks). */
export const CANONICAL_HEADER_BYTES = 44

/**
 * Wrap the canonical WAV bytes in a `File` for a multipart upload.
 *
 * @param {Uint8Array} wav
 * @param {string} [filename]
 * @param {string} [type]
 * @returns {File}
 */
export function audioFile(wav, filename = 'audio.wav', type = 'audio/wav') {
  return new File([wav], filename, { type })
}

/**
 * @param {Uint8Array} wav
 * @returns {string} base64 of the canonical WAV bytes
 */
export function audioBase64(wav) {
  return Buffer.from(wav).toString('base64')
}

/**
 * @param {Uint8Array} wav
 * @param {string} [mimeType]
 * @returns {string} `data:<mime>;base64,...` URI
 */
export function audioDataUri(wav, mimeType = 'audio/wav') {
  return `data:${mimeType};base64,${audioBase64(wav)}`
}

/**
 * Duration implied by the canonical header. Exact enough for the vendor duration limits
 * (Zhipu 30 s, DeepSeek 120 s); the service layer has already validated the container.
 *
 * @param {Uint8Array} wav
 * @returns {number} seconds
 */
export function wavDurationSeconds(wav) {
  const dataBytes = Math.max(0, wav.byteLength - CANONICAL_HEADER_BYTES)
  return dataBytes / CANONICAL_BYTES_PER_SECOND
}

/**
 * Reject recordings above a documented per-request duration limit with a readable error.
 * Deliberately no silent truncation: the user would believe text went missing.
 *
 * @param {string} provider
 * @param {Uint8Array} wav
 * @param {number} maxSeconds
 */
export function ensureMaxDuration(provider, wav, maxSeconds) {
  const durationSeconds = wavDurationSeconds(wav)
  if (durationSeconds <= maxSeconds) return
  // Local limit violations are "unsupported input" for this provider, not an HTTP failure.
  throw providerError('unsupported', `${provider}: audio is ${durationSeconds.toFixed(1)} s long, but this endpoint accepts at most ${maxSeconds} s per request`)
}

/**
 * Reject recordings above a documented per-request byte limit.
 *
 * @param {string} provider
 * @param {Uint8Array} wav
 * @param {number} maxBytes
 */
export function ensureMaxBytes(provider, wav, maxBytes) {
  if (wav.byteLength <= maxBytes) return
  throw providerError('unsupported', `${provider}: audio is ${(wav.byteLength / 1024 / 1024).toFixed(1)} MiB, but this endpoint accepts at most ${(maxBytes / 1024 / 1024).toFixed(1)} MiB per request`)
}
