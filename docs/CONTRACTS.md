# Module contracts (v0.3)

Implementation contract between the five packages. Names are exact: the same identifiers are
imported across packages and asserted by tests. Plain ESM, JSDoc only.

## `@ds-hu/dsh-bvi-core` (library, host)

```js
// lib/index.js re-exports the modules below.
export { CONFIG_VERSION, ConfigError, defaultConfig, resolveDataRoot, readConfig, writeConfig,
         updateConfig, defaultPreferences, sanitizePreferences, maskSecret } from './config-store.js'
export { WavError, parseWav, validateWav, wavToFloat32, wavToPcm16, encodeWav, resampleLinear,
         MAX_WAV_BYTES } from './wav.js'
export { PROVIDER_ERROR_CODES, ProviderError, fetchJson, postJson, postMultipart,
         timeoutSignal } from './http.js'
export { createCloudProvider, readProviderSettings } from './cloud-provider.js'
export { CLOUD_CATALOG } from './catalog/cloud.js'
export { LOCAL_MODELS, SHARED_ASSETS } from './catalog/local.js'
```

`core` is a library, never a Loader row: it declares neither `dsh.bundle` nor `dsh.client`.

### config-store.js

One JSON document per data root (`<dataRoot>/config.json`):

```js
{
  version: 1,
  providers: { 'bvi-cloud-openai': { apiKey: '…', baseURL: '…', model: '…' } },
  local:     { 'bvi-local-sensevoice': { variant: 'small-int8' },
               'bvi-local-x-asr': { variant: 'x-asr-480ms', modelDir: '/absolute/model/directory' } },
  preferences: { releaseAction: 'insert', holdDelayMs: 280, cancelDistancePx: 72,
                 hintDismissed: false, composerHint: true, streaming: true,
                 shortcut: { enabled: false, code: 'Space', ctrl: true, alt: false,
                             shift: true, meta: false } },
}
```

`local[id].modelDir` is optional (v0.4 in-place reuse). The config store keeps it as an opaque
entry value, while the service validates it and only writes or clears it through `POST /prepare`.
See the local-provider section below.

- `resolveDataRoot(input)` — accepts an explicit absolute/relative path or `{ dataRoot }` and
  returns it resolved. The library **never guesses a home directory**: a missing root throws
  `ConfigError('missing-data-root')`. The service row resolves the root before calling it
  (`config.dataRoot`, else `ctx.get('dshHomePath')('better-voice-input')`).
- `defaultConfig()` — `{ version: 1, providers: {}, local: {}, preferences: defaultPreferences() }`.
- `defaultPreferences()` — the keys above; `composerHint` defaults to `true` (the composer
  shows the “发消息或按住说话” hint until the user hides it in the settings page); `streaming`
  defaults to `true` (streaming-capable providers show live text while recording); `shortcut`
  defaults to disabled with `Ctrl+Shift+Space` as the suggested combination.
- `readConfig(dataRoot)` — missing file → default config; unknown keys are dropped; each invalid
  preference falls back to its default (tolerant read). A structurally corrupt document throws
  `ConfigError` with code `invalid-json`, `invalid-config`, `unsupported-version` or
  `read-failed` — it is never silently rewritten.
- `writeConfig(dataRoot, config)` — validates, writes atomically (`<pid>.<rand>.tmp` + `rename`),
  directory `0700`, file `0600`; throws `ConfigError('write-failed')` on I/O errors.
- `updateConfig(dataRoot, mutate)` — serialized read-modify-write per data root (one promise
  chain), passes a `structuredClone` to `mutate` (sync or async), persists the returned value and
  returns the next document. A rejected mutation does not break the queue.
- `sanitizePreferences(patch, base)` — strict validation for the HTTP path: known keys only,
  `releaseAction ∈ {'insert','send'}`, `holdDelayMs ∈ [150, 1000]`, `cancelDistancePx ∈ [40, 200]`,
  `hintDismissed`/`composerHint`/`streaming` booleans; invalid known values throw
  `ConfigError('invalid-preferences')`.
