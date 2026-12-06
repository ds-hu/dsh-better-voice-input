/**
 * Service host contract: the row mounts eleven exact Connection Fetch routes, resolves its data
 * root from the row config (or the host `dshHomePath` helper), loads the catalogs tolerantly and
 * answers every request as JSON. The test drives the real routes with Fetch `Request`/`Response`
 * objects and a fake Cordis context, so request parsing, body limits and the error envelope are
 * exercised end to end without a host.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConfigError } from '../packages/core/lib/config-store.js'
import { encodeWav } from '../packages/core/lib/wav.js'
import { apply, inject, name } from '../packages/service/lib/index.js'
import { ROUTES } from '../packages/service/lib/api.js'

/** One second of canonical intake audio. */
const WAV = encodeWav(new Float32Array(16_000), 16_000)

/**
 * @param {{ dataRoot?: string, homePath?: Function }} [options] - host facts.
 * @returns {any} fake Cordis plugin context recording routes, effects and logs.
 */
function createHostContext(options = {}) {
  const records = { routes: [], effects: [], logs: [] }
  /** @type {any[]} */
  const disposers = []
  const services = {
    dshHomePath: options.homePath,
    speechToText: options.speech,
  }
  const ctx = {
    records,
    get(service) {
      return services[service]
    },
    logger(scopedName) {
      return {
        debug() {},
        info(...args) {
          records.logs.push({ level: 'info', scopedName, args })
        },
        warn(...args) {
          records.logs.push({ level: 'warn', scopedName, args })
        },
        error(...args) {
          records.logs.push({ level: 'error', scopedName, args })
        },
      }
    },
    effect(execute, label) {
      records.effects.push(label)
      const cleanup = execute()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return cleanup
    },
    connection: {
      fetch: {
        register(route) {
          records.routes.push(route)
          return async () => {
            route.disposed = true
          }
        },
      },
    },
    async dispose() {
      while (disposers.length > 0) await disposers.pop()()
    },
  }
  return ctx
}

/**
 * @param {string} path - exact route path.
 * @param {string} [method] - HTTP method.
 * @param {{ headers?: Record<string, string>, body?: string|Uint8Array, url?: string }} [options] - request facts.
 * @returns {Request} Fetch request against the local GUI origin.
 */
function request(path, method = 'GET', options = {}) {
  const init = { method, headers: options.headers ?? {} }
  if (options.body !== undefined) init.body = options.body
  return new Request(options.url ?? `http://127.0.0.1:3080${path}`, init)
}

/**
 * @param {any} ctx - host context after `apply`.
 * @param {string} path - exact route path.
 * @returns {any} registered route.
 */
function routeOf(ctx, path) {
  const route = ctx.records.routes.find((candidate) => candidate.path === path)
  assert.ok(route, `route ${path} is registered`)
  return route
}

/**
 * @param {any} ctx - host context after `apply`.
 * @param {string} path - exact route path.
 * @param {Request} fetchRequest - request to drive.
 * @returns {Promise<{ status: number, payload: any }>} decoded response.
 */
async function callRoute(ctx, path, fetchRequest) {
  const response = await routeOf(ctx, path).fetch(fetchRequest)
  return { status: response.status, payload: await response.json() }
}

/**
 * Fake official speech registry whose one provider implements the v0.2 streaming extension.
 * @returns {any} registry with a call log.
 */
function createStreamingSpeech() {
  const calls = { resolve: [], start: [], push: [], finish: [], cancel: 0 }
  const provider = {
    info: { id: 'bvi-local-x-asr', name: 'X-ASR', location: 'host-local', languages: ['auto', 'zh'] },
    bviStreaming: {
      async start(startOptions) {
        calls.start.push(startOptions)
        return {
          async push(pcm) {
            calls.push.push(pcm.byteLength)
            return { partial: 'live-' + calls.push.length }
          },
          async finish() {
            calls.finish.push(true)
            return { text: '你好', audioSeconds: 2, inferenceSeconds: 0.4 }
          },
          async cancel() {
            calls.cancel += 1
          },
        }
      },
    },
  }
  return {
    calls,
    snapshot: () => ({
      providers: [
        {
          id: 'bvi-local-x-asr',
          name: 'X-ASR',
          location: 'host-local',
          languages: ['auto', 'zh'],
          preparation: { phase: 'ready' },
        },
      ],
      selection: { providerId: 'bvi-local-x-asr', language: 'auto' },
    }),
    resolve: (resolveRequest) => {
      calls.resolve.push(resolveRequest)
      return { provider, audio: resolveRequest.audio, language: resolveRequest.language ?? 'auto' }
    },
  }
}

