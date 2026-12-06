/**
 * Private worker entry for one local model family.
 *
 * The Host forks this file, passes `{ family, variantId, variantDir, config }` as JSON in
 * `argv[2]` and the bearer secret in `BVI_SPEECH_TOKEN` (removed from the environment once
 * read). The worker loads `sherpa-onnx-node`, builds the family-specific recognizer from the
 * catalog variant directory, then listens on an ephemeral loopback port. Its **only** stdout
 * output is the one-line readiness frame `{"port":N}`; diagnostics go to stderr and a failure
 * before readiness exits non-zero so the Host can surface the message in the preparation state.
 *
 * The loopback protocol is private: authenticated `POST /transcribe?language=<code>` with a
 * canonical 16 kHz mono PCM16 WAV body and `GET /health`. Requests are decoded one at a time in
 * arrival order (native inference is synchronous and CPU-bound). Audio never leaves this process,
 * and terminating the process releases every model tensor.
 *
 * @module @ds-hu/dsh-bvi-local/worker/entry
 */
import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { LOCAL_MODELS } from '@ds-hu/dsh-bvi-core/catalog/local.js'
import { MAX_WAV_BYTES, parseWav } from '@ds-hu/dsh-bvi-core/wav.js'
import { AdapterInputError, LONG_AUDIO_SECONDS, joinChunkTexts, adapterFor } from './adapters.js'

/** The canonical intake format every request must use. */
const SAMPLE_RATE = 16_000
/** Bytes in the fetch body window accepted from the Host (a valid WAV needs at least 44). */
const MIN_WAV_BYTES = 44
/** Silero VAD window size for 16 kHz audio (must match the model's training window). */
const VAD_WINDOW_SAMPLES = 512
/** Longest single VAD segment; longer speech is split at the next silence. */
const VAD_MAX_SPEECH_SECONDS = 24
/** Silence that separates two speech segments. */
const VAD_MIN_SILENCE_SECONDS = 0.5
/** Shortest retained speech segment. */
const VAD_MIN_SPEECH_SECONDS = 0.25
/** Silero speech probability threshold. */
const VAD_THRESHOLD = 0.5
/** Audio restored ahead of the first segment because a cold detector reports its onset late. */
const VAD_ONSET_PADDING_SECONDS = 0.3
/** X-ASR frame length: 200 ms of 16 kHz audio. */
const XASR_FRAME_SAMPLES = 3_200
/** Upper bound on decodes per accepted X-ASR frame (guards against a stuck recognizer). */
const XASR_MAX_DECODE_LOOPS = 8
/** X-ASR silence padding chunks fed before `inputFinished()` (2 × 480 ms). */
const XASR_TAIL_PADDING_CHUNKS = 2
/** One X-ASR model chunk in seconds. */
const XASR_MODEL_CHUNK_SECONDS = 0.480
/** Upper bound on final drain loops after the input is finished. */
const XASR_DRAIN_MAX_LOOPS = 512
/** Requests accepted before the worker starts answering `429` (the Host caps itself at 4). */
const MAX_QUEUED_REQUESTS = 8

/**
 * Write a fatal diagnostic to stderr and exit non-zero once flushed.
 * @param {unknown} error - thrown value.
 * @returns {void} the process terminates from the flush callback.
 */
function fail(error) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.exitCode = 1
  try {
    process.stderr.write(`${message}\n`, () => { process.exit(1) })
  } catch {
    process.exit(1)
  }
  // A broken or back-pressured stderr must never leave a half-started worker alive.
  setTimeout(() => { process.exit(1) }, 5_000).unref()
}

process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)

/**
 * @param {unknown} value - candidate.
 * @returns {value is Record<string, any>} whether the value is a plain object.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {unknown} value - candidate.
 * @param {string} name - field name for the error message.
 * @returns {string} the non-empty string.
 */
function requiredString(value, name) {
  if (typeof value !== 'string' || value === '') throw new Error(`Worker payload is missing ${name}`)
  return value
}

/**
 * Decode the canonical WAV body into Float32 samples.
 * @param {Uint8Array} audio - request body.
 * @returns {{ samples: Float32Array, audioSeconds: number }} mono 16 kHz samples and duration.
 * @throws {AdapterInputError} when the body is not the canonical intake format.
 */