- `shortcut` is `{ enabled: boolean, code: string, ctrl, alt, shift, meta: boolean }`. `code` is
  a `KeyboardEvent.code` value (`Space`, `KeyV`, `F2`, …) of 1–32 `[A-Za-z0-9]` characters and
  cannot be a bare modifier (`ShiftLeft`, `ControlRight`, …). A shortcut must carry at least one
  of `ctrl`/`alt`/`meta`, or be a function key (`F1`–`F12`), so a plain letter/space can never
  hijack typing. `holdDelayMs` is the hold duration for both pointer and keyboard triggers.
  A partial `shortcut` patch is merged over the current value (for example `{ enabled: true }`
  toggles the stored combination); unknown keys are dropped and an invalid result throws.
- `maskSecret(value)` — `''` for an empty value, `'…'` for short ones, otherwise
  `first3…last4`; never returns the full value.

### wav.js

Canonical intake is a 16 kHz mono PCM16 WAV written by the browser recorder.

- `MAX_WAV_BYTES = 4 * 1024 * 1024` (the service may lower it through `limits`).
- `parseWav(bytes)` → `{ sampleRate, channels, bitsPerSample, audioFormat, dataOffset,
  dataBytes, byteLength }`; walks RIFF chunks (extra chunks and word padding are accepted) and
  rejects a header whose declared sizes disagree with the bytes.
- `validateWav(bytes, { maxAudioBytes, maxDurationSeconds })` → `{ sampleRate, channels,
  bitsPerSample, durationSeconds, dataBytes }`; `WavError.code ∈ {'empty','too-large','not-wav',
  'unsupported-format','too-long'}` (format must be PCM16 mono 16 kHz; max duration default 120 s).
- `wavToPcm16` / `wavToFloat32` (mono `[-1,1]`) / `encodeWav(samples, sampleRate)` /
  `resampleLinear(samples, fromRate, toRate)` — pure typed-array helpers, no Node built-ins.

### http.js

- `ProviderError extends Error` with `code ∈ PROVIDER_ERROR_CODES = ['missing-credential', 'http',
  'timeout', 'network', 'parse', 'unsupported']` and optional `status`.
- `fetchJson(url, init, { timeoutMs = 30_000, fetchImpl = fetch })` → `{ status,
  headers /* lowercase plain object */, body /* parsed JSON or undefined */, text }`. A non-2xx
  status is a normal result; the vendor adapter decides whether to parse the error body. Transport
  failures become `ProviderError('network')`, a fired timeout becomes `ProviderError('timeout')`,
  and the caller's own abort is rethrown unchanged.
- `postJson` / `postMultipart(url, fields, fileField, file, init)` — request envelopes; the
  multipart helper never sets a manual `Content-Type` (the runtime owns the boundary).
- `timeoutSignal(signal, ms)` — merges the caller signal with `AbortSignal.timeout(ms)`.

### cloud-provider.js

`createCloudProvider(descriptor, { readConfig, env, fetchImpl })` builds the official provider
object from a **runtime descriptor** (metadata + one of `buildRequest`/`parseResponse` or
`execute`, assembled by `packages/cloud`, never by `core`):

```js
{
  info: { id, name, location: 'cloud', languages, setupEstimate?, downloadSources? },
  async transcribe({ audio, language }, signal) {
    const config = await readConfig()                       // re-read per recording
    const { settings, missing } = readProviderSettings(config, descriptor, env)
    if (missing.length > 0) throw ProviderError('missing-credential', 'Missing required setting: …')
    if (descriptor.execute) return await descriptor.execute({ settings, wav: audio, language, signal, fetchImpl })
    const request = await descriptor.buildRequest({ settings, wav: audio, language })
    const response = await fetchJson(request.url, { ...request.init, signal }, { fetchImpl })
    return descriptor.parseResponse(response)                // { text, audioSeconds?, inferenceSeconds? }
  },
}
```

- `readProviderSettings(config, descriptor, env)` is a pure helper. Priority (lowest first):
  field `default`, then `env[field.env]`, then the saved `config.providers[descriptor.id]` value
  (the user's saved value wins; an empty string counts as “not set” and falls back to the
  environment again). Returns `{ settings, missing }` where `missing` lists required keys as
  `{ key, env? }`. Saved keys without a field descriptor are kept for the adapter.
- Optional credentials: a field with `required: false` may stay empty; `bearerHeaders('')`
  returns `{}` so an OpenAI-compatible self-hosted gateway receives no `Authorization` header
  (the vendor answers 401 if it actually needs one). All required fields are still enforced by
  `readProviderSettings` before any request is built.
