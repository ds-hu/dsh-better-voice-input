/**
 * Canonical intake contract: the browser always records 16 kHz mono PCM16 WAV, and the service
 * rejects everything else before a provider sees it. These tests pin the container parser, the
 * size/duration limits and the sample conversions used by the local recognizers.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_WAV_BYTES,
  WavError,
  encodeWav,
  parseWav,
  resampleLinear,
  validateWav,
  wavToFloat32,
  wavToPcm16,
} from '../packages/core/lib/wav.js'

/**
 * @param {Uint8Array} bytes - canonical WAV.
 * @param {number} offset - byte offset.
 * @param {number} value - little-endian value.
 * @param {number} width - bytes to write.
 */
function writeInt(bytes, offset, value, width) {
  for (let index = 0; index < width; index += 1) bytes[offset + index] = (value >>> (8 * index)) & 0xff
}

/**
 * Rewrite the header of a canonical mono WAV into a stereo one (data untouched), which the
 * container parser accepts but `validateWav` must reject as non-canonical intake.
 * @param {Uint8Array} canonical - mono WAV from `encodeWav`.
 * @returns {Uint8Array} structurally valid stereo WAV.
 */
function toStereo(canonical) {
  const bytes = canonical.slice()
  const dataBytes = bytes.byteLength - 44
  writeInt(bytes, 4, bytes.byteLength - 8, 4) // RIFF size
  writeInt(bytes, 22, 2, 2) // channels
  writeInt(bytes, 28, 16_000 * 4, 4) // byte rate
  writeInt(bytes, 32, 4, 2) // block align
  writeInt(bytes, 40, dataBytes, 4) // data size (unchanged bytes, now interleaved conceptually)
  return bytes
}

/**
 * @param {unknown} error - thrown value.
 * @param {string} code - expected `WavError` code.
 */
function assertWavError(error, code) {
  assert.ok(error instanceof WavError, `expected WavError, got ${error}`)
  assert.equal(error.name, 'WavError')
  assert.equal(error.code, code)
}

test('encodeWav writes a canonical 44-byte-header PCM16 mono container', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2])
  const bytes = encodeWav(samples, 16_000)
  assert.equal(bytes.byteLength, 44 + samples.length * 2)
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF')
  assert.equal(String.fromCharCode(...bytes.slice(8, 12)), 'WAVE')
  assert.equal(String.fromCharCode(...bytes.slice(12, 16)), 'fmt ')
  assert.equal(String.fromCharCode(...bytes.slice(36, 40)), 'data')

  const parsed = parseWav(bytes)
  assert.deepEqual(parsed, {
    sampleRate: 16_000,
    channels: 1,
    bitsPerSample: 16,
    audioFormat: 1,
    dataOffset: 44,
    dataBytes: samples.length * 2,
    byteLength: bytes.byteLength,
  })
  // Out-of-range floats clamp to full scale; NaN becomes silence.
  const pcm = wavToPcm16(bytes)
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  assert.deepEqual(
    Array.from({ length: samples.length }, (_unused, index) => view.getInt16(index * 2, true)),
    [0, 16384, -16384, 32767, -32768, 32767, -32768],
  )
})

test('encodeWav rejects unsupported sample arrays and sample rates', () => {
  assert.throws(() => encodeWav('not samples'), TypeError)
  assert.throws(() => encodeWav(new Float32Array(0), 0), TypeError)
  assert.throws(() => encodeWav(new Float32Array(0), 1.5), TypeError)
  // A plain array is accepted and an empty recording is still structurally valid.
  assert.equal(parseWav(encodeWav([], 16_000)).dataBytes, 0)
})

test('parseWav rejects non-WAV, empty and inconsistent payloads', () => {
  assert.throws(() => parseWav(new Uint8Array(0)), (error) => assertWavError(error, 'empty') || true)
  assert.throws(() => parseWav(new Uint8Array([1, 2, 3, 4])), (error) => assertWavError(error, 'not-wav') || true)
  assert.throws(() => parseWav(new TextEncoder().encode('hello world')), (error) => {
    assertWavError(error, 'not-wav')
    return true
  })

  const canonical = encodeWav(new Float32Array(8), 16_000)
  const wrongRiffSize = canonical.slice()
  writeInt(wrongRiffSize, 4, 0, 4)
  assert.throws(() => parseWav(wrongRiffSize), (error) => assertWavError(error, 'unsupported-format') || true)

  const truncated = canonical.slice(0, canonical.byteLength - 1)
  assert.throws(() => parseWav(truncated), (error) => assertWavError(error, 'unsupported-format') || true)

  const tooDeep = canonical.slice()
  writeInt(tooDeep, 40, 0xffff_ff00, 4) // data chunk size overruns the file
  assert.throws(() => parseWav(tooDeep), (error) => assertWavError(error, 'unsupported-format') || true)

  const notPcm = canonical.slice()
  writeInt(notPcm, 20, 3, 2) // IEEE float
  assert.throws(() => parseWav(notPcm), (error) => assertWavError(error, 'unsupported-format') || true)

  const eightBit = canonical.slice()
  writeInt(eightBit, 34, 8, 2)
  assert.throws(() => parseWav(eightBit), (error) => assertWavError(error, 'unsupported-format') || true)
})

