/**
 * Provider lifecycle tests.
 *
 * A `LocalProvider` is the object we register into the official `ctx.speechToText` registry, so
 * these tests pin the contract the settings page and the official speech pipeline rely on:
 * `info` metadata, the official preparation phases (snapshot/subscribe/prepare/cancel, including
 * idempotency and cancellation), canonical WAV validation at the seam, variant selection
 * (explicit, prepared or configured fallback), standby wake-ups after the idle timeout, variant
 * switching, full disposal, and the X-ASR-only `bviStreaming` extension (start/push/finish/cancel,
 * session state machine, ProviderError mapping).
 *
 * The provider is driven end-to-end through the real installer and the deterministic fake worker
 * fixture: downloads come from a loopback HTTP server and no native library is loaded. The
 * imported-directory tests cover the `modelDir` extension: a user-provided directory is verified in
 * place, the managed download is skipped, and the worker is restarted when the source changes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { ProviderError } from '../packages/core/lib/http.js'
import { WavError, encodeWav } from '../packages/core/lib/wav.js'
import { createLocalProvider } from '../packages/local/lib/provider.js'
import { scratch, sendBytes, sha256, startServer } from './fixtures/harness.mjs'

const WORKER_ENTRY = fileURLToPath(new URL('./fixtures/fake-local-worker.mjs', import.meta.url))
const CANONICAL_WAV = encodeWav([0, 0.25, -0.25, 0.5, 0, 0.1], 16000)

const TINY_SPEC = [
  { relativePath: 'model.int8.onnx', payload: Buffer.from('tiny-model-bytes'), path: '/tiny/model.int8.onnx' },
  { relativePath: 'tokens.txt', payload: Buffer.from('tiny-tokens'), path: '/tiny/tokens.txt' },
]

const ALT_SPEC = [
  { relativePath: 'model.int8.onnx', payload: Buffer.from('alt-model-bytes'), path: '/alt/model.int8.onnx' },
  { relativePath: 'tokens.txt', payload: Buffer.from('alt-tokens'), path: '/alt/tokens.txt' },
]

const SLOW_TOTAL = 4 * 1024 * 1024
/** More than the downloader's 1 MiB progress step, so a stalling transfer is visibly downloading. */
const SLOW_HOLD_BYTES = 2 * 1024 * 1024
const SLOW_PATH = '/slow/model.int8.onnx'
const SLOW_SPEC = [
  { relativePath: 'model.int8.onnx', payload: Buffer.alloc(SLOW_TOTAL), path: SLOW_PATH },
]

/**
 * @param {string} origin - loopback origin.
 * @param {string} id - variant id.
 * @param {Array<{ relativePath: string, payload: Buffer, path: string }>} parts - files.
 * @returns {{ entry: Record<string, any>, payloads: Map<string, Buffer> }} catalog variant plus its route table.
 */
function makeVariant(origin, id, parts) {
  /** @type {Map<string, Buffer>} */
  const payloads = new Map()
  const files = parts.map((part) => {
    payloads.set(part.path, part.payload)
    return {
      name: part.relativePath.split('/').pop(),
      relativePath: part.relativePath,
      bytes: part.payload.length,
      sha256: sha256(part.payload),
      url: `${origin}${part.path}`,
    }
  })
  return {
    entry: { id, label: { zh: id, en: id }, bytes: files.reduce((sum, file) => sum + file.bytes, 0), files },
    payloads,
  }
}

/**
 * @param {string} origin - loopback origin.
 * @param {Array<{ entry: Record<string, any> }>} variants - prepared variants.
 * @param {{ idleTimeoutMs?: number, readSelectedVariant?: Function, family?: string, name?: { zh: string, en: string }, languages?: string[], runtime?: Record<string, any>, streaming?: boolean }} [options] - fixture options.
 * @returns {Record<string, any>} catalog-shaped model record.
 */