- The factory trims the transcript text, falls back to the WAV header for `audioSeconds` and to
  the elapsed wall time for `inferenceSeconds`, and maps unexpected adapter errors to
  `ProviderError('parse'|'unsupported')`; `ProviderError`s and caller aborts pass through
  unchanged. The adapter owns the vendor wire format and the vendor error messages.
- The 13 single-request vendors use `buildRequest` + `parseResponse`. Soniox (`execute`) owns its
  own upload → create → poll → transcript sequence, receives `signal`/`fetchImpl` and cleans up
  remote resources best-effort.

### catalog/cloud.js (metadata, owned by `packages/cloud`)

`CLOUD_CATALOG` exports **data only** — the single source of provider identity, settings form,
languages and docs. `core` must not import `packages/cloud` (one-way dependency) and a published
`core` tarball cannot resolve sibling workspace paths, so the request/response code stays in the
cloud package and is joined with these records there:

```js
{
  id: 'bvi-cloud-openai', vendor: 'openai', location: 'cloud',
  name: { zh: 'OpenAI / OpenAI 兼容服务', en: 'OpenAI / OpenAI-compatible' },
  languages: ['auto', 'zh', 'en', ...],
  docs: 'https://platform.openai.com/docs/guides/speech-to-text',
  env: ['OPENAI_API_KEY'],
  fields: [
    { key: 'apiKey', type: 'secret', env: 'OPENAI_API_KEY',
      label: { zh: 'API Key（自部署服务可留空）', en: 'API key (blank for self-hosted)' } },
    { key: 'baseURL', type: 'url', default: 'https://api.openai.com/v1', label: {...} },
    { key: 'model', type: 'text', default: 'gpt-4o-transcribe', label: {...} },
    { key: 'mode', type: 'select', default: 'fast', label: {...},
      options: [{ value: 'fast', label: { zh: '快速', en: 'Fast' } }] },
  ],
  info: { id, name, location, languages },   // name is the zh display name
}
```

The 14 vendors are the documented ones in `docs/research/cloud-providers.md`. The provider id is
`bvi-cloud-<vendor>`. `packages/cloud/lib/catalog.js` joins each record with its adapter
(`createCloudDescriptors()` / `CLOUD_DESCRIPTORS` / `getCloudDescriptor(id)`) to build the runtime
descriptors consumed by `createCloudProvider`.

### catalog/local.js (metadata, owned by `packages/local`)

`LOCAL_MODELS` lists the seven sherpa-onnx families (11 variants) and `SHARED_ASSETS` the Silero
VAD / optional punctuation assets. The file is **data only** (no functions, no Node APIs) and
physically lives in `core` so the service can render the local-model settings page without
depending on the local row; its owner is `packages/local`, which turns `runtime` into the
sherpa-onnx configuration inside its worker:

```js
{
  id: 'bvi-local-sensevoice', family: 'sensevoice', location: 'host-local',
  name: { zh, en }, languages: ['auto', 'zh', 'en', 'ja', 'ko', 'yue'],
  docs: 'https://…',
  downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
  defaultVariant: 'small-int8',
  streaming: false,                       // optional; exactly X-ASR sets true (native online recognizer)
  runtime: { kind: 'offline' | 'online', threads, vad, segmentation },
  setupEstimate: { recommendedDiskBytes, expectedMemoryBytes, minimumMinutes, maximumMinutes },
  variants: [{
    id, label: { zh, en }, bytes,
    files: [{ name, relativePath, bytes, sha256, url, mirrorURL? }],
  }],
}
```

`SHARED_ASSETS` carries the same `files`/`bytes`/`sha256` shape for the assets every family
shares. Variant selection is stored in `config.local[id].variant`; the service forwards it to the
local provider as `ctx.speechToText.prepare(id, { variant })` (the official seam passes the
options object through unchanged) so a custom data root cannot desynchronize the download from
the settings page.

**Existing model directory (v0.4).** `config.local[id].modelDir` may hold an absolute directory
path. `POST /prepare` writes or clears it (`modelDir: string|null`), and a change of the effective
variant drops it; it is rejected for non-local providers. The service forwards it as
`prepare(id, { variant?, modelDir: string|null, downloadSource? })`; the local provider treats
`null` as "managed download under the plugin data root" and a string as "verify in place and use
it":
- every file listed for the variant must exist at the same relative path, match the pinned byte
  count and SHA-256; the directory itself must exist and be a directory;
