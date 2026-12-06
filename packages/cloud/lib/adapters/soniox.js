/**
 * Soniox — asynchronous transcription in four HTTP steps.
 *
 * Documented in docs/research/cloud-providers.md §12. There is no synchronous
 * "upload and get text" endpoint, so this vendor is the single adapter that owns its whole
 * flow through `execute()` instead of `buildRequest()` + `parseResponse()`:
 *
 *   1. `POST /v1/files`                     multipart upload -> `{ id }`
 *   2. `POST /v1/transcriptions`            JSON `{ model, file_id, language_hints? }` -> `{ id, status }`
 *   3. `GET  /v1/transcriptions/{id}`       poll `queued|processing|completed|error`
 *   4. `GET  /v1/transcriptions/{id}/transcript` -> `{ text?, tokens[] }`
 *
 * Remote files and transcriptions are deleted best-effort in `finally` (the vendor asks
 * callers to clean up; a failed cleanup must never replace a successful transcript).
 * The polling cadence and total budget are settings so tests can run with zero delay; in
 * production they default to 1 s / 120 s. Every request receives the caller's signal and
 * a per-step timeout, so cancellation and plugin unload abort the whole sequence.
 */
import { audioFile } from './_audio.js'
import { baseUrl, emptyTranscriptError, isOkStatus, providerError, requestJson } from './_http.js'
import { identityLanguageMapper } from './_language.js'

const DEFAULT_BASE_URL = 'https://api.soniox.com'
const DEFAULT_MODEL = 'stt-async-v6'

const REQUEST_TIMEOUTS = { upload: 60_000, create: 30_000, poll: 10_000, transcript: 30_000, cleanup: 5_000 }
const DEFAULT_POLL_INTERVAL_MS = 1_000
const DEFAULT_POLL_TIMEOUT_MS = 120_000

/**
 * Soniox takes ISO-639-1 codes. It has no dedicated `yue` code (Cantonese is covered by
 * `zh`) and uses `tl` for Filipino, so the advertised set differs from other vendors.
 */
const LANGUAGE_CODES = [
  'zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms', 'th',
  'vi', 'tr', 'tl', 'nl', 'pl', 'uk', 'cs', 'sv', 'da', 'fi', 'no', 'el', 'he', 'ro', 'hu',
  'fa', 'bn', 'hr', 'bg', 'sk', 'sr', 'ca', 'eu', 'gl', 'af', 'sq', 'az', 'be', 'bs', 'et',
  'is', 'kk', 'kn', 'lv', 'lt', 'mk', 'ml', 'mr', 'pa', 'sl', 'su', 'sw', 'ta', 'te', 'ur',
  'uz', 'cy',
]

export const mapLanguage = identityLanguageMapper('soniox', LANGUAGE_CODES)

function assertOk(step, response) {
  if (isOkStatus(response.status)) return
  const message = typeof response.body?.error?.message === 'string'
    ? response.body.error.message
    : typeof response.body?.message === 'string'
      ? response.body.message
      : `request failed`
  throw providerError('http', `soniox ${step} ${response.status}: ${message.slice(0, 300)}`, response.status)
}

function isEnabled(value) {
  return value === true || value === 'true'
}

/**
 * Poll the transcription job until it completes, fails or the budget is exhausted.
 *
 * @param {{ baseURL: string, headers: Record<string, string>, transcriptionId: string,
 *           settings: Record<string, any>, signal: AbortSignal, fetchImpl: typeof fetch }} input
 * @returns {Promise<void>}
 */
async function pollUntilCompleted({ baseURL, headers, transcriptionId, settings, signal, fetchImpl }) {
  const pollIntervalMs = Math.max(0, Number(settings.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS))
  const pollTimeoutMs = Math.max(1, Number(settings.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS))
  // Bounded attempt count instead of a wall clock: deterministic, and the zero-delay test
  // mode cannot spin forever. In production this is pollTimeoutMs / 1 s = 120 attempts.
  const maxPolls = Math.max(1, Math.ceil(pollTimeoutMs / Math.max(pollIntervalMs, 1)))
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    if (attempt > 0 && pollIntervalMs > 0) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    const polled = await requestJson(
      `${baseURL}/v1/transcriptions/${transcriptionId}`,
      { headers },
      { provider: 'soniox', fetchImpl, signal, timeoutMs: REQUEST_TIMEOUTS.poll },
    )
    assertOk('poll', polled)
    const status = polled.body?.status
    if (status === 'completed') return
    if (status === 'error') throw providerError('http', `soniox: ${polled.body?.error_message || 'transcription failed'}`)
  }
  throw providerError('timeout', `soniox: transcription did not finish within ${Math.round(pollTimeoutMs / 1000)} s`)
}

