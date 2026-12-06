/**
 * Transport contract for the cloud recognizers: fetch results keep their HTTP status as data,
 * transport failures become the stable `ProviderError` codes and every request carries a timeout
 * that also covers a stalled body. Adapters depend on the lowercase header map and on the
 * caller's abort being forwarded unchanged.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  PROVIDER_ERROR_CODES,
  ProviderError,
  fetchJson,
  postJson,
  postMultipart,
  timeoutSignal,
} from '../packages/core/lib/http.js'

/**
 * @param {unknown} error - thrown value.
 * @param {string} code - expected `ProviderError` code.
 */
function assertProviderError(error, code) {
  assert.ok(error instanceof ProviderError, `expected ProviderError, got ${error}`)
  assert.equal(error.name, 'ProviderError')
  assert.equal(error.code, code)
}

/**
 * @param {{ status?: number, body?: unknown, headers?: Record<string, string>, text?: string }} response -
 *   response fixture.
 * @returns {any} fake `fetch` implementation returning that response.
 */
function mockFetch(response) {
  const calls = []
  /** @type {any} */
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    return {
      status: response.status ?? 200,
      headers: response.headers ?? {},
      async text() {
        if (typeof response.text === 'string') return response.text
        return response.body === undefined ? '' : JSON.stringify(response.body)
      },
    }
  }
  impl.calls = calls
  return impl
}

test('PROVIDER_ERROR_CODES pins the taxonomy the service relays to the browser', () => {
  assert.deepEqual(PROVIDER_ERROR_CODES, ['missing-credential', 'http', 'timeout', 'network', 'parse', 'unsupported'])
  const error = new ProviderError('http', 'bad request', { status: 400, cause: new Error('cause') })
  assert.equal(error.name, 'ProviderError')
  assert.equal(error.code, 'http')
  assert.equal(error.status, 400)
  assert.equal(error.cause.message, 'cause')
  assert.equal(new ProviderError('network', 'down').status, undefined)
})

test('fetchJson returns the status and a lowercase header map without throwing on 4xx/5xx', async () => {
  const response = await fetchJson('https://api.test/v1', { method: 'POST' }, {
    fetchImpl: mockFetch({
      status: 429,
      headers: { 'Retry-After': '3', 'Content-Type': 'application/json' },
      body: { error: { message: 'slow down' } },
    }),
  })
  assert.equal(response.status, 429)
  assert.deepEqual(response.headers, { 'retry-after': '3', 'content-type': 'application/json' })
  assert.deepEqual(response.body, { error: { message: 'slow down' } })
  assert.equal(response.text, '{"error":{"message":"slow down"}}')
})

test('fetchJson accepts a Headers instance and non-JSON bodies', async () => {
  const headers = new Headers({ 'X-Request-Id': 'abc', 'Content-Type': 'text/plain' })
  const response = await fetchJson('https://api.test/v1', {}, {
    fetchImpl: mockFetch({ status: 200, headers, text: 'plain text body' }),
  })
  assert.deepEqual(response.headers, { 'x-request-id': 'abc', 'content-type': 'text/plain' })
  assert.equal(response.body, undefined)
  assert.equal(response.text, 'plain text body')
})

test('fetchJson maps network and timeout failures to ProviderError', async () => {
  await assert.rejects(
    fetchJson('https://api.test/v1', {}, {
      fetchImpl: async () => {
        throw new Error('connection refused')
      },
    }),
    (error) => {
      assertProviderError(error, 'network')
      assert.match(error.message, /connection refused/)
      return true
    },
  )

  const timeoutError = new Error('The operation was aborted due to timeout')
  timeoutError.name = 'TimeoutError'
  await assert.rejects(
    fetchJson('https://api.test/v1', {}, { fetchImpl: async () => { throw timeoutError } }),
    (error) => {
      assertProviderError(error, 'timeout')
      return true
    },
  )

  // A body that stalls after the headers is still covered by the same timeout: the merged
  // signal aborts, which is how the real fetch rejects a pending body read.
  await assert.rejects(
    fetchJson('https://api.test/v1', {}, {
      timeoutMs: 5,
      fetchImpl: async (_unused, init) => ({
        status: 200,
        headers: {},
        async text() {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 50)
            init.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                reject(init.signal.reason)
              },
              { once: true },
            )
          })
          return 'late'
        },
      }),
    }),
    (error) => {
      assertProviderError(error, 'timeout')
      return true
    },
  )
})

