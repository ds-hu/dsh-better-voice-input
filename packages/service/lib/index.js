/**
 * `bvi-service` — the host half of the bundle's shared speech service.
 *
 * It owns the configuration document, loads the two catalogs tolerantly and answers the browser
 * over seven exact Connection Fetch routes under `/api/better-voice-input`. The official
 * `ctx.speechToText` registry is attached optionally through `ctx.get`: when the official
 * experimental voice input bundle is disabled the settings page still loads and says so.
 *
 * The transport half keeps no state of its own: every request is parsed into plain data, the
 * business logic in `./api.js` answers a plain object, and one wrapper turns both successes and
 * failures into JSON `Response` objects.
 *
 * @module @ds-hu/dsh-bvi-service
 */
import { existsSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'
import { resolveDataRoot } from '@ds-hu/dsh-bvi-core'
import {
  API_BASE,
  ApiError,
  MAX_JSON_BODY_BYTES,
  MAX_STREAM_CHUNK_BYTES,
  MAX_TRANSCRIBE_BODY_BYTES,
  ROUTES,
  createApi,
  toErrorPayload,
} from './api.js'
import { createConfigStore } from './store.js'

/** Plugin name registered with the Loader; must equal the row `id` in the bundle patch. */
export const name = 'bvi-service'

/** Host services this row cannot work without. */
export const inject = ['connection']

/** Subdirectory of the DSH home used when the row config carries no `dataRoot`. */
const DATA_ROOT_SEGMENT = 'better-voice-input'

/** Catalog module specifiers, owned by the cloud and local component packages. */
const CLOUD_CATALOG_SPECIFIER = '@ds-hu/dsh-bvi-core/catalog/cloud.js'
const LOCAL_CATALOG_SPECIFIER = '@ds-hu/dsh-bvi-core/catalog/local.js'

/**
 * Build the row logger; diagnostics must never break the service.
 * @param {any} ctx - host plugin context.
 * @returns {{ debug: (...args: any[]) => void, info: (...args: any[]) => void, warn: (...args: any[]) => void, error: (...args: any[]) => void }} logger facade.
 */
function createLogger(ctx) {
  /**
   * @param {'debug'|'info'|'warn'|'error'} level - severity.
   * @param {any[]} args - message arguments.
   * @returns {void}
   */
  const write = (level, args) => {
    try {
      const sink = ctx.logger
      if (typeof sink === 'function') {
        const named = sink('bvi-service')
        if (named !== undefined && typeof named[level] === 'function') {
          named[level](...args)
          return
        }
      }
      if (sink !== undefined && typeof sink[level] === 'function') {
        sink[level](...args)
        return
      }
      if (level === 'warn' || level === 'error') console.warn(...args)
    } catch {
      /* diagnostics must never break the plugin */
    }
  }
  return {
    debug: (...args) => write('debug', args),
    info: (...args) => write('info', args),
    warn: (...args) => write('warn', args),
    error: (...args) => write('error', args),
  }
}

/**
 * Resolve the data root the row config names, falling back to the DSH home path helper.
 * @param {any} ctx - host plugin context.
 * @param {Record<string, any>|undefined} config - row config.
 * @returns {string} absolute data root.
 * @throws {import('@ds-hu/dsh-bvi-core').ConfigError} when neither source names one.
 */
function resolveRowDataRoot(ctx, config) {
  const configured = typeof config?.dataRoot === 'string' && config.dataRoot !== '' ? config.dataRoot : undefined
  if (configured !== undefined) return resolveDataRoot(configured)
  let fallback
  try {
    const dshHomePath = ctx.get('dshHomePath')
    if (typeof dshHomePath === 'function') fallback = dshHomePath(DATA_ROOT_SEGMENT)
  } catch {
    /* the home-path helper is optional; the explicit config is the normal source */
  }
  return resolveDataRoot(fallback)
}

/**
 * Load one metadata catalog module.
 *
 * Missing modules are the normal state while the owning component package is not installed: the
 * service still boots and the settings page shows no entries for that half. A catalog that exists
 * but fails to evaluate is a real error and propagates (the row must not run with a broken list).
 * @param {string} specifier - package subpath of the catalog module.
 * @param {string} exportName - array export read from the module.
 * @param {{ warn: (...args: any[]) => void }} logger - diagnostics sink.
 * @returns {Promise<unknown[]>} catalog records, or `[]` when the module is absent.
 */
async function loadCatalog(specifier, exportName, logger) {
  let resolved
  try {
    resolved = import.meta.resolve(specifier)
  } catch {
    logger.warn(`bvi-service: ${specifier} is not available; using an empty catalog`)
    return []
  }
  let file
  try {
    file = fileURLToPath(resolved)
  } catch {
    logger.warn(`bvi-service: ${specifier} did not resolve to a file; using an empty catalog`)
    return []
  }
  if (!existsSync(file)) {
    logger.warn(`bvi-service: ${file} does not exist yet; using an empty catalog`)
    return []
  }
  const module = await import(resolved)
  const records = module?.[exportName]
  if (!Array.isArray(records)) throw new Error(`${specifier} must export the ${exportName} array`)
  return records
}

/**
 * Load both catalogs.
 * @param {{ warn: (...args: any[]) => void }} logger - diagnostics sink.
 * @returns {Promise<{ cloud: unknown[], local: unknown[] }>} catalog records.
 */
async function loadCatalogs(logger) {
  const [cloud, local] = await Promise.all([
    loadCatalog(CLOUD_CATALOG_SPECIFIER, 'CLOUD_CATALOG', logger),
    loadCatalog(LOCAL_CATALOG_SPECIFIER, 'LOCAL_MODELS', logger),
  ])
  return { cloud, local }
}

/**
 * @param {number} status - HTTP status.
 * @param {unknown} payload - JSON-serializable body.
 * @returns {Response} response without caching.
 */
function jsonResponse(status, payload) {
  return Response.json(payload, { status, headers: { 'cache-control': 'no-store' } })
}

/**
 * @param {Request} request - browser request.
 * @param {number} limit - maximum body bytes.
 * @returns {Promise<Record<string, any>>} parsed JSON object body.
 * @throws {ApiError} for oversized, non-JSON or malformed bodies.
 */
async function readJsonBody(request, limit) {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    throw new ApiError(413, 'body-too-large', `request body exceeds ${limit} bytes`)
  }
  let buffer
  try {
    buffer = new Uint8Array(await request.arrayBuffer())
  } catch (error) {
    throw new ApiError(400, 'invalid-json', `request body could not be read: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    })
  }
  if (buffer.byteLength > limit) throw new ApiError(413, 'body-too-large', `request body exceeds ${limit} bytes`)
  if (buffer.byteLength === 0) return {}
  const contentType = String(request.headers.get('content-type') ?? '').toLowerCase()
  if (contentType !== '' && !contentType.startsWith('application/json')) {
    throw new ApiError(415, 'unsupported-media-type', 'writes require Content-Type: application/json')
  }
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch (error) {
    throw new ApiError(400, 'invalid-json', 'request body is not valid UTF-8', { cause: error })
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new ApiError(400, 'invalid-json', 'request body is not valid JSON', { cause: error })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ApiError(400, 'invalid-body', 'request body must be a JSON object')
  }
  return parsed
}

/**
 * @param {Request} request - browser request.
 * @param {number} limit - maximum body bytes.
 * @returns {Promise<Uint8Array>} raw body bytes.
 * @throws {ApiError} for oversized or empty bodies.
 */
async function readBinaryBody(request, limit) {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    throw new ApiError(413, 'body-too-large', `request body exceeds ${limit} bytes`)
  }
  let buffer
  try {
    buffer = new Uint8Array(await request.arrayBuffer())
  } catch (error) {
    throw new ApiError(400, 'audio-empty', 'request body could not be read', { cause: error })
  }
  if (buffer.byteLength > limit) throw new ApiError(413, 'body-too-large', `request body exceeds ${limit} bytes`)
  if (buffer.byteLength === 0) throw new ApiError(400, 'audio-empty', 'audio is required')
  return buffer
}

/**
 * Decode the compatibility JSON form of one recording (`{ audioBase64 }`).
 * @param {unknown} value - candidate base64 string.
 * @returns {Uint8Array} decoded bytes.
 * @throws {ApiError} when the value is not strict base64 or is too large.
 */
function decodeBase64Audio(value) {
  if (typeof value !== 'string' || value.length === 0) throw new ApiError(400, 'audio-empty', 'audioBase64 is required')
  const maxLength = Math.ceil((MAX_TRANSCRIBE_BODY_BYTES * 4) / 3) + 8
  if (value.length > maxLength) throw new ApiError(413, 'body-too-large', `audio exceeds ${MAX_TRANSCRIBE_BODY_BYTES} bytes`)
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) {
    throw new ApiError(400, 'invalid-audio', 'audioBase64 is not valid base64')
  }
  return new Uint8Array(Buffer.from(value, 'base64'))
}

/**
 * Parse the transcribe request: binary `audio/wav` is the contract, JSON `{ audioBase64 }` the
 * documented compatibility form for tests and non-browser callers.
 * @param {Request} request - browser request.
 * @returns {Promise<{ audio: Uint8Array, language?: string, providerId?: string, signal: AbortSignal }>} intake.
 * @throws {ApiError} for unsupported media types or malformed audio.
 */
async function readTranscribeRequest(request) {
  const url = new URL(request.url)
  const queryLanguage = url.searchParams.get('language') ?? undefined
  const queryProvider = url.searchParams.get('providerId') ?? undefined
  const contentType = String(request.headers.get('content-type') ?? '').toLowerCase()
  if (contentType.startsWith('application/json')) {
    const body = await readJsonBody(request, MAX_TRANSCRIBE_BODY_BYTES)
    const language = queryLanguage ?? (typeof body.language === 'string' && body.language !== '' ? body.language : undefined)
    const providerId = queryProvider ?? (typeof body.providerId === 'string' && body.providerId !== '' ? body.providerId : undefined)
    const intake = { audio: decodeBase64Audio(body.audioBase64), signal: request.signal }
    if (language !== undefined) intake.language = language
    if (providerId !== undefined) intake.providerId = providerId
    return intake
  }
  if (contentType.startsWith('audio/wav') || contentType.startsWith('application/octet-stream') || contentType === '') {
    const intake = { audio: await readBinaryBody(request, MAX_TRANSCRIBE_BODY_BYTES), signal: request.signal }
    if (queryLanguage !== undefined && queryLanguage !== '') intake.language = queryLanguage
    if (queryProvider !== undefined && queryProvider !== '') intake.providerId = queryProvider
    return intake
  }
  throw new ApiError(415, 'unsupported-media-type', 'transcribe requires Content-Type: audio/wav')
}

/**
 * Read the `session` query parameter of a live-streaming route.
 * @param {Request} request - browser request.
 * @returns {string} live session id.
 * @throws {ApiError} when the parameter is missing.
 */
function sessionIdOf(request) {
  const session = new URL(request.url).searchParams.get('session')
  if (session === null || session === '') throw new ApiError(400, 'invalid-session', 'session query parameter is required')
  return session
}

/**
 * Read one raw PCM16LE chunk from a live-streaming request.
 * @param {Request} request - browser request.
 * @returns {Promise<Uint8Array>} raw chunk bytes.
 * @throws {ApiError} for an unsupported media type, oversized or empty chunk.
 */
async function readStreamChunk(request) {
  const contentType = String(request.headers.get('content-type') ?? '').toLowerCase()
  if (contentType !== '' && !contentType.startsWith('application/octet-stream')) {
    throw new ApiError(415, 'unsupported-media-type', 'stream chunks require Content-Type: application/octet-stream')
  }
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_STREAM_CHUNK_BYTES) {
    throw new ApiError(413, 'body-too-large', `stream chunk exceeds ${MAX_STREAM_CHUNK_BYTES} bytes`)
  }
  let buffer
  try {
    buffer = new Uint8Array(await request.arrayBuffer())
  } catch (error) {
    throw new ApiError(400, 'invalid-body', 'stream chunk could not be read', { cause: error })
  }
  if (buffer.byteLength > MAX_STREAM_CHUNK_BYTES) {
    throw new ApiError(413, 'body-too-large', `stream chunk exceeds ${MAX_STREAM_CHUNK_BYTES} bytes`)
  }
  if (buffer.byteLength === 0) throw new ApiError(400, 'stream-chunk-empty', 'audio chunk is empty')
  return buffer
}

/**
 * Answer one route handler call with the shared error envelope.
 * @param {() => Promise<unknown>} run - business call.
 * @returns {Promise<Response>} JSON response.
 */
async function respond(run) {
  try {
    return jsonResponse(200, await run())
  } catch (error) {
    const { status, body } = toErrorPayload(error)
    return jsonResponse(status, body)
  }
}

/**
 * Mount the speech service row.
 * @param {any} ctx - host plugin context (Cordis).
 * @param {Record<string, any>} [config] - row config (the bundle patch supplies `dataRoot`).
 * @returns {Promise<void>} resolves after the catalogs and the eleven routes are registered.
 */
export async function apply(ctx, config) {
  const logger = createLogger(ctx)
  const dataRoot = resolveRowDataRoot(ctx, config)
  const store = createConfigStore({ dataRoot })
  const catalogs = { cloud: [], local: [] }
  const loaded = await loadCatalogs(logger)
  catalogs.cloud = loaded.cloud
  catalogs.local = loaded.local
  const api = createApi({
    store,
    catalogs,
    getSpeech: () => ctx.get('speechToText'),
    logger,
  })

  /** @type {Array<[string, Array<'GET'|'POST'>, (request: Request) => Promise<unknown>]>} */
  const routes = [
    [ROUTES.state, ['GET'], () => api.state()],
    [ROUTES.config, ['POST'], async (request) => api.saveConfig(await readJsonBody(request, MAX_JSON_BODY_BYTES))],
    [ROUTES.select, ['POST'], async (request) => api.select(await readJsonBody(request, MAX_JSON_BODY_BYTES))],
    [ROUTES.prepare, ['POST'], async (request) => api.prepare(await readJsonBody(request, MAX_JSON_BODY_BYTES))],
    [
      ROUTES.cancelPreparation,
      ['POST'],
      async (request) => api.cancelPreparation(await readJsonBody(request, MAX_JSON_BODY_BYTES)),
    ],
    [ROUTES.transcribe, ['POST'], async (request) => api.transcribe(await readTranscribeRequest(request))],
    [ROUTES.preferences, ['POST'], async (request) => api.savePreferences(await readJsonBody(request, MAX_JSON_BODY_BYTES))],
    [ROUTES.streamStart, ['POST'], async (request) => api.startStream(await readJsonBody(request, MAX_JSON_BODY_BYTES))],
    [
      ROUTES.streamChunk,
      ['POST'],
      async (request) => api.pushStream(sessionIdOf(request), await readStreamChunk(request)),
    ],
    [ROUTES.streamFinish, ['POST'], async (request) => api.finishStream(sessionIdOf(request))],
    [ROUTES.streamCancel, ['POST'], async (request) => api.cancelStream(sessionIdOf(request))],
  ]
  for (const [path, methods, handle] of routes) {
    ctx.effect(
      () =>
        ctx.connection.fetch.register({
          path,
          methods,
          requestBody: 'buffered',
          fetch: (request) => respond(() => handle(request)),
        }),
      `bvi-service: ${path}`,
    )
  }
  ctx.effect(
    () => {
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        void api.dispose()
      }
    },
    'bvi-service: streaming sessions',
  )
  logger.info(
    `bvi-service: ${catalogs.cloud.length} cloud and ${catalogs.local.length} local providers, data in ${dataRoot}`,
  )
}

/** Prefix shared by every route; re-exported for tests and documentation. */
export { API_BASE }