/**
 * Best-effort remote cleanup: never throws, never overwrites the transcription result.
 *
 * @param {{ baseURL: string, headers: Record<string, string>, fetchImpl: typeof fetch,
 *           transcriptionId?: string, fileId?: string }} input
 */
async function cleanupRemote({ baseURL, headers, fetchImpl, transcriptionId, fileId }) {
  const remove = async (path) => {
    try {
      await fetchImpl(`${baseURL}${path}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(REQUEST_TIMEOUTS.cleanup) })
    } catch {
      // Ignored on purpose: cleanup failures must not mask the transcript (doc §12.4).
    }
  }
  if (transcriptionId) await remove(`/v1/transcriptions/${transcriptionId}`)
  if (fileId) await remove(`/v1/files/${fileId}`)
}

/**
 * @param {{ settings: Record<string, any>, wav: Uint8Array, language: string,
 *           signal: AbortSignal, fetchImpl?: typeof fetch }} input
 * @returns {Promise<{ text: string }>}
 */
export async function execute({ settings, wav, language, signal, fetchImpl = fetch }) {
  const baseURL = baseUrl(settings.baseURL, DEFAULT_BASE_URL)
  const headers = { Authorization: `Bearer ${settings.apiKey}` }
  let fileId
  let transcriptionId
  try {
    // 1) Upload the canonical WAV.
    const form = new FormData()
    form.set('file', audioFile(wav))
    const uploaded = await requestJson(
      `${baseURL}/v1/files`,
      { method: 'POST', headers, body: form },
      { provider: 'soniox', fetchImpl, signal, timeoutMs: REQUEST_TIMEOUTS.upload },
    )
    assertOk('upload', uploaded)
    fileId = uploaded.body?.id
    if (!fileId) throw providerError('parse', 'soniox: upload response carried no file id')

    // 2) Create the transcription job; `language_hints_strict` stays off unless configured
    //    (strict hints on short audio can force a wrong language, doc §12.4).
    const payload = { model: settings.model || DEFAULT_MODEL, file_id: fileId }
    const mappedLanguage = mapLanguage(language)
    if (mappedLanguage !== undefined) {
      payload.language_hints = [mappedLanguage]
      payload.language_hints_strict = isEnabled(settings.strictHints)
    }
    const created = await requestJson(
      `${baseURL}/v1/transcriptions`,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
      { provider: 'soniox', fetchImpl, signal, timeoutMs: REQUEST_TIMEOUTS.create },
    )
    assertOk('create', created)
    transcriptionId = created.body?.id
    if (!transcriptionId) throw providerError('parse', 'soniox: create response carried no transcription id')
    const initialStatus = created.body?.status
    if (initialStatus === 'error') throw providerError('http', `soniox: ${created.body?.error_message || 'transcription failed'}`)

    // 3) Wait for the job to finish.
    if (initialStatus !== 'completed') {
      await pollUntilCompleted({ baseURL, headers, transcriptionId, settings, signal, fetchImpl })
    }

    // 4) Read the transcript: prefer the whole `text`, fall back to joining `tokens`.
    const transcriptResponse = await requestJson(
      `${baseURL}/v1/transcriptions/${transcriptionId}/transcript`,
      { headers },
      { provider: 'soniox', fetchImpl, signal, timeoutMs: REQUEST_TIMEOUTS.transcript },
    )
    assertOk('transcript', transcriptResponse)
    const tokens = Array.isArray(transcriptResponse.body?.tokens) ? transcriptResponse.body.tokens : []
    const transcript = String(
      transcriptResponse.body?.text ?? tokens.map((token) => String(token?.text ?? '')).join(''),
    ).trim()
    if (!transcript) throw emptyTranscriptError('soniox')
    return { text: transcript }
  } finally {
    await cleanupRemote({ baseURL, headers, fetchImpl, transcriptionId, fileId })
  }
}
