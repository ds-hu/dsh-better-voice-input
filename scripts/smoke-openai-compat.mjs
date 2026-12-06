#!/usr/bin/env node
/**
 * CI-only smoke test for the keyless OpenAI-compatible path (contract v0.2).
 *
 * This is the acceptance test for the claim unit tests can only approximate: `bvi-cloud-openai`
 * doubles as the OpenAI-compatible self-hosted entry. The script drives the real rows through
 * their public seams — no host process, no mocks in the adapter path:
 *
 *   1. apply `packages/local/lib/index.js` to a minimal fake Cordis ctx and prepare the pinned
 *      X-ASR model (`x-asr` / `x-asr-480ms`, cached between runs);
 *   2. serve that provider over a loopback OpenAI-compatible `POST /v1/audio/transcriptions`
 *      endpoint (real HTTP + multipart parsing, like the user's local gateway);
 *   3. write a temporary `config.json` with `baseURL` pointing at the loopback server, an empty
 *      `apiKey` and `model: 'x-asr'`, then apply `packages/cloud/lib/index.js` to a second fake ctx;
 *   4. call the registered cloud provider's `transcribe()` with a canonical sample WAV and assert
 *      the transcript is non-empty, matches what the local model produced, and that **no
 *      `Authorization` header was sent**.
 *
 * It is deliberately not part of `npm test`: `.github/workflows/openai-compat-smoke.yml` runs it
 * on demand (`workflow_dispatch`) because it downloads the model and executes native inference.
 *
 * Usage (inside the repository, after `npm ci`):
 *   node scripts/smoke-openai-compat.mjs
 *   node scripts/smoke-openai-compat.mjs --model-cache .smoke-models --variant x-asr-480ms
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { defaultConfig, writeConfig } from '@ds-hu/dsh-bvi-core'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const LOCAL_ROW = path.join(REPO_ROOT, 'packages/local/lib/index.js')
const CLOUD_ROW = path.join(REPO_ROOT, 'packages/cloud/lib/index.js')
const LOCAL_CATALOG = path.join(REPO_ROOT, 'packages/core/lib/catalog/local.js')

/** The cloud record this smoke test exercises; the only one with an optional key. */
const OPENAI_PROVIDER_ID = 'bvi-cloud-openai'
/** Local family that serves the pinned X-ASR model. */
const X_ASR_FAMILY = 'x-asr'
/** OpenAI-compatible path the adapter must call. */
const TRANSCRIPTION_PATH = '/v1/audio/transcriptions'

const PREPARE_TIMEOUT_MS = 60 * 60 * 1000
const TRANSCRIBE_TIMEOUT_MS = 10 * 60 * 1000

/** Sample WAVs, tried in order (same multi-source policy as the local smoke test). */
const WAV_SOURCES = [
  'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/test_wavs/zh.wav',
  'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/test_wavs/zh.wav',
]

/**
 * @typedef {{ method: string, url: string, headers: import('node:http').IncomingHttpHeaders,
 *   fields: Record<string, string>, fileBytes: number }} RecordedRequest
 */

/**
 * @param {string[]} argv - process argv.
 * @returns {Record<string, string>} parsed `--flag value` pairs.
 */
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
  console.log(`[smoke-openai] ${text}`)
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
    if (isRiffWave(bytes)) {
      log(`reusing cached sample ${cached} (${bytes.length} bytes)`)
      return bytes
    }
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
  const detail = lastFailure instanceof Error ? lastFailure.message : String(lastFailure)
  throw new Error(`could not download a speech sample: ${detail}`)
}

/** @param {Uint8Array} bytes - payload. @returns {boolean} whether it looks like a RIFF/WAVE file. */
function isRiffWave(bytes) {
  return bytes.length > 44 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WAVE'
}

/**
 * Minimal Cordis-like ctx that captures what a row registers. Both rows only need `effect`,
 * `get`, `logger` and the `speechToText` registry, so one harness serves both.
 * @param {string} homeRoot - root returned by the `dshHomePath` helper.
 * @returns {{ ctx: Record<string, any>, providers: Array<Record<string, any>>, dispose: () => Promise<void> }} harness.
 */
