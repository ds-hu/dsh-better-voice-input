/**
 * Host-side worker protocol tests.
 *
 * These tests exercise the real `WorkerRuntime` against the deterministic fixture
 * `test/fixtures/fake-local-worker.mjs`, which speaks the same private protocol as the production
 * worker but loads no native library. They cover the lifecycle promises the provider and the
 * official preparation UI depend on: readiness handshake, authenticated health check, request
 * round-trips, single-flight queue limits, inference timeout, idle reclaim, crash reporting and
 * restart, and deterministic disposal without orphan processes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { WorkerError, WorkerRuntime } from '../packages/local/lib/worker/runtime.js'

const FIXTURE_ENTRY = fileURLToPath(new URL('./fixtures/fake-local-worker.mjs', import.meta.url))

/** Fixture failure-mode sentinels, see test/fixtures/fake-local-worker.mjs. */
const MODE = {
  normal: 4194304,
  crashBeforeReady: 4194305,
  crashOnRequest: 4194306,
  silent: 4194307,
  garbageReadiness: 4194308,
  slowResponse: 4194309,
  neverRespond: 4194310,
}

/**
 * @param {Record<string, any>} [overrides] - runtime option overrides.
 * @returns {WorkerRuntime} runtime pointed at the fake worker.
 */
function createRuntime(overrides = {}) {
  return new WorkerRuntime({
    family: 'sensevoice',
    entryPath: FIXTURE_ENTRY,
    handshakeTimeoutMs: 5_000,
    inferenceTimeoutMs: 2_000,
    idleTimeoutMs: 0,
    maxPending: 4,
    graceMs: 1_000,
    ...overrides,
  })
}

/**
 * @param {{ variantId?: string, variantDir?: string, threads?: number, maxAudioBytes?: number }} [request] - ensureStarted request overrides.
 * @returns {Record<string, any>} ensureStarted request.
 */
function startRequest(request = {}) {
  return {
    variantId: 'small-int8',
    variantDir: '/tmp/bvi-local-worker-test',
    threads: 2,
    maxAudioBytes: MODE.normal,
    ...request,
  }
}

/**
 * Poll until `predicate` is true (the runtime has no event callbacks beyond subscribe).
 * @param {() => boolean} predicate - condition to wait for.
 * @param {number} [timeoutMs] - polling budget.
 * @returns {Promise<void>} resolves when the condition holds.
 */
async function waitFor(predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(10)
  }
  throw new Error('condition not reached before the polling deadline')
}

test('ensureStarted completes the handshake and transcribes through the authenticated loopback', async (t) => {
  const runtime = createRuntime()
  t.after(() => runtime.dispose())
  await runtime.ensureStarted(startRequest())
  assert.equal(runtime.snapshot().state, 'ready')
  const audio = new Uint8Array([0, 1, 2, 3, 4, 5])
  const result = await runtime.transcribe({ audio, language: 'zh' })
  assert.deepEqual(result, { text: `ok:${audio.byteLength}:zh`, audioSeconds: 0.5, inferenceSeconds: 0.1 })
  assert.equal(runtime.snapshot().state, 'ready')
})

test('a readiness protocol violation rejects the start and marks the runtime failed', async (t) => {
  const runtime = createRuntime()
  t.after(() => runtime.dispose())
  await assert.rejects(
    runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.garbageReadiness })),
    (error) => error instanceof WorkerError && error.code === 'protocol',
  )
  await waitFor(() => runtime.snapshot().state === 'failed')
})

test('an exit before readiness surfaces the stderr diagnostic', async (t) => {
  const runtime = createRuntime()
  t.after(() => runtime.dispose())
  await assert.rejects(
    runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.crashBeforeReady })),
    (error) => error instanceof WorkerError && error.code === 'crash' && /crashed before ready/.test(error.message),
  )
  await waitFor(() => runtime.snapshot().state === 'failed')
  assert.match(runtime.snapshot().message ?? '', /crashed before ready/)
})

test('a handshake timeout kills the silent worker', async (t) => {
  const runtime = createRuntime({ handshakeTimeoutMs: 250 })
  t.after(() => runtime.dispose())
  await assert.rejects(
    runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.silent })),
    (error) => error instanceof WorkerError && error.code === 'timeout' && /did not become ready/.test(error.message),
  )
  await waitFor(() => runtime.snapshot().state === 'failed')
})