test('fetchJson forwards the caller abort unchanged', async () => {
  const controller = new AbortController()
  const abortError = new Error('caller aborted')
  abortError.name = 'AbortError'
  const fetchImpl = async () => {
    controller.abort()
    throw abortError
  }
  await assert.rejects(
    fetchJson('https://api.test/v1', { signal: controller.signal }, { fetchImpl }),
    (error) => {
      assert.equal(error, abortError, 'the original abort error is rethrown, not wrapped')
      return true
    },
  )
})

test('fetchJson merges the internal timeout with the caller signal', async () => {
  let capturedSignal
  const controller = new AbortController()
  await fetchJson('https://api.test/v1', { signal: controller.signal }, {
    fetchImpl: async (_unused, init) => {
      capturedSignal = init.signal
      return { status: 200, headers: {}, async text() { return '' } }
    },
  })
  assert.notEqual(capturedSignal, controller.signal, 'the request uses a merged signal')
  assert.equal(capturedSignal.aborted, false)
  controller.abort()
  assert.equal(capturedSignal.aborted, true, 'the merged signal follows the caller')
})

test('timeoutSignal combines cancellation sources', async () => {
  const controller = new AbortController()
  const merged = timeoutSignal(controller.signal, 60_000)
  controller.abort()
  assert.equal(merged.aborted, true)

  const timed = timeoutSignal(undefined, 5)
  assert.equal(timed.aborted, false)
  // AbortSignal.timeout uses an unref'd timer, so keep one referenced timer alive while waiting.
  await new Promise((resolve) => {
    const keepAlive = setTimeout(resolve, 1_000)
    timed.addEventListener(
      'abort',
      () => {
        clearTimeout(keepAlive)
        resolve()
      },
      { once: true },
    )
  })
  assert.equal(timed.aborted, true)

  // Non-positive or non-finite timeouts fall back to the caller signal only.
  const passthrough = new AbortController()
  assert.equal(timeoutSignal(passthrough.signal, 0), passthrough.signal)
})

test('postJson serializes the body and sets JSON headers', async () => {
  const fetchImpl = mockFetch({ status: 200, body: { ok: true } })
  await postJson('https://api.test/v1', { text: 'hi', empty: null }, {}, { fetchImpl })
  const { url, init } = fetchImpl.calls[0]
  assert.equal(url, 'https://api.test/v1')
  assert.equal(init.method, 'POST')
  assert.deepEqual(init.headers, { accept: 'application/json', 'content-type': 'application/json' })
  assert.equal(init.body, '{"text":"hi","empty":null}')

  // Caller headers win case-insensitively.
  await postJson('https://api.test/v1', {}, { headers: { Accept: 'text/plain', 'X-Key': 'v' } }, { fetchImpl })
  assert.deepEqual(fetchImpl.calls[1].init.headers, {
    accept: 'text/plain',
    'content-type': 'application/json',
    'x-key': 'v',
  })
})

test('postMultipart appends text fields and one file part without setting a Content-Type', async () => {
  const wav = new Uint8Array([82, 73, 70, 70])
  const fetchImpl = mockFetch({ status: 200, body: { text: 'ok' } })
  await postMultipart('https://api.test/v1', { model: 'asr', language: null, enabled: false }, 'file', wav, {}, { fetchImpl })
  const { init } = fetchImpl.calls[0]
  assert.equal(init.method, 'POST')
  assert.ok(init.body instanceof FormData)
  assert.equal(init.body.get('model'), 'asr')
  assert.equal(init.body.get('language'), null, 'null fields are skipped')
  assert.equal(init.body.get('enabled'), 'false')
  const file = init.body.get('file')
  assert.equal(file.name, 'audio.wav')
  assert.equal(file.type, 'audio/wav')
  assert.equal(file.size, wav.byteLength)
  assert.deepEqual(init.headers, { accept: 'application/json' }, 'the runtime owns the multipart boundary')
})

test('postMultipart accepts an explicit file description and rejects invalid input', async () => {
  const fetchImpl = mockFetch({ status: 200, body: {} })
  await postMultipart(
    'https://api.test/v1',
    {},
    'audio',
    { bytes: new Uint8Array([1, 2, 3]), filename: 'clip.wav', contentType: 'audio/wav' },
    {},
    { fetchImpl },
  )
  const file = fetchImpl.calls[0].init.body.get('audio')
  assert.equal(file.name, 'clip.wav')
  assert.equal(file.type, 'audio/wav')

  // Invalid arguments are rejected synchronously, before any request is made.
  assert.throws(() => postMultipart('https://api.test/v1', {}, '', new Uint8Array(1), {}, { fetchImpl }), TypeError)
  assert.throws(() => postMultipart('https://api.test/v1', {}, 'file', 'not bytes', {}, { fetchImpl }), TypeError)
  assert.equal(fetchImpl.calls.length, 1, 'no request is made for invalid arguments')
})
