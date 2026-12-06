#!/usr/bin/env node
/**
 * CI-only smoke test for the local sherpa-onnx providers.
 *
 * This is the acceptance test for the parts unit tests cannot cover: a real model download,
 * a real worker process loading a real recognizer and a real transcription. It is deliberately
 * *not* part of `npm test`; `.github/workflows/local-models-smoke.yml` runs it on demand
 * (`workflow_dispatch`) because it downloads hundreds of megabytes per family.
 *
 * Usage (inside the repository, after `npm ci`):
 *   node scripts/smoke-local-models.mjs --family sensevoice
 *   node scripts/smoke-local-models.mjs --family qwen3-asr --variant qwen3-0.6b-int8 --expect-text
 *   node scripts/smoke-local-models.mjs --family all --model-cache .smoke-models
 *
 * The script drives the plugin through its public seam: it applies the real `packages/local`
 * row to a minimal fake ctx, lets the registered provider download/prepare itself, then calls
 * `transcribe` with a canonical 16 kHz mono PCM16 WAV. When the provider also exposes the
 * v0.2 `bviStreaming` extension (local X-ASR), the same recording is pushed chunk by chunk
 * through a live session so the incremental decode path is exercised for real too. Finally the
 * managed model directory is handed back through `prepare({ modelDir })` to prove the v0.4
 * in-place reuse path verifies and loads the same files without downloading anything.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const LOCAL_ROW = path.join(REPO_ROOT, 'packages/local/lib/index.js')
const CORE_CATALOG = path.join(REPO_ROOT, 'packages/core/lib/catalog/local.js')

/** Default speech samples, tried in order. Override with SMOKE_WAV_URL. */
const WAV_SOURCES = [
  'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/test_wavs/zh.wav',
  'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/test_wavs/zh.wav',
]

/** Families whose default sample should produce actual Chinese/English text. */
const EXPECT_TEXT_FAMILIES = new Set(['sensevoice', 'funasr-nano', 'qwen3-asr', 'firered-asr', 'x-asr'])

/** @param {string[]} argv - process argv. */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const flags = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg.startsWith('--')) throw new Error(`unexpected argument ${arg}`)
    const key = arg.slice(2)
    const value = argv[index + 1] !== undefined && !argv[index + 1].startsWith('--') ? argv[++index] : 'true'
    flags[key] = value
  }
  return flags
}

/** @param {string} text - progress line. */
function log(text) {
  console.log(`[smoke-local] ${text}`)
}

/**
 * Download the first reachable sample WAV (or reuse the cached one).
 * @param {string} cacheDir - directory that survives between workflow runs.
 * @returns {Promise<Uint8Array>} canonical WAV bytes.
 */
async function sampleWav(cacheDir) {
  const cached = path.join(cacheDir, 'sample.wav')
  try {
    const bytes = await readFile(cached)
    if (isRiffWave(bytes)) return bytes
  } catch {
    // not downloaded yet
  }
  const sources = process.env.SMOKE_WAV_URL ? [process.env.SMOKE_WAV_URL] : WAV_SOURCES
  let lastFailure
  for (const url of sources) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        log(`downloading sample ${url} (attempt ${attempt})`)
        const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
        await mkdir(path.dirname(cached), { recursive: true })
        await pipeline(response.body, createWriteStream(cached))
        const bytes = await readFile(cached)
        if (!isRiffWave(bytes)) throw new Error('downloaded payload is not a WAV file')
        return bytes
      } catch (failure) {
        lastFailure = failure
        log(`sample download failed: ${failure instanceof Error ? failure.message : String(failure)}`)
        await new Promise((resolve) => setTimeout(resolve, 2000 * attempt))
      }
    }
  }
  throw new Error(`could not download a speech sample: ${lastFailure instanceof Error ? lastFailure.message : String(lastFailure)}`)
}

/** @param {Uint8Array} bytes - payload. */
function isRiffWave(bytes) {
  return bytes.length > 44 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WAVE'
}

/**
 * Minimal Cordis-like ctx that captures what the local row registers. The row receives the real
 * `dataRoot`, so downloads land under the smoke cache and its dispose path can be exercised.
 * @param {string} dataRoot - host data root.
 * @param {string} modelsRoot - model cache given to the plugin.
 * @returns {{ ctx: Record<string, any>, providers: Array<Record<string, any>>, dispose: () => Promise<void> }} harness.
 */