- failures never fall back to a download silently — the provider publishes `failed` with the file
  and reason, and the saved path stays in the config so the user can fix it;
- the import never creates, copies, writes or deletes anything inside the directory; only the
  shared VAD asset (families that need it) is still installed under the plugin data root;
- changing the effective variant (`saveConfig`) clears `modelDir`; `modelDir: null` clears it and
  prepares the managed layout (which may download the files);
- the worker receives the external `variantDir`; `transcribe`, `bviStreaming` and standby wake all
  keep using it. Source or variant changes stop the old worker before the next preparation.

## `@ds-hu/dsh-bvi-service` (host + client)

### Host (`lib/index.js`)

`name = 'bvi-service'`, `inject = ['connection']`; the speech registry is optional and read with
`ctx.get('speechToText')` so the settings page still loads while the official experimental voice
input bundle is disabled.

`apply(ctx, config)` resolves the data root (`config.dataRoot`, else
`ctx.get('dshHomePath')('better-voice-input')`; both go through `resolveDataRoot`), loads the two
catalogs tolerantly (`import.meta.resolve` + `existsSync`; a missing component package means an
empty list, a present-but-broken catalog rejects the row), then registers **eleven exact Fetch
routes** with `ctx.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch })`
inside `ctx.effect`. The Connection layer owns the Host/Origin fence and browser authentication
(the owner Peer), so the handlers contain no hand-written same-origin check.

| Method + path | Request | Purpose |
| --- | --- | --- |
| `GET /api/better-voice-input/state` | — | provider views, masked config, catalogs, install state, preferences, limits, dependency status |
| `POST /api/better-voice-input/config` | `{ providerId, values }` | validate against the catalog field descriptors and persist |
| `POST /api/better-voice-input/select` | `{ providerId, language }` | `ctx.speechToText.configure(patch)` |
| `POST /api/better-voice-input/prepare` | `{ providerId, modelDir?: string\|null, downloadSource? }` | persist `config.local[id].modelDir` when present, then `ctx.speechToText.prepare(id, { variant?, modelDir: string\|null, downloadSource? })` |
| `POST /api/better-voice-input/cancel-preparation` | `{ providerId }` | `ctx.speechToText.cancelPreparation(id)` |
| `POST /api/better-voice-input/transcribe?language=…` | raw `audio/wav` (≤ 8 MiB) | validate canonical WAV, `ctx.speechToText.transcribe`, `{ ok: true, text, audioSeconds, inferenceSeconds }` |
| `POST /api/better-voice-input/preferences` | partial preferences | validate with `sanitizePreferences` and persist |
| `POST /api/better-voice-input/stream/start` | `{ providerId?, language? }` | open a live streaming session for a streaming-capable provider → `{ ok:true, sessionId, sampleRate:16000, providerId }` |
| `POST /api/better-voice-input/stream/chunk?session=…` | raw `application/octet-stream` PCM16LE mono 16 kHz (≤ 1 MiB) | push one live audio chunk → `{ ok:true, partial, bytes }` |
| `POST /api/better-voice-input/stream/finish?session=…` | — | close the session and return the final transcript `{ ok:true, text, audioSeconds, inferenceSeconds }` |
| `POST /api/better-voice-input/stream/cancel?session=…` | — | abort and dispose the session (idempotent) |

Body limits: JSON mutations 64 KiB (`MAX_JSON_BODY_BYTES`), transcribe 8 MiB
(`MAX_TRANSCRIBE_BODY_BYTES`), audio then capped by `limits.maxAudioBytes` after the WAV header is
checked; streaming chunks are capped at 1 MiB each and the session total at
`limits.maxAudioBytes`. A `/stream/chunk` body must be `application/octet-stream`
(`unsupported-media-type`, 415), non-empty (`stream-chunk-empty`, 400), even-length PCM16
(`invalid-body`, 400) and within the caps (`body-too-large`, 413). Unknown or idle-expired
session ids answer `stream-unknown` (404); a fifth concurrent session answers `stream-limit`
(429); a provider without `bviStreaming` answers `streaming-unavailable` (409); a provider handle
that misbehaves during start answers `streaming-failed` (502). `/transcribe` also accepts the JSON
compatibility form `{ audioBase64, language?, providerId? }` for tests and non-browser callers.