test('parseWav accepts extra chunks and word-aligned padding', () => {
  const canonical = encodeWav(new Float32Array(4), 16_000)
  // Insert one odd-sized LIST chunk between fmt and data; RIFF pads it with one byte.
  const extra = new TextEncoder().encode('LIST')
  const payload = new Uint8Array([1, 2, 3]) // odd size
  const head = canonical.slice(0, 36)
  const dataChunk = canonical.slice(36)
  const bytes = new Uint8Array(canonical.byteLength + 8 + payload.byteLength + 1)
  bytes.set(head, 0)
  bytes.set(extra, 36)
  writeInt(bytes, 40, payload.byteLength, 4)
  bytes.set(payload, 44)
  bytes.set(dataChunk, 48) // 44 + 3 + 1 pad byte
  writeInt(bytes, 4, bytes.byteLength - 8, 4)
  const parsed = parseWav(bytes)
  // 36-byte prefix + LIST header/body/pad (4 + 3 + 1) => the data chunk starts at 44 + 4 = 48.
  assert.equal(parsed.dataOffset, 56)
  assert.equal(parsed.dataBytes, 8)
})

test('validateWav accepts canonical intake and enforces size and duration limits', () => {
  const oneSecond = encodeWav(new Float32Array(16_000), 16_000)
  assert.deepEqual(validateWav(oneSecond), {
    sampleRate: 16_000,
    channels: 1,
    bitsPerSample: 16,
    durationSeconds: 1,
    dataBytes: 32_000,
  })
  assert.equal(MAX_WAV_BYTES, 4 * 1024 * 1024)

  assert.throws(() => validateWav(new Uint8Array(0)), (error) => assertWavError(error, 'empty') || true)
  assert.throws(() => validateWav(oneSecond, { maxAudioBytes: 1_000 }), (error) => {
    assertWavError(error, 'too-large')
    return true
  })
  assert.throws(() => validateWav(oneSecond, { maxDurationSeconds: 0.5 }), (error) => {
    assertWavError(error, 'too-long')
    return true
  })
})

test('validateWav rejects non-canonical format and sample rate', () => {
  const canonical = encodeWav(new Float32Array(16), 16_000)
  assert.throws(() => validateWav(toStereo(canonical)), (error) => assertWavError(error, 'unsupported-format') || true)

  const eightKilohertz = encodeWav(new Float32Array(800), 8_000)
  assert.equal(parseWav(eightKilohertz).sampleRate, 8_000, 'the container itself stays valid')
  assert.throws(() => validateWav(eightKilohertz), (error) => assertWavError(error, 'unsupported-format') || true)

  const floatPcm = canonical.slice()
  writeInt(floatPcm, 20, 3, 2)
  assert.throws(() => validateWav(floatPcm), (error) => assertWavError(error, 'unsupported-format') || true)
})

test('wavToFloat32 decodes little-endian PCM16 into [-1, 1]', () => {
  const samples = new Float32Array([0, 0.25, -0.25, 1, -1])
  const bytes = encodeWav(samples, 16_000)
  const decoded = wavToFloat32(bytes)
  assert.equal(decoded.length, samples.length)
  for (let index = 0; index < samples.length; index += 1) {
    assert.ok(Math.abs(decoded[index] - Math.max(-1, Math.min(1, samples[index]))) <= 1 / 32768, `sample ${index}`)
  }
})

test('wavToFloat32 rejects multi-channel recordings', () => {
  const stereo = toStereo(encodeWav(new Float32Array(16), 16_000))
  assert.throws(() => wavToFloat32(stereo), (error) => assertWavError(error, 'unsupported-format') || true)
})

test('resampleLinear converts between rates and preserves duration', () => {
  const input = Float32Array.from({ length: 1_600 }, (_unused, index) => Math.sin((index / 1_600) * Math.PI * 2))
  const down = resampleLinear(input, 16_000, 8_000)
  assert.equal(down.length, 800)
  assert.ok(Math.abs(down[0] - input[0]) < 1e-6)
  assert.ok(Math.abs(down[399] - input[798]) < 1e-3)

  const up = resampleLinear(input, 8_000, 16_000)
  assert.equal(up.length, 3_200)
  // The same rate is a copy, never the same array instance.
  const same = resampleLinear(input, 16_000, 16_000)
  assert.equal(same.length, input.length)
  assert.notEqual(same, input)
  assert.equal(resampleLinear([], 16_000, 8_000).length, 0)
  assert.throws(() => resampleLinear('nope', 16_000, 8_000), TypeError)
  assert.throws(() => resampleLinear(input, 0, 8_000), TypeError)
})