function makeHarness(dataRoot, modelsRoot) {
  const providers = []
  const cleanups = []
  const ctx = {
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    get(name) {
      if (name === 'dshHomePath') return (...parts) => path.join(dataRoot, ...parts)
      return undefined
    },
    speechToText: {
      register(provider) {
        providers.push(provider)
        return async () => {
          const index = providers.indexOf(provider)
          if (index >= 0) providers.splice(index, 1)
        }
      },
    },
    logger: {
      info: (message) => log(message),
      warn: (message) => log(`warn: ${message}`),
      error: (message) => log(`error: ${message}`),
      debug: () => undefined,
    },
    config: { dataRoot: modelsRoot },
  }
  return {
    ctx,
    providers,
    async dispose() {
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup()
        } catch (failure) {
          log(`cleanup failed: ${failure instanceof Error ? failure.message : String(failure)}`)
        }
      }
    },
  }
}

/**
 * Render a failed preparation snapshot (message, failing step, download diagnostics) for the log.
 * @param {Record<string, any>} snapshot - provider preparation state.
 * @returns {string} one readable line.
 */
function describePreparation(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return String(snapshot)
  const parts = []
  if (snapshot.message) parts.push(String(snapshot.message))
  if (snapshot.step) parts.push(`step=${snapshot.step}`)
  if (snapshot.download && typeof snapshot.download === 'object') parts.push(`download=${JSON.stringify(snapshot.download)}`)
  if (snapshot.error) parts.push(`error=${/** @type {any} */ (snapshot.error).message ?? snapshot.error}`)
  return parts.length > 0 ? parts.join(' | ') : JSON.stringify(snapshot)
}

/**
 * Wait until a provider's preparation leaves the in-flight phases, or fail after `timeoutMs`.
 * @param {Record<string, any>} preparation - provider preparation handle.
 * @param {number} timeoutMs - maximum wait.
 * @returns {Promise<void>} resolves when ready.
 */