Streaming sessions live in the service's `api` closure (never in the browser): at most four
concurrent sessions, 120 s idle TTL with a `.unref()`ed timer, one provider handle each; `finish`,
`cancel` and expiry dispose the handle, and the row's `ctx.effect` cleanup disposes every live
session when the plugin unloads. Session ids come from `crypto.randomUUID()`.

Success is HTTP 2xx with `{ ok: true, ... }`; failure is a non-2xx with
`{ ok: false, code, message }`, where the code is stable (`audio-*`, `provider-*`,
`invalid-*` (including `invalid-directory` for a malformed `modelDir`), `stream-*`,
`config-error`, `dependency-missing`, `unknown-provider`, `body-too-large`,
`unsupported-media-type`, `cancelled`, `internal`, …).

`GET /state` document (frozen; the settings page and the input component rely on it):

```json
{
  "ok": true,
  "dependency": { "speechToText": true },
  "providers": [{ "id": "bvi-cloud-openai", "name": "…", "location": "cloud",
                  "languages": ["auto", "zh"],
                  "preparation": { "phase": "ready" },
                  "streaming": true }],
  "selection": { "providerId": "bvi-cloud-openai", "language": "zh" },
  "config": { "bvi-cloud-openai": { "configured": true,
              "fields": { "apiKey": "sk-…4f2a", "baseURL": "…" } } },
  "cloud":   [{ "id": "bvi-cloud-openai", "name": { "zh": "…", "en": "…" },
                "languages": [], "env": [], "fields": [], "docs": "…", "configured": true,
                "streaming": false }],
  "local":   [{ "id": "bvi-local-sensevoice", "name": { "zh": "…", "en": "…" },
                "languages": [], "variants": [], "defaultVariant": "…", "variant": "…",
                "modelDir": "/absolute/model/directory",
                "downloadSources": [], "streaming": false,
                "install": { "phase": "unprepared" } }],
  "preferences": { "releaseAction": "insert", "holdDelayMs": 280, "cancelDistancePx": 72,
                   "hintDismissed": false, "composerHint": true, "streaming": true,
                   "shortcut": { "enabled": false, "code": "Space", "ctrl": true,
                                 "alt": false, "shift": true, "meta": false } },
  "limits": { "maxAudioBytes": 4194304, "maxDurationSeconds": 120 }
}
```

Local items carry `modelDir` only when a directory is saved; the field is omitted otherwise.

`providers[].preparation` is normalized for the browser: in-flight official phases
(`downloading`, `checking`, `loading`, `cancelling`) become `preparing` with an integer
`progress` 0–100 when the download totals are known; `phase: 'failed'` carries `error`; other
phases pass through (`ready`, `standby`, `waking`, `unprepared`, `cancelled`). `local[].install`
uses the same normalization for the local provider's official preparation state
(`{ phase: 'unprepared' }` while the row is not registered). Secrets only ever appear masked.

`lib/api.js` is the testable half: `createApi({ store, catalogs, getSpeech, env, logger, limits })`
returns `state`, `saveConfig`, `select`, `prepare`, `cancelPreparation`, `transcribe`,
`savePreferences`, `startStream`, `pushStream`, `finishStream`, `cancelStream` and `dispose`
(plus an optional `sessionIdleTimeoutMs` test seam, default 120 s); `toErrorPayload(error)` maps `ApiError` / `WavError` / `ProviderError` /
`ConfigError` / aborts to the HTTP status and envelope above. `lib/store.js` wraps the data root
in `read()`/`update()`.

### Client (`lib/client.js`)

A classic lazy-CJS module (`window.__ModuleLoader__.load({ id, factory })`, `require('react')`
only). `apply(ctx)` registers the zh/en dictionaries (`ctx.locale.register(NS, …)`), a
module-owned `<style data-plugin="@ds-hu/dsh-better-voice-input">` using theme tokens only, and the
bundle configuration page:

```js
ctx.slots.inject('plugins.bundle.config', () =>
  ctx.slots.register({ name: 'plugins.bundle.config', key: '@ds-hu/dsh-better-voice-input',
                       locale: 'better-voice-input' }, SettingsPage))
```

The owner passes `{ view: 'summary' | 'page' }` and no `form`, so the page draws its own form and
persists through the HTTP API above (`GET /state` once on open, then polls every 1.5 s while a
local model is preparing). Sections: dependency status, default provider/language, the
**master-detail** cloud and local lists (only the selected entry renders its card: write-only +
masked secrets, env fallback hint, docs link; variant, download/cancel/progress, estimate, and an
optional existing-model-directory field that posts `/prepare` with `modelDir`),
composer preferences (`releaseAction`, `holdDelayMs`, `cancelDistancePx`, `composerHint`,
`streaming`, first-run hint reset), the keyboard-shortcut recorder and a notes card. The summary
view shows the configured cloud/local counts.

