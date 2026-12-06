/**
 * Deterministic stand-in for the real local worker, used by the protocol tests.
 *
 * It speaks the same private protocol as `packages/local/lib/worker/entry.js` (JSON payload in
 * `argv[2]`, bearer token in `BVI_SPEECH_TOKEN`, one `{"port":N}` readiness line on stdout,
 * authenticated `/health` and `/transcribe` endpoints) but loads no native library and performs no
 * inference. Failure modes used by the tests are selected through the `maxAudioBytes` value the
 * host puts in the payload, because that is the only field the tests control per start:
 *
 * - `4194304` (default): normal worker; `/transcribe` answers `ok:<bodyBytes>:<language>`.
 * - `4194305`: writes a stderr diagnostic and exits before printing the port.
 * - `4194306`: exits with code 3 while handling the first transcription.
 * - `4194307`: never prints the port (handshake timeout).
 * - `4194308`: prints a non-JSON readiness line.
 * - `4194309`: answers transcriptions after 400 ms (queue/concurrency tests).
 * - `4194310`: never answers a transcription (inference timeout test).
 */
import { createServer } from 'node:http'

// `node --test` executes every file under test/; when this fixture is run without the private
// payload it must be a harmless no-op instead of crashing the suite.
/** @type {any} */
let payload
try {
  payload = JSON.parse(process.argv[2] ?? '')
} catch {
  process.exit(0)
}
if (payload?.config === undefined || payload.config === null) process.exit(0)
const mode = payload.config.maxAudioBytes
const token = process.env.BVI_SPEECH_TOKEN

if (mode === 4194305) {
  process.stderr.write('fake worker crashed before ready\n')
  process.exit(1)
}
if (typeof token !== 'string') {
  process.stderr.write('fake worker: missing BVI_SPEECH_TOKEN\n')
  process.exit(2)
}
if (mode === 4194307) {
  setInterval(() => undefined, 1_000)
} else if (mode === 4194308) {
  process.stdout.write('not-json\n')
  setInterval(() => undefined, 1_000)
} else {
  const server = createServer((request, response) => {
    /** @param {number} status - HTTP status. @param {Record<string, any>} body - JSON body. */
    const reply = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      request.resume()
      reply(401, { error: 'Unauthorized' })
      return
    }
    if (request.method === 'GET' && request.url === '/health') {
      request.resume()
      reply(200, { ok: true, family: payload.family, variant: payload.variantId })
      return
    }
    if (request.method !== 'POST' || !request.url.startsWith('/transcribe')) {
      request.resume()
      reply(404, { error: 'Unknown endpoint' })
      return
    }
    void (async () => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const audioBytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
      const language = new URL(request.url, 'http://127.0.0.1').searchParams.get('language') ?? 'auto'
      if (mode === 4194306) process.exit(3)
      if (mode === 4194310) return
      /** @returns {void} */
      const answer = () => {
        reply(200, { text: `ok:${audioBytes}:${language}`, audioSeconds: 0.5, inferenceSeconds: 0.1 })
      }
      if (mode === 4194309) setTimeout(answer, 400)
      else answer()
    })()
  })
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    process.stdout.write(`${JSON.stringify({ port: address.port })}\n`)
  })
}
