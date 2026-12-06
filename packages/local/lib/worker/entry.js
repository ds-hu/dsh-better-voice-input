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
 * canonical 16 kHz mono PCM16 WAV body, the live `POST /stream/start|chunk|finish|cancel` routes
 * (X-ASR only) and `GET /health`. Requests are decoded one at a time in arrival order (native
 * inference is synchronous and CPU-bound; the streaming routes share that serial decode tail).
 * Audio never leaves this process, and terminating the process releases every model tensor.
 *
 * @module @ds-hu/dsh-bvi-local/worker/entry
 */
import { randomUUID, timingSafeEqual } from 'node:crypto'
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
/** Largest raw PCM16LE chunk accepted on a live stream (one second is 32 000 bytes). */
const STREAM_CHUNK_MAX_BYTES = 1024 * 1024
/** A live stream with no traffic for this long is dropped and its recognizer state collected. */
const STREAM_IDLE_TIMEOUT_MS = 120_000
/** PCM16LE frames are two bytes per mono 16 kHz sample. */
const PCM16_BYTES = 2
/** The only body type accepted for PCM16LE streaming chunks. */
const STREAM_CONTENT_TYPE = 'application/octet-stream'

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
 * A streaming protocol violation that is answered with an explicit HTTP status.
 *
 * The Host maps the status back onto its own `WorkerError` taxonomy, so a bad stream id, a second
 * live stream and an oversized chunk stay distinguishable from a crash.
 */
class StreamError extends Error {
  /**
   * @param {number} status - HTTP status to answer with.
   * @param {string} message - human-readable explanation.
   * @param {string} [code] - stable body code (defaults to `invalid-input`).
   */
  constructor(status, message, code = 'invalid-input') {
    super(message)
    this.name = 'StreamError'
    this.status = status
    this.code = code
  }
}

/**
 * Convert one raw PCM16LE block into normalized Float32 samples.
 * @param {Uint8Array} pcm - little-endian 16-bit mono samples.
 * @returns {Float32Array} samples in [-1, 1).
 */
function pcm16ToFloat32(pcm) {
  const count = Math.floor(pcm.byteLength / PCM16_BYTES)
  const view = new DataView(pcm.buffer, pcm.byteOffset, count * PCM16_BYTES)
  const samples = new Float32Array(count)
  for (let index = 0; index < count; index += 1) samples[index] = view.getInt16(index * PCM16_BYTES, true) / 32768
  return samples
}

/**
 * Duration of a raw PCM16LE mono 16 kHz block.
 * @param {number} bytes - accepted stream byte count.
 * @returns {number} seconds.
 */