/**
 * @param {import('node:test').TestContext} t - test context.
 * @returns {string} temporary app data root.
 */
function dataRootFor(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bvi-service-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'better-voice-input')
}

test('the row declares its name and hard connection dependency', () => {
  assert.equal(name, 'bvi-service')
  assert.deepEqual(inject, ['connection'])
})

test('apply mounts the eleven exact Fetch routes with buffered request bodies', async (t) => {
  const ctx = createHostContext()
  await apply(ctx, { dataRoot: dataRootFor(t) })

  const expected = [
    [ROUTES.state, ['GET']],
    [ROUTES.config, ['POST']],
    [ROUTES.select, ['POST']],
    [ROUTES.prepare, ['POST']],
    [ROUTES.cancelPreparation, ['POST']],
    [ROUTES.transcribe, ['POST']],
    [ROUTES.preferences, ['POST']],
    [ROUTES.streamStart, ['POST']],
    [ROUTES.streamChunk, ['POST']],
    [ROUTES.streamFinish, ['POST']],
    [ROUTES.streamCancel, ['POST']],
  ]
  assert.deepEqual(
    ctx.records.routes.map((route) => [route.path, route.methods]),
    expected,
  )
  for (const route of ctx.records.routes) assert.equal(route.requestBody, 'buffered')
  assert.deepEqual(
    ctx.records.effects,
    [...expected.map(([path]) => `bvi-service: ${path}`), 'bvi-service: streaming sessions'],
  )
  assert.equal(ctx.records.logs.some((entry) => entry.scopedName === 'bvi-service' && entry.level === 'info'), true)
})

test('GET state answers the frozen document shape', async (t) => {
  const ctx = createHostContext()
  await apply(ctx, { dataRoot: dataRootFor(t) })
  const { status, payload } = await callRoute(ctx, ROUTES.state, request(ROUTES.state))
  assert.equal(status, 200)
  assert.equal(payload.ok, true)
  assert.deepEqual(payload.dependency, { speechToText: false })
  assert.deepEqual(payload.providers, [])
  assert.deepEqual(payload.selection, { providerId: '', language: 'auto' })
  // The catalogs are loaded from the published data modules: 14 cloud vendors and 0..7 local families.
  assert.equal(Array.isArray(payload.cloud), true)
  assert.equal(payload.cloud.length, 14)
  assert.equal(Array.isArray(payload.local), true)
  assert.deepEqual(payload.preferences, {
    releaseAction: 'insert',
    holdDelayMs: 280,
    cancelDistancePx: 72,
    hintDismissed: false,
    composerHint: true,
    streaming: true,
    shortcut: { enabled: false, code: 'Space', ctrl: true, alt: false, shift: true, meta: false },
  })
  assert.deepEqual(payload.limits, { maxAudioBytes: 4 * 1024 * 1024, maxDurationSeconds: 120 })
  assert.equal(payload.cloud[0].configured, false)
  // No secret-bearing field ever leaves the host unmasked.
  assert.equal(JSON.stringify(payload).includes('apiKey": "'), false)
})