function makeHarness(homeRoot) {
  /** @type {Array<Record<string, any>>} */
  const providers = []
  /** @type {Array<() => unknown>} */
  const cleanups = []
  const ctx = {
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    get(service) {
      if (service === 'dshHomePath') return (...segments) => path.join(homeRoot, ...segments)
      return undefined
    },
    logger(scope) {
      const emit = (level) => (...args) => log(`${scope} ${level}: ${args.map(String).join(' ')}`)
      return { info: emit('info'), warn: emit('warn'), error: emit('error'), debug: () => undefined }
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
 * @param {import('node:http').ServerResponse} response - response to finish.
 * @param {number} status - HTTP status.
 * @param {unknown} payload - JSON-serializable body.
 * @returns {void}
 */
function sendJson(response, status, payload) {
  const text = JSON.stringify(payload)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

/**
 * @param {import('node:http').IncomingMessage} request - request stream.
 * @returns {Promise<Buffer>} the raw body.
 */
async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/**
 * Parse the multipart body the OpenAI adapter sends. Node's Fetch implementation can parse the
 * exact wire format, so the endpoint does not hand-roll a multipart parser.
 * @param {import('node:http').IncomingMessage} request - request carrying the content type.
 * @param {Buffer} body - raw request body.
 * @returns {Promise<FormData>} parsed form fields (`model`, `response_format`, `file`, …).
 */
async function parseMultipart(request, body) {
  const contentType = String(request.headers['content-type'] ?? '')
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    throw new Error(`expected multipart/form-data, got "${contentType}"`)
  }
  return new Response(body, { headers: { 'content-type': contentType } }).formData()
}

/**
 * Start the loopback OpenAI-compatible endpoint that serves the local provider.
 * @param {Record<string, any>} transcribeProvider - official local provider object.
 * @returns {Promise<{ port: number, requests: RecordedRequest[], state: Record<string, any>, close: () => Promise<void> }>} server handle.
 */
function startOpenAiCompatibleServer(transcribeProvider) {
  /** @type {RecordedRequest[]} */
  const requests = []
  /** @type {Record<string, any>} */
  const state = { lastResult: undefined, lastError: undefined }
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'POST' || request.url !== TRANSCRIPTION_PATH) {
        sendJson(response, 404, { error: { message: `unexpected ${request.method} ${request.url}` } })
        return
      }
      const body = await readBody(request)
      const form = await parseMultipart(request, body)
      const file = form.get('file')
      if (file === null || typeof file !== 'object' || typeof file.arrayBuffer !== 'function') {
        throw new Error('multipart request has no file field')
      }
      const wav = new Uint8Array(await file.arrayBuffer())
      /** @type {Record<string, string>} */
      const fields = {}
      for (const [key, value] of form.entries()) {
        if (typeof value === 'string') fields[key] = value
      }
      requests.push({ method: request.method, url: request.url, headers: request.headers, fields, fileBytes: wav.byteLength })
      log(
        `server: ${request.method} ${request.url} ` +
          `(${Object.keys(fields).sort().join(', ')}, ${wav.byteLength} WAV bytes, ` +
          `authorization=${request.headers.authorization === undefined ? 'none' : 'present'})`,
      )
      const language = typeof fields.language === 'string' && fields.language !== '' ? fields.language : 'auto'
      const result = await transcribeProvider.transcribe({ audio: wav, language }, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS))
      state.lastResult = result
      sendJson(response, 200, { text: result.text })
    } catch (failure) {
      state.lastError = failure
      log(`server: request failed: ${failure instanceof Error ? failure.message : String(failure)}`)
      sendJson(response, 500, { error: { message: failure instanceof Error ? failure.message : String(failure) } })
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ port, requests, state, close: () => stopServer(server) })
    })
  })
}

/**
 * Close the loopback server, including keep-alive sockets the Fetch client may hold open.
 * @param {import('node:http').Server} server - listening server.
 * @returns {Promise<void>} resolves once closed.
 */
async function stopServer(server) {
  await new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  })
}