function decodeInput(audio) {
  let parsed
  try {
    parsed = parseWav(audio)
  } catch (error) {
    throw new AdapterInputError(`Invalid speech WAV: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  if (parsed.sampleRate !== SAMPLE_RATE) throw new AdapterInputError(`Invalid speech WAV: expected ${SAMPLE_RATE} Hz, received ${parsed.sampleRate} Hz`)
  if (parsed.channels !== 1) throw new AdapterInputError('Invalid speech WAV: expected mono audio')
  const count = Math.floor(parsed.dataBytes / 2)
  const samples = new Float32Array(count)
  const view = new DataView(audio.buffer, audio.byteOffset + parsed.dataOffset, count * 2)
  for (let index = 0; index < count; index += 1) samples[index] = view.getInt16(index * 2, true) / 32768
  return { samples, audioSeconds: parsed.dataBytes / (SAMPLE_RATE * 2) }
}

/**
 * Build the VAD detector for families that segment audio.
 * @param {any} sherpa - loaded sherpa-onnx-node module.
 * @param {string} vadPath - verified Silero VAD ONNX file.
 * @returns {any} VoiceActivityDetector instance.
 */
function createVad(sherpa, vadPath) {
  return new sherpa.Vad({
    sileroVad: {
      model: vadPath,
      threshold: VAD_THRESHOLD,
      minSilenceDuration: VAD_MIN_SILENCE_SECONDS,
      minSpeechDuration: VAD_MIN_SPEECH_SECONDS,
      maxSpeechDuration: VAD_MAX_SPEECH_SECONDS,
      windowSize: VAD_WINDOW_SAMPLES,
    },
    sampleRate: SAMPLE_RATE,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  }, VAD_MAX_SPEECH_SECONDS + VAD_MIN_SILENCE_SECONDS + 1)
}

/**
 * Own one loaded recognizer and the family-specific decode policy.
 * @param {{ sherpa: any, model: Record<string, any>, variant: Record<string, any>, paths: Record<string, string>, adapter: Record<string, any>, config: Record<string, any> }} options - loaded runtime.
 * @returns {{ transcribe: (audio: Uint8Array, language: string) => Record<string, any> }} synchronous transcription handle.
 */
function createTranscriber(options) {
  const { sherpa, model, adapter, paths, config } = options
  const threads = Number.isSafeInteger(config.threads) && config.threads > 0 ? config.threads : model.runtime.threads
  const vadPath = typeof config.vadPath === 'string' && config.vadPath !== '' ? config.vadPath : undefined
  const segmentation = model.runtime.segmentation
  const vad = vadPath !== undefined && (segmentation === 'vad' || segmentation === 'vad-long')
    ? createVad(sherpa, vadPath)
    : undefined

  if (model.runtime.kind === 'online') {
    const recognizer = new sherpa.OnlineRecognizer(adapter.configure(paths, { threads }))
    return { transcribe: (audio, language) => transcribeOnline(recognizer, adapter, audio, language) }
  }

  const recognizer = new sherpa.OfflineRecognizer(adapter.configure(paths, { threads, language: 'auto' }))
  /**
   * Decode one segment of samples.
   * @param {Float32Array} samples - mono 16 kHz speech.
   * @param {string} language - requested language code.
   * @returns {string} sanitized segment text.
   */
  const decodeSegment = (samples, language) => {
    const stream = recognizer.createStream()
    for (const [key, value] of adapter.streamOptions(language)) stream.setOption(key, value)
    stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE })
    recognizer.decode(stream)
    return adapter.sanitize(recognizer.getResult(stream).text)
  }
  /**
   * Recognize one whole recording (no segmentation).
   * @param {Float32Array} samples - mono 16 kHz speech.
   * @param {string} language - requested language code.
   * @returns {string} transcript.
   */
  const decodeWhole = (samples, language) => decodeSegment(samples, language)
  /**
   * Recognize audio segmented by Silero VAD at natural pauses.
   * @param {Float32Array} samples - mono 16 kHz speech.
   * @param {string} language - requested language code.
   * @returns {string} joined transcript.
   */
  const decodeSegmented = (samples, language) => {
    if (vad === undefined) throw new Error(`${model.family}: the shared VAD asset is not installed`)
    vad.reset()
    const onsetPadding = Math.round(VAD_ONSET_PADDING_SECONDS * SAMPLE_RATE)
    /** @type {string[]} */
    const texts = []
    let isFirstSegment = true
    const drain = () => {
      while (!vad.isEmpty()) {
        const segment = vad.front(false)
        let speech = segment.samples
        if (isFirstSegment) {
          isFirstSegment = false
          const from = Math.max(0, segment.start - onsetPadding)
          if (from < segment.start) {
            const restored = new Float32Array(segment.start - from + speech.length)
            restored.set(samples.subarray(from, segment.start))
            restored.set(speech, segment.start - from)
            speech = restored
          }
        }
        texts.push(decodeSegment(speech, language))
        vad.pop()
      }
    }
    for (let offset = 0; offset < samples.length; offset += VAD_WINDOW_SAMPLES) {
      vad.acceptWaveform(samples.subarray(offset, offset + VAD_WINDOW_SAMPLES))
      drain()
    }
    vad.flush()
    drain()
    return joinChunkTexts(texts)
  }
  return {
    /**
     * @param {Uint8Array} audio - canonical WAV bytes.
     * @param {string} language - requested language code.
     * @returns {{ text: string, audioSeconds: number }} transcript.
     */
    transcribe(audio, language) {
      const { samples, audioSeconds } = decodeInput(audio)
      if (adapter.languageSensitive) recognizer.setConfig(adapter.configure(paths, { threads, language }))
      adapter.validateLanguage(language)
      let text
      if (segmentation === 'whole') text = decodeWhole(samples, language)
      else if (segmentation === 'vad') text = decodeSegmented(samples, language)
      else if (segmentation === 'vad-long') {
        text = audioSeconds <= LONG_AUDIO_SECONDS ? decodeWhole(samples, language) : decodeSegmented(samples, language)
      } else throw new Error(`${model.family}: unsupported segmentation policy: ${String(segmentation)}`)
      return { text, audioSeconds }
    },
  }
}

/**
 * Recognize one recording with X-ASR's streaming recognizer, including the documented shutdown
 * protocol: drain, feed two 480 ms silence chunks, call `inputFinished()`, drain again.
 * @param {any} recognizer - OnlineRecognizer.
 * @param {Record<string, any>} adapter - family adapter.
 * @param {Uint8Array} audio - canonical WAV bytes.
 * @param {string} language - requested language code (unused by X-ASR).
 * @returns {{ text: string, audioSeconds: number }} transcript.
 */
function transcribeOnline(recognizer, adapter, audio, language) {
  adapter.validateLanguage(language)
  const { samples, audioSeconds } = decodeInput(audio)
  const stream = recognizer.createStream()
  const drain = () => {
    let loops = 0
    while (recognizer.isReady(stream) && loops < XASR_DRAIN_MAX_LOOPS) {
      recognizer.decode(stream)
      loops += 1
    }
  }
  for (let offset = 0; offset < samples.length; offset += XASR_FRAME_SAMPLES) {
    stream.acceptWaveform({ samples: samples.subarray(offset, offset + XASR_FRAME_SAMPLES), sampleRate: SAMPLE_RATE })
    let loops = 0
    while (recognizer.isReady(stream) && loops < XASR_MAX_DECODE_LOOPS) {
      recognizer.decode(stream)
      loops += 1
    }
  }
  drain()
  // Two model chunks of silence stop the last characters from being dropped (docs §8.3).
  const padding = new Float32Array(Math.round(XASR_MODEL_CHUNK_SECONDS * SAMPLE_RATE))
  for (let index = 0; index < XASR_TAIL_PADDING_CHUNKS; index += 1) {
    stream.acceptWaveform({ samples: padding, sampleRate: SAMPLE_RATE })
    drain()
  }
  stream.inputFinished()
  drain()
  return { text: adapter.sanitize(recognizer.getResult(stream).text), audioSeconds }
}

/**
 * Read the complete request body (the content-length cap is checked before this runs).
 * @param {import('node:http').IncomingMessage} request - HTTP request.
 * @returns {Promise<Uint8Array>} body bytes.
 */
async function readBody(request) {
  /** @type {Buffer[]} */
  const chunks = []
  for await (const chunk of request) chunks.push(/** @type {Buffer} */ (chunk))
  return Buffer.concat(chunks)
}

/**
 * Bind the authenticated loopback listener.
 * @param {{ token: string, maxAudioBytes: number, transcribe: (audio: Uint8Array, language: string) => { text: string, audioSeconds: number }, family: string, variantId: string }} options - server configuration.
 * @returns {Promise<{ port: number, close: () => Promise<void> }>} listening server handle.
 */
async function startServer(options) {
  const expected = Buffer.from(`Bearer ${options.token}`)
  let pending = 0
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve()
  /**
   * @param {(audio: Uint8Array, language: string) => { text: string, audioSeconds: number }} job - decode work.
   * @returns {Promise<{ text: string, audioSeconds: number }>} transcript.
   */
  const enqueue = (job) => {
    const run = tail.then(() => job(), () => job())
    tail = run.then(() => undefined, () => undefined)
    return run
  }
  const server = createServer((request, response) => {
    /**
     * @param {number} status - HTTP status.
     * @param {Record<string, any>} payload - JSON body.
     * @returns {void}
     */
    const reply = (status, payload) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify(payload))
    }
    const authorization = Buffer.from(request.headers.authorization ?? '')
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      request.resume()
      reply(401, { error: 'Unauthorized', code: 'unauthorized' })
      return
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/health') {
      request.resume()
      reply(200, { ok: true, family: options.family, variant: options.variantId })
      return
    }
    if (request.method !== 'POST' || url.pathname !== '/transcribe') {
      request.resume()
      reply(404, { error: 'Unknown endpoint', code: 'not-found' })
      return
    }
    const length = Number(request.headers['content-length'])
    if (!Number.isSafeInteger(length) || length < MIN_WAV_BYTES || length > options.maxAudioBytes) {
      request.resume()
      reply(413, { error: 'Invalid speech audio size', code: 'invalid-input' })
      return
    }
    if (pending >= MAX_QUEUED_REQUESTS) {
      request.resume()
      reply(429, { error: 'Speech worker queue is full', code: 'busy' })
      return
    }
    const language = url.searchParams.get('language') ?? 'auto'
    pending += 1
    void (async () => {
      try {
        const audio = await readBody(request)
        const result = await enqueue(() => options.transcribe(audio, language))
        reply(200, result)
      } catch (error) {
        const isInput = error instanceof AdapterInputError
        reply(isInput ? 400 : 500, {
          error: error instanceof Error ? error.message : String(error),
          ...isInput ? { code: 'invalid-input' } : {},
        })
      } finally {
        pending -= 1
      }
    })()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const address = server.address()
  if (address === null || typeof address !== 'object') throw new Error('Speech worker failed to bind a loopback port')
  return {
    port: address.port,
    close: async () => {
      await new Promise((resolve) => { server.close(() => { resolve() }) })
    },
  }
}

/**
 * Read and validate the Host payload, load the model and start the loopback server.
 * @returns {Promise<void>} resolves once the readiness frame is written.
 */
async function main() {
  if (process.argv[2] === undefined) throw new Error('Speech worker was started without a payload')
  const payload = JSON.parse(process.argv[2])
  if (!isPlainObject(payload)) throw new Error('Speech worker payload must be a JSON object')
  const family = requiredString(payload.family, 'family')
  const variantId = requiredString(payload.variantId, 'variantId')
  const variantDir = requiredString(payload.variantDir, 'variantDir')
  if (!isPlainObject(payload.config)) throw new Error('Speech worker payload is missing config')
  const config = payload.config
  const token = requiredString(process.env.BVI_SPEECH_TOKEN, 'BVI_SPEECH_TOKEN')
  delete process.env.BVI_SPEECH_TOKEN
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Speech worker token must be 64 lowercase hex characters')
  const maxAudioBytes = Number.isSafeInteger(config.maxAudioBytes) && config.maxAudioBytes >= MIN_WAV_BYTES
    ? config.maxAudioBytes
    : MAX_WAV_BYTES

  const model = LOCAL_MODELS.find((entry) => entry.family === family)
  if (model === undefined) throw new Error(`Local model family is not in the catalog: ${family}`)
  const variant = model.variants.find((entry) => entry.id === variantId)
  if (variant === undefined) throw new Error(`Local model variant is not in the catalog: ${family}/${variantId}`)
  /** @type {Record<string, string>} */
  const paths = {}
  for (const file of variant.files) paths[file.relativePath] = join(variantDir, ...file.relativePath.split('/'))

  const adapter = adapterFor(family)
  // sherpa-onnx-node is a CommonJS Node-API binding with no type declarations; load it here so the
  // worker (never the Host) pays the native load.
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node')
  const transcriber = createTranscriber({ sherpa, model, variant, paths, adapter, config })
  const server = await startServer({
    token,
    maxAudioBytes,
    family,
    variantId,
    transcribe: (audio, language) => {
      const started = performance.now()
      const { text, audioSeconds } = transcriber.transcribe(audio, language)
      return { text, audioSeconds, inferenceSeconds: (performance.now() - started) / 1000 }
    },
  })
  process.stdout.write(`${JSON.stringify({ port: server.port })}\n`)
}

main().catch(fail)