async function waitForReady(preparation, timeoutMs) {
  let lastPhase = ''
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snapshot = preparation.snapshot ? preparation.snapshot() : { phase: 'ready' }
    const phase = snapshot && typeof snapshot.phase === 'string' ? snapshot.phase : 'ready'
    if (phase !== lastPhase) {
      const percent = snapshot && snapshot.progress !== undefined ? `${snapshot.progress}%` : ''
      log(`preparation: ${phase} ${percent}`.trim())
      lastPhase = phase
    }
    if (phase === 'ready') return
    if (phase === 'failed' || phase === 'cancelled') {
      throw new Error(`preparation ended in ${phase}: ${describePreparation(snapshot)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error(`preparation did not become ready within ${timeoutMs} ms (last phase: ${lastPhase})`)
}

/**
 * Split canonical 16 kHz mono PCM16 WAV bytes into the PCM payload.
 * @param {Uint8Array} wav - canonical WAV.
 * @returns {Uint8Array} PCM16LE samples (no header).
 */
function wavPayload(wav) {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  let offset = 12
  while (offset + 8 <= wav.byteLength) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4))
    const size = view.getUint32(offset + 4, true)
    if (id === 'data') return wav.subarray(offset + 8, Math.min(offset + 8 + size, wav.byteLength))
    offset += 8 + size + (size % 2)
  }
  throw new Error('sample WAV has no data chunk')
}

/**
 * Exercise the provider's live streaming extension with the same recording: a short cancelled
 * session first (cancel must leave the worker reusable), then a full session pushed in 200 ms
 * chunks. Verifies cumulative partial text and the final transcript.
 * @param {{ bviStreaming?: { start: (options: { language?: string }) => Promise<any> } }} provider - registered provider.
 * @param {Uint8Array} wav - canonical WAV.
 * @param {string} expected - batch transcript for comparison.
 * @returns {Promise<{ partials: number, text: string }>} observed streaming result.
 */
async function streamRecording(provider, wav, expected) {
  const pcm = wavPayload(wav)
  const chunkBytes = 6400 // 200 ms of 16 kHz mono PCM16

  const cancelled = await provider.bviStreaming.start({ language: 'auto' })
  await cancelled.push(pcm.subarray(0, Math.min(chunkBytes, pcm.byteLength)))
  await cancelled.cancel()

  const session = await provider.bviStreaming.start({ language: 'auto' })
  let partial = ''
  let partials = 0
  for (let offset = 0; offset < pcm.byteLength; offset += chunkBytes) {
    const result = await session.push(pcm.subarray(offset, Math.min(offset + chunkBytes, pcm.byteLength)))
    if (typeof result?.partial === 'string' && result.partial !== partial) {
      partial = result.partial
      partials += 1
    }
  }
  const finished = await session.finish()
  if (typeof finished?.text !== 'string' || finished.text.trim() === '') {
    throw new Error('streaming finish returned empty text')
  }
  if (partials === 0) throw new Error('streaming session never produced a partial transcript')
  if (expected.trim() !== '' && !finished.text.includes(expected.trim().slice(0, 2))) {
    throw new Error(`streaming final text "${finished.text}" does not look like the batch text "${expected}"`)
  }
  return { partials, text: finished.text.trim() }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2))
  const cacheDir = path.resolve(flags['model-cache'] ?? '.smoke-models')
  const dataRoot = path.join(cacheDir, 'data')
  const modelsRoot = path.join(cacheDir, 'models')
  await mkdir(modelsRoot, { recursive: true })
  await mkdir(dataRoot, { recursive: true })

  const { LOCAL_MODELS } = await import(pathToFileURL(CORE_CATALOG).href)
  const families = flags.family === 'all' || flags.family === undefined
    ? LOCAL_MODELS.map((model) => model.family)
    : [flags.family]
  const wav = await sampleWav(cacheDir)

  const row = await import(pathToFileURL(LOCAL_ROW).href)
  const harness = makeHarness(dataRoot, modelsRoot)
  try {
    await row.apply(harness.ctx, { dataRoot: modelsRoot })
    const failures = []
    for (const family of families) {
      const catalogModel = LOCAL_MODELS.find((model) => model.family === family)
      if (!catalogModel) {
        failures.push(`${family}: not in LOCAL_MODELS`)
        continue
      }
      const variant = flags.variant ?? catalogModel.defaultVariant
      const provider = harness.providers.find((candidate) => candidate.info.id === catalogModel.id)
      if (!provider) {
        failures.push(`${family}: no provider registered for ${catalogModel.id}`)
        continue
      }
      const started = Date.now()
      try {
        await provider.preparation.prepare({ variant })
        await waitForReady(provider.preparation, 60 * 60 * 1000)
        const preparedMs = Date.now() - started
        log(`prepared ${family}/${variant} in ${(preparedMs / 1000).toFixed(1)} s`)
        const result = await provider.transcribe({ audio: wav, language: 'auto' }, AbortSignal.timeout(180_000))
        if (typeof result.text !== 'string') throw new Error('transcribe did not return a text string')
        if (!(result.inferenceSeconds >= 0)) throw new Error('transcribe did not return inferenceSeconds')
        const expected = flags['expect-text'] === 'true' || EXPECT_TEXT_FAMILIES.has(family)
        if (expected && result.text.trim() === '') throw new Error('transcription produced empty text')
        log(`ok ${family}/${variant}: "${result.text}" (${result.audioSeconds}s audio, ${result.inferenceSeconds}s inference)`)
        if (flags['no-streaming'] !== 'true' && typeof provider.bviStreaming?.start === 'function') {
          const streamed = await streamRecording(provider, wav, result.text)
          log(`streaming ok ${family}/${variant}: "${streamed.text}" (${streamed.partials} partial updates)`)
        }
        if (flags['no-import'] !== 'true') {
          // v0.4: the managed directory must also work as an in-place model source. The provider
          // re-verifies every byte and restarts the worker on the same files, without a download.
          const variantDir = path.join(modelsRoot, family, variant)
          await provider.preparation.prepare({ variant, modelDir: variantDir })
          await waitForReady(provider.preparation, 60 * 60 * 1000)
          const reused = await provider.transcribe({ audio: wav, language: 'auto' }, AbortSignal.timeout(180_000))
          if (typeof reused.text !== 'string') throw new Error('imported-directory transcribe did not return a text string')
          log(`directory reuse ok ${family}/${variant}: "${reused.text}"`)
        }
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        log(`FAIL ${family}/${variant}: ${message}`)
        failures.push(`${family}/${variant}: ${message}`)
      }
    }
    if (failures.length > 0) {
      console.error(`[smoke-local] ${failures.length} failure(s):`)
      for (const failure of failures) console.error(`  - ${failure}`)
      process.exitCode = 1
    }
  } finally {
    await harness.dispose()
  }
}

await main()
