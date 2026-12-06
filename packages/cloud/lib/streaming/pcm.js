/**
 * Small byte-level helpers shared by the vendor streaming codecs.
 *
 * The relay always sends PCM16LE mono at 16 kHz. Most vendors accept that as-is; the few that
 * ask for a different rate or a base64-wrapped payload are normalized here so the per-vendor
 * modules only describe their own wire format.
 *
 * @module @ds-hu/dsh-bvi-cloud/streaming/pcm
 */
import { ProviderError } from '@ds-hu/dsh-bvi-core'

/**
 * @param {Uint8Array} bytes - raw audio.
 * @returns {string} standard base64 without a data prefix.
 */
export function bytesToBase64(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

/**
 * Linear-interpolation PCM16LE resampler. Only used for upsampling 16 kHz to a vendor's fixed
 * realtime rate (OpenAI's official endpoint wants 24 kHz); ASR tolerates the interpolation
 * error, and a full polyphase filter would be wasted work for 1.5x.
 *
 * @param {Uint8Array} pcm - PCM16LE mono input.
 * @param {number} fromRate - input sample rate.
 * @param {number} toRate - output sample rate.
 * @returns {Uint8Array} PCM16LE mono output.
 * @throws {ProviderError} when a rate is not a positive integer.
 */
export function resamplePcm16(pcm, fromRate, toRate) {
  if (!Number.isInteger(fromRate) || fromRate <= 0 || !Number.isInteger(toRate) || toRate <= 0) {
    throw new ProviderError('unsupported', 'streaming sample rates must be positive integers')
  }
  if (fromRate === toRate || pcm.byteLength < 2) return pcm
  const input = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2))
  const ratio = toRate / fromRate
  const output = new Int16Array(Math.max(1, Math.round(input.length * ratio)))
  const step = fromRate / toRate
  for (let index = 0; index < output.length; index += 1) {
    const position = index * step
    const lower = Math.floor(position)
    const upper = Math.min(lower + 1, input.length - 1)
    const fraction = position - lower
    const sample = input[lower] * (1 - fraction) + input[upper] * fraction
    output[index] = Math.max(-32768, Math.min(32767, Math.round(sample)))
  }
  return new Uint8Array(output.buffer, output.byteOffset, output.byteLength)
}

/**
 * @param {unknown} value - candidate parsed JSON.
 * @returns {Record<string, any> | undefined} the object, or undefined for arrays/scalars.
 */
export function asJsonObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
}

/**
 * Parse a text frame without leaking a SyntaxError to the session (the caller turns a missing
 * object into a protocol failure with the vendor context).
 * @param {string} text - websocket text frame.
 * @returns {Record<string, any> | undefined} parsed object, if any.
 */
export function parseJsonObject(text) {
  try {
    return asJsonObject(JSON.parse(text))
  } catch {
    return undefined
  }
}

/**
 * @param {string} vendor - provider id used in the message.
 * @param {string} detail - protocol-level explanation.
 * @returns {ProviderError} a parse failure the service can relay.
 */
export function protocolError(vendor, detail) {
  return new ProviderError('parse', `${vendor}: ${detail}`)
}

/**
 * Convert a vendor error frame into the provider taxonomy.
 * @param {string} vendor - provider id used in the message.
 * @param {unknown} code - vendor status code.
 * @param {string} detail - vendor message.
 * @returns {ProviderError} a failure with `http` when a numeric status exists.
 */
export function vendorFailure(vendor, code, detail) {
  const status = typeof code === 'number' && Number.isFinite(code) ? code : undefined
  return new ProviderError('http', `${vendor} ${status ?? 'error'}: ${detail || 'request failed'}`, {
    status,
  })
}