async function main() {
  const flags = parseArgs(process.argv.slice(2))
  const cacheDir = path.resolve(flags['model-cache'] ?? '.smoke-models')
  const modelsRoot = path.join(cacheDir, 'models')
  const localStateRoot = path.join(cacheDir, 'data')
  const cloudStateRoot = path.join(cacheDir, 'openai-compat-state')
  await mkdir(modelsRoot, { recursive: true })
  await mkdir(localStateRoot, { recursive: true })
  await mkdir(cloudStateRoot, { recursive: true })

  const wav = await sampleWav(cacheDir)
  log(`sample WAV: ${wav.byteLength} bytes`)

  // 1. Local provider through the real row: prepare the pinned X-ASR model.
  const { LOCAL_MODELS } = await import(pathToFileURL(LOCAL_CATALOG).href)
  const family = LOCAL_MODELS.find((model) => model.family === X_ASR_FAMILY)
  if (!family) throw new Error(`LOCAL_MODELS does not contain the ${X_ASR_FAMILY} family`)
  const variantId = flags.variant ?? family.defaultVariant
  if (!family.variants.some((variant) => variant.id === variantId)) {
    throw new Error(`${family.id} has no variant ${variantId}`)
  }
  const localRow = await import(pathToFileURL(LOCAL_ROW).href)
  const localHarness = makeHarness(localStateRoot)
  const cloudHarness = makeHarness(cloudStateRoot)
  let server
  try {
    log(`applying ${localRow.name} and preparing ${family.family}/${variantId}`)
    await localRow.apply(localHarness.ctx, { dataRoot: modelsRoot })
    const localProvider = localHarness.providers.find((provider) => provider.info.id === family.id)
    if (!localProvider) throw new Error(`bvi-local did not register ${family.id}`)
    const prepareStarted = Date.now()
    await localProvider.preparation.prepare({ variant: variantId })
    await waitForReady(localProvider.preparation, PREPARE_TIMEOUT_MS)
    log(`prepared ${family.family}/${variantId} in ${((Date.now() - prepareStarted) / 1000).toFixed(1)} s`)

    // Warm the recognizer with one direct call: the cloud adapter enforces a 30 s request
    // timeout, so the smoke must not spend that budget on a first-inference cold start.
    const warmStarted = Date.now()
    const warmup = await localProvider.transcribe({ audio: wav, language: 'auto' }, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS))
    log(`warm-up transcript in ${((Date.now() - warmStarted) / 1000).toFixed(1)} s: "${String(warmup.text).trim()}"`)
    assert.equal(typeof warmup.text, 'string')
    assert.ok(warmup.text.trim() !== '', 'the local X-ASR model must produce a transcript')

    // 2. Serve the provider over a loopback OpenAI-compatible endpoint.
    server = await startOpenAiCompatibleServer(localProvider)
    log(`serving POST http://127.0.0.1:${server.port}${TRANSCRIPTION_PATH}`)

    // 3. Real cloud row with a temporary config: empty key, loopback baseURL, X-ASR model.
    const cloudRow = await import(pathToFileURL(CLOUD_ROW).href)
    const config = defaultConfig()
    config.providers[OPENAI_PROVIDER_ID] = {
      baseURL: `http://127.0.0.1:${server.port}/v1`,
      model: 'x-asr',
      apiKey: '',
    }
    await writeConfig(cloudStateRoot, config)
    log(`wrote config ${path.join(cloudStateRoot, 'config.json')}`)
    // The optional key must stay empty: drop the environment fallback so the request is keyless
    // even if the runner exports a variable with that name.
    delete process.env.OPENAI_API_KEY
    log(`applying ${cloudRow.name} with providers[${OPENAI_PROVIDER_ID}].apiKey = ''`)
    await cloudRow.apply(cloudHarness.ctx, { dataRoot: cloudStateRoot })
    const cloudProvider = cloudHarness.providers.find((provider) => provider.info.id === OPENAI_PROVIDER_ID)
    if (!cloudProvider) throw new Error(`bvi-cloud did not register ${OPENAI_PROVIDER_ID}`)

    // 4. Drive the real adapter end-to-end.
    log(`transcribing ${wav.byteLength} bytes through ${OPENAI_PROVIDER_ID}`)
    const cloudResult = await cloudProvider.transcribe({ audio: wav, language: 'auto' }, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS))

    assert.equal(server.requests.length, 1, `the adapter must issue exactly one request, saw ${server.requests.length}`)
    const request = server.requests[0]
    assert.equal(request.method, 'POST')
    assert.equal(request.url, TRANSCRIPTION_PATH)
    assert.equal(request.headers.authorization, undefined, 'a keyless self-hosted gateway must receive no Authorization header')
    assert.equal(request.fields.model, 'x-asr', 'the configured model must be sent')
    assert.equal(request.fields.response_format, 'json')
    assert.equal(request.fileBytes, wav.byteLength, 'the canonical WAV must be forwarded unchanged')
    assert.ok(server.state.lastResult, 'the local provider must have transcribed the uploaded WAV')
    const localText = typeof server.state.lastResult.text === 'string' ? server.state.lastResult.text : ''
    assert.ok(localText.trim() !== '', 'the local X-ASR model must produce a transcript')
    assert.equal(typeof cloudResult.text, 'string')
    assert.ok(cloudResult.text.trim() !== '', 'the cloud adapter must return a non-empty transcript')
    assert.equal(cloudResult.text, localText.trim(), 'the cloud transcript must match the local model output')
    assert.ok(Number.isFinite(cloudResult.audioSeconds) && cloudResult.audioSeconds >= 0, 'audioSeconds must be measured')
    assert.ok(Number.isFinite(cloudResult.inferenceSeconds) && cloudResult.inferenceSeconds >= 0, 'inferenceSeconds must be measured')

    log(`local  transcript: "${localText.trim()}"`)
    log(`cloud  transcript: "${cloudResult.text}"`)
    log(
      `ok: ${OPENAI_PROVIDER_ID} reached the OpenAI-compatible endpoint with no Authorization header ` +
        `(${cloudResult.audioSeconds.toFixed(2)} s audio, ${cloudResult.inferenceSeconds.toFixed(2)} s inference)`,
    )
  } finally {
    if (server) {
      try {
        await server.close()
      } catch (failure) {
        log(`server close failed: ${failure instanceof Error ? failure.message : String(failure)}`)
      }
    }
    await cloudHarness.dispose()
    await localHarness.dispose()
    await rm(cloudStateRoot, { recursive: true, force: true })
  }
}

try {
  await main()
} catch (failure) {
  console.error(`[smoke-openai] FAILED: ${failure instanceof Error ? failure.stack ?? failure.message : String(failure)}`)
  process.exitCode = 1
}