function pcm16Seconds(bytes) {
  return bytes / (SAMPLE_RATE * PCM16_BYTES)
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
  const samples = pcm16ToFloat32(audio.subarray(parsed.dataOffset, parsed.dataOffset + parsed.dataBytes))
  return { samples, audioSeconds: pcm16Seconds(parsed.dataBytes) }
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
 * Decode every chunk the recognizer reports ready, bounded so a stuck recognizer cannot spin.
 * @param {any} recognizer - OnlineRecognizer.
 * @param {any} stream - online stream.
 * @returns {void}
 */
function decodeReady(recognizer, stream) {
  let loops = 0
  while (recognizer.isReady(stream) && loops < XASR_MAX_DECODE_LOOPS) {
    recognizer.decode(stream)
    loops += 1
  }
}

/**
 * Drain the recognizer after the last accepted frame (bounded separately from frame decodes).
 * @param {any} recognizer - OnlineRecognizer.
 * @param {any} stream - online stream.
 * @returns {void}
 */
function drainReady(recognizer, stream) {
  let loops = 0
  while (recognizer.isReady(stream) && loops < XASR_DRAIN_MAX_LOOPS) {
    recognizer.decode(stream)
    loops += 1
  }
}

/**
 * Incremental X-ASR session manager: one live recognizer stream per worker, driven by the Host
 * over the private `/stream/*` loopback routes.
 *
 * The session keeps the exact model configuration used by the batch path; it only splits the
 * documented shutdown protocol (drain → two 480 ms silence chunks → `inputFinished()` → drain)
 * from the per-chunk decode loop, and reports the cumulative partial text after every chunk.
 * A stream that receives no traffic for two minutes is silently dropped (the service also caps
 * session idle time; this is the worker-side backstop so a vanished browser cannot pin memory).
 * @param {any} recognizer - loaded OnlineRecognizer.
 * @param {Record<string, any>} adapter - family adapter (sanitize/validateLanguage policy).
 * @returns {{
 *   start: (language: string) => { streamId: string },
 *   chunk: (streamId: string, pcm: Uint8Array) => { partial: string, bytes: number },
 *   finish: (streamId: string) => { text: string, audioSeconds: number },
 *   cancel: (streamId: string) => { ok: true },
 *   release: () => void,
 * }} streaming session manager.
 */
function createStreamingSession(recognizer, adapter) {
  /** @type {{ id: string, stream: any, bytes: number, timer: NodeJS.Timeout|undefined }|null} */
  let live = null
  /** Drop the live stream and let the GC reclaim its decoder state. @returns {void} */
  const release = () => {
    if (live === null) return
    if (live.timer !== undefined) clearTimeout(live.timer)
    live = null
  }
  /** @returns {void} */
  const armIdleTimer = () => {
    if (live === null) return
    if (live.timer !== undefined) clearTimeout(live.timer)
    live.timer = setTimeout(release, STREAM_IDLE_TIMEOUT_MS)
    live.timer.unref?.()
  }
  /**
   * Resolve the live stream named by the Host or throw the matching protocol error.
   * @param {string} streamId - opaque session id returned by `start`.
   * @returns {{ id: string, stream: any, bytes: number, timer: NodeJS.Timeout|undefined }} live session.
   */
  const requireLive = (streamId) => {
    if (typeof streamId !== 'string' || streamId === '') throw new StreamError(400, 'A stream id is required')
    if (live === null || live.id !== streamId) throw new StreamError(404, `Unknown streaming session: ${streamId}`, 'not-found')
    return live
  }
  return {
    start(language) {
      adapter.validateLanguage(language)
      if (live !== null) throw new StreamError(409, 'A streaming session is already active', 'busy')
      live = { id: randomUUID(), stream: recognizer.createStream(), bytes: 0, timer: undefined }
      armIdleTimer()
      return { streamId: live.id }
    },
    chunk(streamId, pcm) {
      const session = requireLive(streamId)
      session.stream.acceptWaveform({ samples: pcm16ToFloat32(pcm), sampleRate: SAMPLE_RATE })
      decodeReady(recognizer, session.stream)
      session.bytes += pcm.byteLength
      armIdleTimer()
      return { partial: adapter.sanitize(recognizer.getResult(session.stream).text), bytes: pcm.byteLength }
    },
    finish(streamId) {
      const session = requireLive(streamId)
      try {
        drainReady(recognizer, session.stream)
        // Two model chunks of silence stop the last characters from being dropped (docs §8.3).
        const padding = new Float32Array(Math.round(XASR_MODEL_CHUNK_SECONDS * SAMPLE_RATE))
        for (let index = 0; index < XASR_TAIL_PADDING_CHUNKS; index += 1) {
          session.stream.acceptWaveform({ samples: padding, sampleRate: SAMPLE_RATE })
          drainReady(recognizer, session.stream)
        }
        session.stream.inputFinished()
        drainReady(recognizer, session.stream)
        return { text: adapter.sanitize(recognizer.getResult(session.stream).text), audioSeconds: pcm16Seconds(session.bytes) }
      } finally {
        release()
      }
    },
    cancel(streamId) {
      requireLive(streamId)
      release()
      return { ok: true }
    },
    release,
  }
}

/**
 * Own one loaded recognizer and the family-specific decode policy.
 * @param {{ sherpa: any, model: Record<string, any>, variant: Record<string, any>, paths: Record<string, string>, adapter: Record<string, any>, config: Record<string, any> }} options - loaded runtime.
 * @returns {{ transcribe: (audio: Uint8Array, language: string) => Record<string, any>, streaming?: ReturnType<typeof createStreamingSession> }} synchronous transcription handle plus the optional live-stream manager.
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
    const transcribe = (audio, language) => transcribeOnline(recognizer, adapter, audio, language)
    // Live streaming is a documented X-ASR capability only; another online model would have to
    // bring its own incremental shutdown protocol before it could advertise `streaming: true`.
    return model.family === 'x-asr'
      ? { transcribe, streaming: createStreamingSession(recognizer, adapter) }
      : { transcribe }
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
  for (let offset = 0; offset < samples.length; offset += XASR_FRAME_SAMPLES) {
    stream.acceptWaveform({ samples: samples.subarray(offset, offset + XASR_FRAME_SAMPLES), sampleRate: SAMPLE_RATE })
    decodeReady(recognizer, stream)
  }
  drainReady(recognizer, stream)
  // Two model chunks of silence stop the last characters from being dropped (docs §8.3).
  const padding = new Float32Array(Math.round(XASR_MODEL_CHUNK_SECONDS * SAMPLE_RATE))
  for (let index = 0; index < XASR_TAIL_PADDING_CHUNKS; index += 1) {
    stream.acceptWaveform({ samples: padding, sampleRate: SAMPLE_RATE })
    drainReady(recognizer, stream)
  }
  stream.inputFinished()
  drainReady(recognizer, stream)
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
 * @param {{
 *   token: string,
 *   maxAudioBytes: number,
 *   transcribe: (audio: Uint8Array, language: string) => { text: string, audioSeconds: number },
 *   streaming?: ReturnType<typeof createStreamingSession>,
 *   family: string,
 *   variantId: string,
 * }} options - server configuration; `streaming` is present only for X-ASR.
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
    /**
     * Answer one failed streaming request (protocol violations carry their own status).
     * @param {unknown} error - thrown value.
     * @returns {void}
     */
    const replyStreamFailure = (error) => {
      if (error instanceof StreamError) {
        reply(error.status, { error: error.message, code: error.code })
        return
      }
      const isInput = error instanceof AdapterInputError
      reply(isInput ? 400 : 500, {
        error: error instanceof Error ? error.message : String(error),
        ...isInput ? { code: 'invalid-input' } : {},
      })
    }
    if (request.method === 'POST' && url.pathname.startsWith('/stream/')) {
      const streaming = options.streaming
      if (streaming === undefined) {
        request.resume()
        reply(400, { error: 'Live streaming is only available for the X-ASR family', code: 'invalid-input' })
        return
      }
      if (url.pathname === '/stream/start') {
        request.resume()
        try {
          reply(200, streaming.start(url.searchParams.get('language') ?? 'auto'))
        } catch (error) {
          replyStreamFailure(error)
        }
        return
      }
      const streamId = url.searchParams.get('stream') ?? ''
      if (url.pathname === '/stream/chunk') {
        const length = Number(request.headers['content-length'])
        if (!Number.isSafeInteger(length) || length < PCM16_BYTES || length > STREAM_CHUNK_MAX_BYTES || length % PCM16_BYTES !== 0) {
          request.resume()
          reply(413, { error: 'Invalid streaming chunk size', code: 'invalid-input' })
          return
        }
        const contentType = String(request.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
        if (contentType !== STREAM_CONTENT_TYPE) {
          request.resume()
          reply(415, { error: 'Streaming chunks must be application/octet-stream', code: 'invalid-input' })
          return
        }
        void (async () => {
          try {
            const pcm = await readBody(request)
            if (pcm.byteLength !== length) throw new StreamError(413, 'Streaming chunk body does not match its declared size')
            reply(200, await enqueue(() => streaming.chunk(streamId, pcm)))
          } catch (error) {
            replyStreamFailure(error)
          }
        })()
        return
      }
      if (url.pathname === '/stream/finish') {
        request.resume()
        void (async () => {
          try {
            reply(200, await enqueue(() => streaming.finish(streamId)))
          } catch (error) {
            replyStreamFailure(error)
          }
        })()
        return
      }
      if (url.pathname === '/stream/cancel') {
        request.resume()
        try {
          reply(200, streaming.cancel(streamId))
        } catch (error) {
          replyStreamFailure(error)
        }
        return
      }
      request.resume()
      reply(404, { error: 'Unknown endpoint', code: 'not-found' })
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
    streaming: transcriber.streaming,
    transcribe: (audio, language) => {
      const started = performance.now()
      const { text, audioSeconds } = transcriber.transcribe(audio, language)
      return { text, audioSeconds, inferenceSeconds: (performance.now() - started) / 1000 }
    },
  })
  process.stdout.write(`${JSON.stringify({ port: server.port })}\n`)
}

main().catch(fail)