test('POST preferences validates, persists and returns the refreshed state', async (t) => {
  const dataRoot = dataRootFor(t)
  const ctx = createHostContext()
  await apply(ctx, { dataRoot })
  const { status, payload } = await callRoute(
    ctx,
    ROUTES.preferences,
    request(ROUTES.preferences, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hintDismissed: true, composerHint: false }),
    }),
  )
  assert.equal(status, 200)
  assert.equal(payload.preferences.hintDismissed, true)
  assert.equal(payload.preferences.composerHint, false)

  // The document is written below the resolved data root with owner-only permissions.
  const file = join(dataRoot, 'config.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(dataRoot).mode & 0o777, 0o700)
  const written = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(written.preferences.composerHint, false)

  const invalid = await callRoute(
    ctx,
    ROUTES.preferences,
    request(ROUTES.preferences, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ holdDelayMs: 99_999 }),
    }),
  )
  assert.equal(invalid.status, 400)
  assert.equal(invalid.payload.ok, false)
  assert.equal(invalid.payload.code, 'invalid-preferences')
})

test('POST config saves cloud settings through the real catalog and masks them in state', async (t) => {
  const ctx = createHostContext()
  await apply(ctx, { dataRoot: dataRootFor(t) })
  const saved = await callRoute(
    ctx,
    ROUTES.config,
    request(ROUTES.config, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: 'bvi-cloud-openai', values: { apiKey: 'sk-abcdefgh1234' } }),
    }),
  )
  assert.equal(saved.status, 200)
  assert.equal(saved.payload.config['bvi-cloud-openai'].configured, true)
  assert.equal(saved.payload.config['bvi-cloud-openai'].fields.apiKey, 'sk-…1234')
  assert.equal(JSON.stringify(saved.payload).includes('sk-abcdefgh1234'), false)

  const rejected = await callRoute(
    ctx,
    ROUTES.config,
    request(ROUTES.config, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: 'bvi-cloud-openai', values: { apiKey: 'line\nbreak' } }),
    }),
  )
  assert.equal(rejected.status, 400)
  assert.equal(rejected.payload.code, 'invalid-field')
})

test('request parsing rejects oversized, malformed or mistyped bodies', async (t) => {
  const ctx = createHostContext()
  await apply(ctx, { dataRoot: dataRootFor(t) })

  const hugeBody = JSON.stringify({ values: { apiKey: 'x'.repeat(70 * 1024) } })
  const tooLarge = await callRoute(
    ctx,
    ROUTES.config,
    request(ROUTES.config, 'POST', { headers: { 'content-type': 'application/json' }, body: hugeBody }),
  )
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.payload.code, 'body-too-large')

  const malformed = await callRoute(
    ctx,
    ROUTES.config,
    request(ROUTES.config, 'POST', { headers: { 'content-type': 'application/json' }, body: '{not json' }),
  )
  assert.equal(malformed.status, 400)
  assert.equal(malformed.payload.code, 'invalid-json')

  const wrongType = await callRoute(
    ctx,
    ROUTES.config,
    request(ROUTES.config, 'POST', { headers: { 'content-type': 'text/plain' }, body: '{}' }),
  )
  assert.equal(wrongType.status, 415)
  assert.equal(wrongType.payload.code, 'unsupported-media-type')
})

test('POST transcribe accepts binary audio/wav and the JSON base64 compatibility form', async (t) => {
  const ctx = createHostContext()
  await apply(ctx, { dataRoot: dataRootFor(t) })

  const binary = await callRoute(
    ctx,
    ROUTES.transcribe,
    request(ROUTES.transcribe, 'POST', { headers: { 'content-type': 'audio/wav' }, body: WAV }),
  )
  // The official speech service is not installed in this test: the WAV passed validation and the
  // request failed on the dependency, which proves the binary path.
  assert.equal(binary.status, 503)
  assert.equal(binary.payload.code, 'dependency-missing')

  const base64 = Buffer.from(WAV).toString('base64')
  const json = await callRoute(
    ctx,
    ROUTES.transcribe,
    request(ROUTES.transcribe, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ audioBase64: base64, language: 'zh' }),
    }),
  )
  assert.equal(json.status, 503)
  assert.equal(json.payload.code, 'dependency-missing')

  const invalidBase64 = await callRoute(
    ctx,
    ROUTES.transcribe,
    request(ROUTES.transcribe, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ audioBase64: 'not base64!!' }),
    }),
  )
  assert.equal(invalidBase64.status, 400)
  assert.equal(invalidBase64.payload.code, 'invalid-audio')

  const missingAudio = await callRoute(
    ctx,
    ROUTES.transcribe,
    request(ROUTES.transcribe, 'POST', { headers: { 'content-type': 'application/json' }, body: '{}' }),
  )
  assert.equal(missingAudio.status, 400)
  assert.equal(missingAudio.payload.code, 'audio-empty')

  const unsupported = await callRoute(
    ctx,
    ROUTES.transcribe,
    request(ROUTES.transcribe, 'POST', { headers: { 'content-type': 'text/plain' }, body: 'hello' }),
  )
  assert.equal(unsupported.status, 415)
  assert.equal(unsupported.payload.code, 'unsupported-media-type')

  const empty = await callRoute(
    ctx,
    ROUTES.transcribe,
    request(ROUTES.transcribe, 'POST', { headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(0) }),
  )
  assert.equal(empty.status, 400)
  assert.equal(empty.payload.code, 'audio-empty')
})