## `@ds-hu/dsh-bvi-input` (client)

`lib/client.js` registers the hold-to-talk component into `conversation.input.overlay`
(id `bvi-input`). It talks only to the service API (`GET /api/better-voice-input/state`,
`POST /api/better-voice-input/prepare`, `POST /api/better-voice-input/cancel-preparation`,
`POST /api/better-voice-input/transcribe?language=…`). Gesture, overlay and audio rules:
`docs/ARCHITECTURE.md` §4.

## Streaming extension (v0.3, our providers only)

The official speech seam has no streaming API, so live transcripts use a **service-owned relay**
plus an optional extension object on our own registered providers. Nothing official is modified.

### `provider.bviStreaming` (cloud/local packages → service)

```js
provider.bviStreaming = {
  /**
   * @param {{ language?: string }} options - selected language, already validated by the caller.
   * @returns {Promise<{
   *   push(pcm: Uint8Array): Promise<{ partial: string }>,   // PCM16LE, mono, 16 kHz
   *   finish(): Promise<{ text: string, audioSeconds: number, inferenceSeconds: number }>,
   *   cancel(): Promise<void>,
   * }>}
   */
  async start(options) { … },
}
```

- Records omit `streaming` (or keep `false`) unless the family has a native incremental
  recognizer; absence means `false`. Only a provider whose catalog record declares
  `streaming: true` may implement the extension; the service marks those entries in `/state`
  (`providers[].streaming`) and refuses `/stream/start` for any other provider
  (`streaming-unavailable`, HTTP 409).
- v0.3 declares `streaming: true` for seven families: local X-ASR (sherpa `OnlineRecognizer`
  in the worker, §"Worker private protocol") and six cloud vendors with real websocket
  transports (ElevenLabs, Soniox, DashScope, OpenAI Realtime, Volcengine, Tencent, table
  below). The other eight cloud vendors and six local families stay batch-only.
- The service obtains the provider object with `ctx.speechToText.resolve({ audio: new
  Uint8Array(0), language, providerId })` and checks `provider.bviStreaming` at request time.
  The pinned provider lifetime is the session lifetime; `/stream/finish|cancel` release it.
- `partial` is the **cumulative** transcript so far (the browser replaces the live line). Empty
  strings are valid. `finish()` settles exactly once; `cancel()` is idempotent and must release
  the worker stream.
- `bviStreaming` is the only non-official property we add to a provider object; official
  consumers ignore it.

#### Cloud realtime implementation (`packages/cloud/lib/streaming/`)

The cloud row attaches `provider.bviStreaming = createCloudStreaming(descriptor, { readConfig,
env })` only when the joined descriptor has `streaming: true`; `packages/cloud/lib/catalog.js`
gives that descriptor a `streamingAdapter` (the vendor protocol module) and refuses to start if a
streaming record lacks one. The lifecycle lives in
`session.js`, the only `ws` import lives in `socket.js`, and each vendor file is a pure frame
codec:

```js
// packages/cloud/lib/streaming/<vendor>.js
export function createStreamSession({ settings, language, sampleRate, emit }) {
  return {
    url() …,                      // -> ws(s) URL; may read settings/credentials
    headers() …,                  // -> header-based auth only
    open() { emit.send(JSON.stringify(initialFrame)) },
    push(pcm) { emit.send(pcm) }, // PCM16LE mono 16 kHz, raw or base64 per vendor
    finish() { emit.send(commitFrame) },
    message(data) { … emit.partial(text) / emit.final(text) / emit.fail(error) },
    close?() { … assemble a final from buffered state on server close },
  }
}
```

- `emit.send(data: string | Uint8Array)` is installed before the protocol is constructed (lazy
  socket closure); it throws `ProviderError('network')` before the upgrade or after teardown.
- The shared session resolves credentials with `resolveProviderSettings` (same
  `missing-credential` error as batch, before any socket), validates the language against the
  catalog list, applies a 10 s HTTP-upgrade timeout, keeps a single terminal state and enforces
  a 15 s finish deadline; a timed-out/closed/failed live take rejects, and the input component
  falls back to `/transcribe` with the same recording, so live mode never loses a take.