function makeModel(origin, variants, options = {}) {
  return {
    id: 'bvi-local-test',
    family: options.family ?? 'sensevoice',
    name: options.name ?? { zh: '测试本地模型', en: 'Test local model' },
    languages: options.languages ?? ['auto', 'zh', 'en'],
    downloadSources: [origin],
    defaultVariant: variants[0].entry.id,
    variants: variants.map((variant) => variant.entry),
    runtime: options.runtime ?? { kind: 'offline', threads: 1, vad: 'none', segmentation: 'whole' },
    ...options.streaming === true ? { streaming: true } : {},
    setupEstimate: { recommendedDiskBytes: 1_000_000, expectedMemoryBytes: 500_000, minimumMinutes: 1, maximumMinutes: 3 },
  }
}

/** Catalog runtime of the only family that advertises live streaming. */
const XASR_RUNTIME = { kind: 'online', threads: 1, vad: 'none', segmentation: 'streaming' }

/**
 * @param {Record<string, any>} [overrides] - extra fixture options.
 * @returns {Record<string, any>} fixture options shaped like the X-ASR catalog record.
 */
function xasrOptions(overrides = {}) {
  return { family: 'x-asr', runtime: XASR_RUNTIME, streaming: true, ...overrides }
}

/**
 * @param {number} samples - number of PCM16LE mono samples.
 * @returns {Uint8Array} silent chunk bytes.
 */
function pcmChunk(samples) {
  return new Uint8Array(samples * 2)
}

/**
 * Start a model server, build a provider and register cleanup.
 * @param {import('node:test').TestContext} t - test context.
 * @param {{ specs?: Record<string, Array<{ relativePath: string, payload: Buffer, path: string }>>, variantIds?: Record<string, string>, slowPaths?: string[], failPaths?: string[], idleTimeoutMs?: number, readSelectedVariant?: Function, family?: string, languages?: string[], name?: { zh: string, en: string }, runtime?: Record<string, any>, streaming?: boolean, logger?: (message: string) => void, forkImpl?: Function }} [options] - fixture layout.
 * @returns {Promise<{ harness: Awaited<ReturnType<typeof startServer>>, root: string, model: Record<string, any>, provider: ReturnType<typeof createLocalProvider> }>} fixture.
 */
async function createFixture(t, options = {}) {
  const specs = options.specs ?? { 'tiny-int8': TINY_SPEC, 'alt-int8': ALT_SPEC }
  /** @type {Map<string, Buffer>} */
  const payloads = new Map()
  for (const parts of Object.values(specs)) {
    for (const part of parts) payloads.set(part.path, part.payload)
  }
  const slowPaths = new Set(options.slowPaths ?? [])
  const failPaths = new Set(options.failPaths ?? [])
  const harness = await startServer((request, response) => {
    const pathname = request.url ?? '/'
    if (failPaths.has(pathname)) {
      response.writeHead(500, { 'content-type': 'text/plain' })
      response.end('download service unavailable')
      return
    }
    if (slowPaths.has(pathname)) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(SLOW_TOTAL) })
      // Emit enough bytes to pass the downloader's progress step, then keep the body open until
      // the test cancels the preparation from the outside.
      response.write(Buffer.alloc(SLOW_HOLD_BYTES))
      return
    }
    const payload = payloads.get(pathname)
    if (payload === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('not found')
      return
    }
    sendBytes(response, payload)
  })
  t.after(() => harness.close())
  const root = await scratch(t)
  const variants = Object.entries(specs).map(([key, parts]) => makeVariant(harness.origin, options.variantIds?.[key] ?? key, parts))
  const model = makeModel(harness.origin, variants, options)
  const provider = createLocalProvider({
    model,
    dataRoot: root,
    readSelectedVariant: options.readSelectedVariant,
    logger: options.logger,
    workerOptions: {
      entryPath: WORKER_ENTRY,
      handshakeTimeoutMs: 5_000,
      inferenceTimeoutMs: 2_000,
      idleTimeoutMs: options.idleTimeoutMs ?? 0,
      forkImpl: options.forkImpl,
    },
  })
  t.after(() => provider.dispose())
  return { harness, root, model, provider }
}

/**
 * @param {ReturnType<typeof createLocalProvider>} provider - local provider.
 * @param {string} phase - official phase to wait for.
 * @param {number} [timeoutMs] - polling budget.
 * @returns {Promise<void>} resolves when the phase is reached.
 */