test('a crash while handling a request is reported and a restart is possible', async (t) => {
  const runtime = createRuntime()
  t.after(() => runtime.dispose())
  await runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.crashOnRequest }))
  await assert.rejects(runtime.transcribe({ audio: new Uint8Array(48), language: 'auto' }))
  await waitFor(() => runtime.snapshot().state === 'failed')
  await runtime.ensureStarted(startRequest())
  assert.equal(runtime.snapshot().state, 'ready')
  const result = await runtime.transcribe({ audio: new Uint8Array(48), language: 'auto' })
  assert.match(result.text, /^ok:48:auto$/)
})

test('the idle timer reclaims the worker and the next start brings it back', async (t) => {
  const runtime = createRuntime({ idleTimeoutMs: 120 })
  t.after(() => runtime.dispose())
  await runtime.ensureStarted(startRequest())
  assert.equal(runtime.snapshot().state, 'ready')
  await waitFor(() => runtime.snapshot().state === 'idle', 5_000)
  await runtime.ensureStarted(startRequest())
  assert.equal(runtime.snapshot().state, 'ready')
  const result = await runtime.transcribe({ audio: new Uint8Array(48), language: 'en' })
  assert.equal(result.text, 'ok:48:en')
})

test('maxPending bounds accepted work and the worker answers serially', async (t) => {
  const runtime = createRuntime({ maxPending: 1, inferenceTimeoutMs: 5_000 })
  t.after(() => runtime.dispose())
  await runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.slowResponse }))
  const first = runtime.transcribe({ audio: new Uint8Array(48), language: 'auto' })
  await assert.rejects(
    runtime.transcribe({ audio: new Uint8Array(48), language: 'auto' }),
    (error) => error instanceof WorkerError && error.code === 'queue-full',
  )
  const result = await first
  assert.equal(result.text, 'ok:48:auto')
})

test('an inference timeout rejects the request and stops the worker', async (t) => {
  const runtime = createRuntime({ inferenceTimeoutMs: 250 })
  t.after(() => runtime.dispose())
  await runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.neverRespond }))
  await assert.rejects(
    runtime.transcribe({ audio: new Uint8Array(48), language: 'auto' }),
    (error) => error instanceof WorkerError && error.code === 'timeout',
  )
  await waitFor(() => runtime.snapshot().state !== 'ready')
})

test('dispose stops the worker, refuses later work and is idempotent', async (t) => {
  const runtime = createRuntime()
  t.after(() => runtime.dispose())
  let notifications = 0
  const unsubscribe = runtime.subscribe(() => { notifications += 1 })
  await runtime.ensureStarted(startRequest())
  assert.ok(notifications > 0)
  unsubscribe()
  const beforeDispose = notifications
  await runtime.dispose()
  assert.equal(runtime.snapshot().state, 'idle')
  await assert.rejects(runtime.transcribe({ audio: new Uint8Array(48), language: 'auto' }), /disposed/)
  await assert.rejects(runtime.ensureStarted(startRequest()), /disposed/)
  await runtime.dispose()
  assert.equal(notifications, beforeDispose)
})

test('dispose during a slow handshake aborts the start and reaps the child', async (t) => {
  const runtime = createRuntime({ handshakeTimeoutMs: 10_000 })
  const directory = await mkdtemp(join(tmpdir(), 'bvi-local-runtime-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const starting = runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.silent, variantDir: directory }))
  await delay(50)
  await runtime.dispose()
  await assert.rejects(starting)
  assert.equal(runtime.snapshot().state, 'idle')
})

test('cancelling a preparation signal aborts a silent start', async (t) => {
  const runtime = createRuntime({ handshakeTimeoutMs: 10_000 })
  t.after(() => runtime.dispose())
  const controller = new AbortController()
  const starting = runtime.ensureStarted(startRequest({ maxAudioBytes: MODE.silent }), controller.signal)
  await delay(50)
  controller.abort(new Error('prepare cancelled'))
  await assert.rejects(starting, /prepare cancelled/)
  await waitFor(() => runtime.snapshot().state === 'idle')
})