- Vendor failures map onto the existing `ProviderError` codes (`http` with `status`, `timeout`,
  `network`, `parse`, `unsupported`) so `/stream/*` and `/transcribe` report the same shapes.

| vendor | realtime endpoint | auth | realtime model field (default) | client frames | final signal |
| --- | --- | --- | --- | --- | --- |
| `elevenlabs` | `wss://…/v1/speech-to-text/realtime` | `xi-api-key` | `streamModel` (`scribe_v3_live`) | JSON `input_audio_chunk` with base64 PCM; commit chunk on finish | `committed_transcript` |
| `soniox` | `wss://…/transcribe-websocket` | `Authorization: Bearer` | `streamModel` (`stt-rt-v6`) | config JSON, then binary PCM; `{type:'finalize'}` + empty frame on finish | token stream `finished: true` |
| `dashscope` | `wss://…/api-ws/v1/realtime` | Bearer + `OpenAI-Beta: realtime=v1` | `streamModel` (`qwen3-asr-flash-realtime`) | `session.update`, base64 appends, `session.finish` | `.text` previews; final on `session.finished` (accumulated `.completed`) |
| `openai` | `wss://…/v1/realtime?intent=transcription` | Bearer (blank key = none) | `streamModel` (`gpt-4o-mini-transcribe`) | `session.update`, base64 appends, `input_audio_buffer.commit` | transcription `.completed` |
| `volc` | `wss://…/api/v3/sauc/bigmodel_async` | `X-Api-Key` or `X-Api-App-Key`+`X-Api-Access-Key` | `streamResourceId` (`volc.seedasr.sauc.duration`) | gzip binary protocol: full client request, audio frames, last frame | server frame with `flags & 3 === 3`, `result.text` |
| `tencent` | `wss://…/asr/v2/{appid}?{signed query}` | HMAC-SHA1 signed URL | `engineType` (`16k_zh`) | binary PCM, then `{"type":"end"}` | `final: 1` / `result.slice_type` |

### Worker private protocol (`packages/local`, X-ASR only)

`sherpa-onnx-node`'s `OnlineRecognizer` provides incremental results. The worker child exposes
four authenticated loopback routes (bearer token, `127.0.0.1`, ephemeral port — same transport as
`/transcribe`):

| Method + path | Body | Answer |
| --- | --- | --- |
| `POST /stream/start?language=…` | — | `{ streamId }` (one live stream per worker) |
| `POST /stream/chunk?stream=…` | raw PCM16LE mono 16 kHz | `{ partial, bytes }` |
| `POST /stream/finish?stream=…` | — | `{ text, audioSeconds }` |
| `POST /stream/cancel?stream=…` | — | `{ ok: true }` |

The final decode uses the same drain protocol as the batch path (drain → two 480 ms silence
chunks → `inputFinished()` → drain) and the same `adapter.sanitize` text policy. Model
configuration literals are **unchanged** — streaming reuses the existing X-ASR
`OnlineRecognizer` config. The parent runtime exposes `startStream/pushStream/finishStream/
cancelStream` and measures `inferenceSeconds` on the parent side.

### Browser contract (`packages/input`)

- Trigger rules: the pointer hold only starts when the composer editor is **not** focused on a
  touch device and the virtual keyboard is closed (see ARCHITECTURE §4.2). The optional keyboard
  shortcut follows the `preferences.shortcut` object.
- Streaming path is selected per recording: `preferences.streaming === true` **and**
  `state.providers[selected].streaming === true` **and** `AudioWorklet` (or `ScriptProcessor`)
  capture is available. Otherwise the existing whole-WAV `MediaRecorder` path runs unchanged.
- Audio: Float32 frames → 16 kHz PCM16LE; a `POST /stream/chunk` runs every ~200 ms (no
  overlapping requests); overlay shows `partial` live above the waveform.
- Release: `POST /stream/finish` → final text → flight animation → `insertText`/`setDraft` as in
  the batch path (`send` action and the conflict fallbacks are shared). Slide-up cancel and
  Escape call `POST /stream/cancel` and insert nothing. If open/chunk fails mid-recording the
  relay is abandoned and the take is transcribed as one WAV from the buffered PCM at release
  (the overlay tells the user), so a relay fault never loses the recording.