async function waitForPhase(provider, phase, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (provider.preparation.snapshot().phase === phase) return
    await delay(10)
  }
  throw new Error(`phase ${phase} was not reached (last: ${provider.preparation.snapshot().phase})`)
}

/**
 * Write one catalog variant into a directory outside the model root, as a user import would.
 * @param {import('node:test').TestContext} t - test context.
 * @param {Array<{ relativePath: string, payload: Buffer }>} parts - catalog-relative payloads.
 * @returns {Promise<string>} absolute imported directory.
 */
async function importedDirectory(t, parts) {
  const directory = await scratch(t)
  for (const part of parts) {
    const path = join(directory, ...part.relativePath.split('/'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, part.payload)
  }
  return directory
}

/**
 * Recursively list one directory, so tests can assert an imported directory stayed untouched.
 * @param {string} directory - directory to list.
 * @returns {Promise<string[]>} sorted relative entries.
 */
async function directoryEntries(directory) {
  return (await readdir(directory, { recursive: true })).sort()
}

/**
 * Count the worker processes a provider starts, without changing how they run.
 * @returns {{ forkImpl: (modulePath: string, args: string[], options: Record<string, any>) => import('node:child_process').ChildProcess, starts: () => number }} fork implementation plus the start counter.
 */
function countingForks() {
  let starts = 0
  return {
    forkImpl: (modulePath, args, options) => {
      starts += 1
      return fork(modulePath, args, options)
    },
    starts: () => starts,
  }
}

test('info carries the official provider metadata for the settings page', async (t) => {
  const { provider, model } = await createFixture(t)
  assert.equal(typeof provider.preparation.snapshot, 'function')
  assert.equal(typeof provider.preparation.subscribe, 'function')
  assert.equal(typeof provider.preparation.prepare, 'function')
  assert.equal(typeof provider.preparation.cancel, 'function')
  assert.deepEqual(provider.info, {
    id: model.id,
    name: model.name.zh,
    location: 'host-local',
    languages: model.languages,
    setupEstimate: model.setupEstimate,
    downloadSources: model.downloadSources,
  })
  assert.deepEqual(provider.preparation.snapshot(), { phase: 'unprepared' })
})

test('preparation publishes the official phases and installs the variant', async (t) => {
  const { provider, root, harness } = await createFixture(t)
  /** @type {Array<Record<string, any>>} */
  const states = []
  const unsubscribe = provider.preparation.subscribe(() => states.push(provider.preparation.snapshot()))
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  unsubscribe()
  const snapshot = provider.preparation.snapshot()
  assert.equal(snapshot.phase, 'ready')
  assert.equal(snapshot.variant, 'tiny-int8')
  const phases = states.map((state) => state.phase)
  assert.ok(phases.includes('checking'), 'checking phase was published')
  assert.ok(phases.includes('downloading'), 'downloading phase was published')
  assert.ok(phases.includes('loading'), 'loading phase was published')
  assert.equal(phases[phases.length - 1], 'ready')
  const downloading = states.find((state) => state.phase === 'downloading')
  assert.ok(downloading !== undefined)
  assert.equal(downloading.variant, 'tiny-int8')
  assert.equal(typeof downloading.resource, 'string')
  assert.equal(typeof downloading.completedBytes, 'number')
  assert.equal(downloading.totalBytes, TINY_SPEC.reduce((sum, part) => sum + part.payload.length, 0))
  const installed = join(root, 'sensevoice', 'tiny-int8', 'model.int8.onnx')
  assert.deepEqual(await readFile(installed), TINY_SPEC[0].payload)
  assert.deepEqual(await readFile(join(root, 'sensevoice', 'tiny-int8', 'tokens.txt')), TINY_SPEC[1].payload)
  assert.ok(harness.hits.includes('/tiny/model.int8.onnx'))
})

test('prepare is idempotent for a ready variant and does not re-download', async (t) => {
  const { provider, harness } = await createFixture(t)
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  const hits = harness.hits.length
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  await provider.preparation.prepare()
  assert.equal(harness.hits.length, hits)
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(provider.preparation.snapshot().variant, 'tiny-int8')
})

test('without an explicit variant the provider honours the configured selection', async (t) => {
  const { provider, root } = await createFixture(t, { readSelectedVariant: async () => 'alt-int8' })
  await provider.preparation.prepare()
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(provider.preparation.snapshot().variant, 'alt-int8')
  await stat(join(root, 'sensevoice', 'alt-int8', 'model.int8.onnx'))
  assert.deepEqual(await readFile(join(root, 'sensevoice', 'alt-int8', 'model.int8.onnx')), ALT_SPEC[0].payload)
})

test('an unknown selected variant falls back to the catalog default', async (t) => {
  const { provider } = await createFixture(t, { readSelectedVariant: async () => 'missing-int8' })
  await provider.preparation.prepare()
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(provider.preparation.snapshot().variant, 'tiny-int8')
})

test('prepare rejects an unknown explicit variant synchronously', async (t) => {
  const { provider } = await createFixture(t)
  assert.throws(() => provider.preparation.prepare({ variant: 'nope' }), /Unknown local model variant/)
  assert.equal(provider.preparation.snapshot().phase, 'unprepared')
})

test('transcribe validates the canonical WAV contract before touching the worker', async (t) => {
  const { provider } = await createFixture(t)
  await assert.rejects(provider.transcribe({ audio: Buffer.from('not a wav at all') }), (error) => error instanceof WavError && error.code === 'not-wav')
  await assert.rejects(provider.transcribe({ audio: new Uint8Array(0) }), (error) => error instanceof WavError && error.code === 'empty')
  const tooLong = encodeWav(new Float32Array(121 * 16000), 16000)
  await assert.rejects(provider.transcribe({ audio: tooLong }), (error) => error instanceof WavError && error.code === 'too-long')
  await assert.rejects(provider.transcribe({ audio: CANONICAL_WAV }), /not prepared/)
})

test('transcribe round-trips through the prepared worker', async (t) => {
  const { provider } = await createFixture(t)
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  assert.deepEqual(await provider.transcribe({ audio: CANONICAL_WAV, language: 'zh' }), {
    text: `ok:${CANONICAL_WAV.byteLength}:zh`,
    audioSeconds: 0.5,
    inferenceSeconds: 0.1,
  })
  assert.deepEqual(await provider.transcribe({ audio: CANONICAL_WAV }), {
    text: `ok:${CANONICAL_WAV.byteLength}:auto`,
    audioSeconds: 0.5,
    inferenceSeconds: 0.1,
  })
})

test('asking for another variant switches the installation and the worker', async (t) => {
  const { provider, root } = await createFixture(t)
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  await provider.preparation.prepare({ variant: 'alt-int8' })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(provider.preparation.snapshot().variant, 'alt-int8')
  assert.deepEqual(await readFile(join(root, 'sensevoice', 'alt-int8', 'model.int8.onnx')), ALT_SPEC[0].payload)
  const result = await provider.transcribe({ audio: CANONICAL_WAV, language: 'zh' })
  assert.match(result.text, /^ok:/)
})

test('importing an existing model directory prepares without downloading and transcribes', async (t) => {
  const { provider, harness } = await createFixture(t)
  const directory = await importedDirectory(t, TINY_SPEC)
  const entries = await directoryEntries(directory)
  /** @type {Array<Record<string, any>>} */
  const states = []
  const unsubscribe = provider.preparation.subscribe(() => states.push(provider.preparation.snapshot()))
  await provider.preparation.prepare({ variant: 'tiny-int8', modelDir: directory })
  unsubscribe()
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(provider.preparation.snapshot().variant, 'tiny-int8')
  assert.equal(states.find((state) => state.phase === 'checking')?.step, 'import')
  assert.ok(states.some((state) => state.phase === 'loading'), 'loading phase was published')
  assert.equal(states.some((state) => state.phase === 'downloading'), false)
  assert.deepEqual(harness.hits, [])
  assert.deepEqual(await directoryEntries(directory), entries)
  assert.deepEqual(await provider.transcribe({ audio: CANONICAL_WAV, language: 'zh' }), {
    text: `ok:${CANONICAL_WAV.byteLength}:zh`,
    audioSeconds: 0.5,
    inferenceSeconds: 0.1,
  })
})

test('a model prepared from an imported directory still streams', async (t) => {
  const { provider, harness } = await createFixture(t, xasrOptions())
  const directory = await importedDirectory(t, TINY_SPEC)
  await provider.preparation.prepare({ variant: 'tiny-int8', modelDir: directory })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.deepEqual(harness.hits, [])
  const session = await provider.bviStreaming.start({ language: 'zh' })
  assert.deepEqual(await session.push(pcmChunk(500)), { partial: 'partial:1000:zh' })
  const result = await session.finish()
  assert.equal(result.text, 'final:1000:zh')
  assert.equal(result.audioSeconds, 1000 / 32000)
})

test('an imported directory with a wrong digest fails without starting a worker', async (t) => {
  const forks = countingForks()
  const { provider } = await createFixture(t, { forkImpl: forks.forkImpl })
  // Same byte count as the catalog payload, different content: only the SHA-256 check can fail.
  const directory = await importedDirectory(t, [
    { relativePath: 'model.int8.onnx', payload: Buffer.from('tiny-model-byteZ') },
    TINY_SPEC[1],
  ])
  /** @type {Array<Record<string, any>>} */
  const states = []
  const unsubscribe = provider.preparation.subscribe(() => states.push(provider.preparation.snapshot()))
  await provider.preparation.prepare({ variant: 'tiny-int8', modelDir: directory })
  unsubscribe()
  const snapshot = provider.preparation.snapshot()
  assert.equal(snapshot.phase, 'failed')
  assert.match(String(snapshot.message), /SHA-256/)
  assert.equal(states.some((state) => state.phase === 'loading'), false)
  assert.equal(forks.starts(), 0)
  await assert.rejects(provider.transcribe({ audio: CANONICAL_WAV }), /not prepared|unavailable/)
})

test('switching between the managed download and an imported directory restarts the worker', async (t) => {
  const forks = countingForks()
  /** @type {string[]} */
  const logs = []
  const { provider, harness } = await createFixture(t, {
    forkImpl: forks.forkImpl,
    logger: (message) => logs.push(message),
  })
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  const downloaded = harness.hits.length
  assert.equal(forks.starts(), 1)
  const directory = await importedDirectory(t, TINY_SPEC)
  await provider.preparation.prepare({ variant: 'tiny-int8', modelDir: directory })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(forks.starts(), 2)
  assert.equal(harness.hits.length, downloaded)
  await provider.preparation.prepare({ variant: 'tiny-int8', modelDir: null })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(forks.starts(), 3)
  assert.equal(harness.hits.length, downloaded)
  assert.equal(logs.filter((message) => /source-switch/.test(message)).length, 2)
  assert.match((await provider.transcribe({ audio: CANONICAL_WAV })).text, /^ok:/)
})

test('repeated import of the same directory is idempotent', async (t) => {
  const forks = countingForks()
  const { provider, harness } = await createFixture(t, { forkImpl: forks.forkImpl })
  const directory = await importedDirectory(t, TINY_SPEC)
  await provider.preparation.prepare({ variant: 'tiny-int8', modelDir: directory })
  await provider.preparation.prepare({ variant: 'tiny-int8', modelDir: directory })
  // An omitted modelDir keeps the current (imported) source while the provider is ready.
  await provider.preparation.prepare()
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.equal(forks.starts(), 1)
  assert.deepEqual(harness.hits, [])
})

test('an invalid modelDir is rejected synchronously', async (t) => {
  const { provider } = await createFixture(t)
  assert.throws(() => provider.preparation.prepare({ variant: 'tiny-int8', modelDir: 'models/tiny-int8' }), /absolute path/)
  assert.throws(() => provider.preparation.prepare({ variant: 'tiny-int8', modelDir: '  ' }), /modelDir/)
  assert.throws(() => provider.preparation.prepare({ variant: 'tiny-int8', modelDir: '/tmp/bad\0dir' }), /NUL/)
  assert.throws(() => provider.preparation.prepare({ variant: 'tiny-int8', modelDir: 42 }), /modelDir/)
  assert.equal(provider.preparation.snapshot().phase, 'unprepared')
})

test('cancel stops a running preparation and another variant can then be prepared', async (t) => {
  const { provider, root } = await createFixture(t, {
    specs: { 'slow-int8': SLOW_SPEC, 'tiny-int8': TINY_SPEC },
    slowPaths: [SLOW_PATH],
  })
  const pending = provider.preparation.prepare({ variant: 'slow-int8' })
  await waitForPhase(provider, 'downloading')
  await provider.preparation.cancel()
  await pending
  assert.equal(provider.preparation.snapshot().phase, 'cancelled')
  await assert.rejects(stat(join(root, 'sensevoice', 'slow-int8', 'model.int8.onnx')), { code: 'ENOENT' })
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
})

test('a second differing prepare is rejected while one is in flight', async (t) => {
  const { provider } = await createFixture(t, {
    specs: { 'slow-int8': SLOW_SPEC, 'tiny-int8': TINY_SPEC },
    slowPaths: [SLOW_PATH],
  })
  const pending = provider.preparation.prepare({ variant: 'slow-int8' })
  await waitForPhase(provider, 'downloading')
  assert.throws(() => provider.preparation.prepare({ variant: 'tiny-int8' }), /already being prepared/)
  await provider.preparation.cancel()
  await pending
})

test('a download failure is published as the official failed phase and is readable', async (t) => {
  const { provider } = await createFixture(t, {
    specs: { 'tiny-int8': TINY_SPEC },
    failPaths: ['/tiny/model.int8.onnx'],
  })
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  const snapshot = provider.preparation.snapshot()
  assert.equal(snapshot.phase, 'failed')
  assert.equal(typeof snapshot.message, 'string')
  assert.ok(snapshot.message.length > 0)
  await assert.rejects(provider.transcribe({ audio: CANONICAL_WAV }), /not prepared|unavailable/)
})

test('an unsupported download source fails the preparation with a clear message', async (t) => {
  const { provider } = await createFixture(t)
  await provider.preparation.prepare({ variant: 'tiny-int8', downloadSource: 'https://example.invalid' })
  const snapshot = provider.preparation.snapshot()
  assert.equal(snapshot.phase, 'failed')
  assert.match(snapshot.message, /Unknown download source/)
})

test('an explicit supported download source is accepted', async (t) => {
  const { provider, harness } = await createFixture(t)
  await provider.preparation.prepare({ variant: 'tiny-int8', downloadSource: harness.origin })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
})

test('standby after the idle timeout wakes on the next transcription', async (t) => {
  const { provider } = await createFixture(t, { idleTimeoutMs: 120 })
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  await waitForPhase(provider, 'standby')
  const result = await provider.transcribe({ audio: CANONICAL_WAV, language: 'en' })
  assert.equal(result.text, `ok:${CANONICAL_WAV.byteLength}:en`)
  assert.equal(provider.preparation.snapshot().phase, 'ready')
})

test('dispose stops the provider and refuses further work', async (t) => {
  const { provider } = await createFixture(t)
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  await provider.dispose()
  assert.throws(() => provider.preparation.prepare({ variant: 'tiny-int8' }), /disposed/)
  await assert.rejects(provider.transcribe({ audio: CANONICAL_WAV }), /disposed/)
  await provider.dispose()
})

test('dispose during a slow preparation aborts it and leaves the state cancelled', async (t) => {
  const { provider } = await createFixture(t, {
    specs: { 'slow-int8': SLOW_SPEC },
    slowPaths: [SLOW_PATH],
  })
  const pending = provider.preparation.prepare({ variant: 'slow-int8' })
  await waitForPhase(provider, 'downloading')
  await provider.dispose()
  await pending
  assert.equal(provider.preparation.snapshot().phase, 'cancelled')
})

test('unsubscribing stops preparation notifications', async (t) => {
  const { provider } = await createFixture(t)
  let calls = 0
  const unsubscribe = provider.preparation.subscribe(() => { calls += 1 })
  unsubscribe()
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  assert.equal(calls, 0)
})

test('only the family that declares streaming exposes bviStreaming', async (t) => {
  const { provider } = await createFixture(t)
  assert.equal(provider.bviStreaming, undefined)
  const streaming = await createFixture(t, xasrOptions())
  assert.equal(typeof streaming.provider.bviStreaming.start, 'function')
})

test('bviStreaming streams cumulative partials and finishes with the final transcript', async (t) => {
  const { provider } = await createFixture(t, xasrOptions())
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  const session = await provider.bviStreaming.start({ language: 'zh' })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.deepEqual(await session.push(pcmChunk(500)), { partial: 'partial:1000:zh' })
  assert.deepEqual(await session.push(pcmChunk(1000)), { partial: 'partial:3000:zh' })
  const result = await session.finish()
  assert.equal(result.text, 'final:3000:zh')
  assert.equal(result.audioSeconds, 3000 / 32000)
  assert.ok(Number.isFinite(result.inferenceSeconds) && result.inferenceSeconds >= 0)
  // finish() settles exactly once and a later finish/cancel do not disturb it.
  const again = await session.finish()
  assert.deepEqual(again, result)
  await session.cancel()
})

test('a streaming finish is idempotent even when called concurrently', async (t) => {
  const { provider } = await createFixture(t, xasrOptions())
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  const session = await provider.bviStreaming.start()
  await session.push(pcmChunk(250))
  const [first, second] = await Promise.all([session.finish(), session.finish()])
  assert.deepEqual(first, second)
  assert.equal(first.text, 'final:500:auto')
})

test('cancel releases the streaming session and rejects later audio', async (t) => {
  const { provider } = await createFixture(t, xasrOptions())
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  const session = await provider.bviStreaming.start({ language: 'en' })
  await session.push(pcmChunk(100))
  await session.cancel()
  await session.cancel()
  await assert.rejects(session.push(pcmChunk(100)), (error) => error instanceof ProviderError && error.code === 'unsupported')
  await assert.rejects(session.finish(), (error) => error instanceof ProviderError && error.code === 'unsupported')
  // The provider slot is free again.
  const second = await provider.bviStreaming.start({ language: 'en' })
  await session.cancel()
  await second.cancel()
})

test('streaming rejects invalid chunks and a second concurrent session', async (t) => {
  const { provider } = await createFixture(t, xasrOptions())
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  const session = await provider.bviStreaming.start({ language: 'zh' })
  await assert.rejects(session.push(new Uint8Array(0)), (error) => error instanceof ProviderError && error.code === 'unsupported')
  await assert.rejects(session.push(new Uint8Array(3)), (error) => error instanceof ProviderError && error.code === 'unsupported')
  await assert.rejects(
    session.push(new Uint8Array(1024 * 1024 + 2)),
    (error) => error instanceof ProviderError && error.code === 'unsupported',
  )
  await assert.rejects(
    provider.bviStreaming.start({ language: 'zh' }),
    (error) => error instanceof ProviderError && error.code === 'unsupported' && /already has an active streaming session/.test(error.message),
  )
  // The rejected chunks did not break the session.
  assert.deepEqual(await session.push(pcmChunk(2)), { partial: 'partial:4:zh' })
  await session.cancel()
})

test('streaming start requires a prepared, ready provider and a supported language', async (t) => {
  const { provider } = await createFixture(t, xasrOptions())
  await assert.rejects(
    provider.bviStreaming.start(),
    (error) => error instanceof ProviderError && error.code === 'unsupported' && /not prepared/.test(error.message),
  )
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  await assert.rejects(
    provider.bviStreaming.start({ language: 'fr' }),
    (error) => error instanceof ProviderError && error.code === 'unsupported' && /does not support language/.test(error.message),
  )
})

test('streaming wakes a standby worker', async (t) => {
  const { provider } = await createFixture(t, xasrOptions({ idleTimeoutMs: 120 }))
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  await waitForPhase(provider, 'standby')
  const session = await provider.bviStreaming.start({ language: 'en' })
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.deepEqual(await session.push(pcmChunk(50)), { partial: 'partial:100:en' })
  const result = await session.finish()
  assert.equal(result.text, 'final:100:en')
})

test('dispose cancels an active streaming session', async (t) => {
  const { provider } = await createFixture(t, xasrOptions())
  await provider.preparation.prepare({ variant: 'tiny-int8' })
  const session = await provider.bviStreaming.start()
  await session.push(pcmChunk(10))
  await provider.dispose()
  await assert.rejects(session.push(pcmChunk(10)), (error) => error instanceof ProviderError && error.code === 'unsupported')
})