test('streaming routes relay raw PCM chunks end to end through Connection Fetch', async (t) => {
  const speech = createStreamingSpeech()
  const ctx = createHostContext({ speech })
  await apply(ctx, { dataRoot: dataRootFor(t) })

  const started = await callRoute(
    ctx,
    ROUTES.streamStart,
    request(ROUTES.streamStart, 'POST', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language: 'zh' }) }),
  )
  assert.equal(started.status, 200)
  assert.equal(started.payload.ok, true)
  assert.match(started.payload.sessionId, /^[0-9a-f-]{36}$/u)
  assert.equal(started.payload.sampleRate, 16_000)
  assert.deepEqual(speech.calls.start, [{ language: 'zh' }])
  assert.equal(speech.calls.resolve[0].audio.byteLength, 0)
  const session = started.payload.sessionId

  const chunkPath = ROUTES.streamChunk + '?session=' + session
  const chunk = await callRoute(
    ctx,
    ROUTES.streamChunk,
    request(chunkPath, 'POST', { headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(320) }),
  )
  assert.equal(chunk.status, 200)
  assert.deepEqual(chunk.payload, { ok: true, partial: 'live-1', bytes: 320 })
  assert.deepEqual(speech.calls.push, [320])

  const finished = await callRoute(
    ctx,
    ROUTES.streamFinish,
    request(ROUTES.streamFinish + '?session=' + session, 'POST'),
  )
  assert.equal(finished.status, 200)
  assert.deepEqual(finished.payload, { ok: true, text: '你好', audioSeconds: 2, inferenceSeconds: 0.4 })
  assert.equal(speech.calls.finish.length, 1)

  const cancelUnknown = await callRoute(
    ctx,
    ROUTES.streamCancel,
    request(ROUTES.streamCancel + '?session=' + session, 'POST'),
  )
  assert.deepEqual([cancelUnknown.status, cancelUnknown.payload], [200, { ok: true }], 'cancel stays idempotent')
})