- Keyboard shortcut: a configured `code`+modifier combination starts the same hold flow; keyup
  releases, Escape cancels. It only fires while the composer exists and focus is not inside a
  different input/textarea (so settings forms keep typing normally).
- The flight animation is DOM-only: a `.bvi-flight` clone of the final line is pinned over the
  overlay, transformed to the composer input's `getBoundingClientRect()` (~360 ms
  `cubic-bezier(.2,.8,.2,1)`, opacity/scale), then the real insertion happens. `prefers-reduced-
  motion` skips the animation.

### Settings page layout (v0.3)

The page is **container-width responsive, mobile-first**: one column, `container-type: inline-size`
on the root, and a single `@container (min-width: 560px)` refinement — never `@media` for the form
layout, because the host Plugins panel can be narrow inside a wide desktop viewport. Three
segmented tabs (服务 / 模型 / 交互) sit under a slim dependency status row; all three panels stay
mounted and are hidden with the `hidden` attribute so state survives tab switches and assistive
technology sees stable ids (`role="tablist"`, `aria-selected`, `aria-controls`, ArrowLeft/Right).

Cloud and local lists are **master-detail accordion rows** inside one inset hairline group: a
full-width row (name, secondary meta, streaming/configured chips, rotating chevron) and only the
selected entry expands its form in place (fields, env hint, docs, save; variant, estimate,
download/cancel/progress). Selecting a row is local component state; the first selection defaults
to the current `selection.providerId` (cloud) and the first installed local model (local); an empty
catalog shows a hint instead of a row. Touch targets are ≥ 40 px, inputs use 16 px text on mobile
to prevent iOS zoom, secret fields get an inline clear action, and the shortcut recorder renders as
a single `<kbd>` label. Motion is limited to short transitions and disabled by
`prefers-reduced-motion`. The summary view stays a flat two-line overview. No API change is needed
for this layout.

### OpenAI-compatible endpoints and optional credentials

`bvi-cloud-openai` is the OpenAI **and** OpenAI-compatible entry: `baseURL` and `model` are
editable and `apiKey` is optional, so a self-hosted gateway (for example an X-ASR model exposed
through an OpenAI-compatible `/v1/audio/transcriptions` server) works with an empty key. The
adapter omits the `Authorization` header when the key is empty. In `/state`, `configured` means
"every required field is filled" for vendors with required fields; a vendor with no required
field (OpenAI-compatible) is configured once any effective value exists, so a key-less
self-hosted setup is not reported as unconfigured. CI proves this end-to-end with
the `openai-compat-smoke` workflow: it downloads the pinned X-ASR model, serves it through a
local OpenAI-compatible endpoint, runs the real cloud adapter with `apiKey: ''`, and asserts the
transcript (and that no authorization header was sent).

## Testing seams

Every module is testable without native dependencies and without a host process:

- `core`: `node:test` with temporary data roots and fake `fetch` implementations; no native code.
- cloud adapters: `createCloudProvider` with a fake `fetchImpl` + `readConfig`/`env` fixtures;
  `test/cloud-adapters.test.mjs` imports the adapter modules and the shared data catalog.
- local catalog: data-only invariants (paths, byte counts, digests); no model download.
- service logic: `createApi` with an in-memory store, fake catalog arrays and a fake
  `ctx.speechToText` registry (`test/service-api.test.mjs`).
- service host: `apply(ctx, { dataRoot })` with a fake Cordis context whose
  `connection.fetch.register` records the routes; the tests drive the handlers with Fetch
  `Request`/`Response` objects (`test/service-host.test.mjs`).
- cloud realtime codecs: pure protocol modules instantiated with a captured `emit`
  (`test/support/cloud-stream-harness.mjs`), fake server frames, and no socket; the shared
  session lifecycle is driven with a fake transport that records `openSocket` options and lets a
  test push server frames; the `ws` seam itself is exercised against loopback servers
  (`test/cloud-stream-socket.test.mjs`), so no vendor account or external network is involved.
- browser entries: `test/client-harness.mjs` evaluates the classic script in a `vm` context,
  captures `window.__ModuleLoader__.load({ id, factory })`, calls `factory(require)` with a
  minimal React hook runtime, a fake document, fake timers and a fetch stub, and exposes the
  rendered tree plus the static contract (module id, required modules, dictionaries, styles,
  slot registration). The settings page and the input component are covered this way.