test('streaming routes validate the session parameter, the chunk body and provider support', async (t) => {
  const ctx = createHostContext({ speech: createStreamingSpeech() })
  await apply(ctx, { dataRoot: dataRootFor(t) })

  const noSession = await callRoute(
    ctx,
    ROUTES.streamChunk,
    request(ROUTES.streamChunk, 'POST', { headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(2) }),
  )
  assert.deepEqual([noSession.status, noSession.payload.code], [400, 'invalid-session'])

  const unknown = await callRoute(
    ctx,
    ROUTES.streamChunk,
    request(ROUTES.streamChunk + '?session=nope', 'POST', {
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(2),
    }),
  )
  assert.deepEqual([unknown.status, unknown.payload.code], [404, 'stream-unknown'])

  const unknownFinish = await callRoute(
    ctx,
    ROUTES.streamFinish,
    request(ROUTES.streamFinish + '?session=nope', 'POST'),
  )
  assert.deepEqual([unknownFinish.status, unknownFinish.payload.code], [404, 'stream-unknown'])

  const started = await callRoute(
    ctx,
    ROUTES.streamStart,
    request(ROUTES.streamStart, 'POST', { headers: { 'content-type': 'application/json' }, body: '{}' }),
  )
  const session = started.payload.sessionId
  const sessionPath = ROUTES.streamChunk + '?session=' + session

  const wrongType = await callRoute(
    ctx,
    ROUTES.streamChunk,
    request(sessionPath, 'POST', { headers: { 'content-type': 'text/plain' }, body: 'pcm' }),
  )
  assert.deepEqual([wrongType.status, wrongType.payload.code], [415, 'unsupported-media-type'])

  const empty = await callRoute(
    ctx,
    ROUTES.streamChunk,
    request(sessionPath, 'POST', { headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(0) }),
  )
  assert.deepEqual([empty.status, empty.payload.code], [400, 'stream-chunk-empty'])

  const oversized = await callRoute(
    ctx,
    ROUTES.streamChunk,
    request(sessionPath, 'POST', {
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(1024 * 1024 + 1),
    }),
  )
  assert.deepEqual([oversized.status, oversized.payload.code], [413, 'body-too-large'])

  // A provider without the optional extension is refused with the contract code.
  const plainSpeech = {
    snapshot: () => ({ providers: [], selection: { providerId: '', language: 'auto' } }),
    resolve: () => ({ provider: { info: { id: 'plain' } }, audio: new Uint8Array(0), language: 'auto' }),
  }
  const plainCtx = createHostContext({ speech: plainSpeech })
  await apply(plainCtx, { dataRoot: dataRootFor(t) })
  const unavailable = await callRoute(
    plainCtx,
    ROUTES.streamStart,
    request(ROUTES.streamStart, 'POST', { headers: { 'content-type': 'application/json' }, body: '{}' }),
  )
  assert.deepEqual([unavailable.status, unavailable.payload.code], [409, 'streaming-unavailable'])
})

test('row disposal aborts every live streaming session', async (t) => {
  const speech = createStreamingSpeech()
  const ctx = createHostContext({ speech })
  await apply(ctx, { dataRoot: dataRootFor(t) })
  await callRoute(
    ctx,
    ROUTES.streamStart,
    request(ROUTES.streamStart, 'POST', { headers: { 'content-type': 'application/json' }, body: '{}' }),
  )
  await ctx.dispose()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(speech.calls.cancel, 1)
  for (const route of ctx.records.routes) assert.equal(route.disposed, true)
})

test('a custom data root is used verbatim; the DSH home path helper is only a fallback', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'bvi-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const ctx = createHostContext({ homePath: (...segments) => join(home, ...segments) })
  await apply(ctx, undefined)
  const saved = await callRoute(
    ctx,
    ROUTES.preferences,
    request(ROUTES.preferences, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ releaseAction: 'send' }),
    }),
  )
  assert.equal(saved.status, 200)
  const file = join(home, 'better-voice-input', 'config.json')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).preferences.releaseAction, 'send')

  // The row config wins over the helper.
  const explicit = mkdtempSync(join(tmpdir(), 'bvi-explicit-'))
  t.after(() => rmSync(explicit, { recursive: true, force: true }))
  const secondCtx = createHostContext({ homePath: () => home })
  await apply(secondCtx, { dataRoot: join(explicit, 'root') })
  await callRoute(
    secondCtx,
    ROUTES.preferences,
    request(ROUTES.preferences, 'POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ releaseAction: 'send' }),
    }),
  )
  assert.equal(JSON.parse(readFileSync(join(explicit, 'root', 'config.json'), 'utf8')).preferences.releaseAction, 'send')
})

test('apply fails loudly when no data root can be resolved', async () => {
  const ctx = createHostContext()
  await assert.rejects(apply(ctx, undefined), (error) => {
    assert.ok(error instanceof ConfigError)
    assert.equal(error.code, 'missing-data-root')
    return true
  })
  assert.equal(ctx.records.routes.length, 0, 'no half-mounted routes are left behind')
})

test('every route disposer is registered with the context', async (t) => {
  const ctx = createHostContext()
  await apply(ctx, { dataRoot: dataRootFor(t) })
  assert.equal(ctx.records.routes.length, 11)
  await ctx.dispose()
  for (const route of ctx.records.routes) assert.equal(route.disposed, true)
})
