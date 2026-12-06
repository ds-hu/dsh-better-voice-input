# Module contracts (v0.1)

Implementation contract between the five packages. Names are exact: the same identifiers are
imported across packages and asserted by tests. Plain ESM, JSDoc only.

## `@ds-hu/dsh-bvi-core` (library, host)

```js
// lib/index.js re-exports the modules below.
export { CONFIG_VERSION, defaultConfig, resolveDataRoot, readConfig, writeConfig, updateConfig,
         defaultPreferences, sanitizePreferences, maskSecret } from './config-store.js'
export { WavError, parseWav, validateWav, wavToFloat32, wavToPcm16, encodeWav, resampleLinear,
         MAX_WAV_BYTES } from './wav.js'
export { ProviderError, fetchJson, postJson, postMultipart, timeoutSignal } from './http.js'
export { createCloudProvider, readProviderSettings } from './cloud-provider.js'
export { CLOUD_CATALOG } from './catalog/cloud.js'
export { LOCAL_MODELS } from './catalog/local.js'
```

### config-store.js

- `defaultConfig()` → `{ version: 1, providers: {}, local: {}, preferences: {...} }`.
- `resolveDataRoot(config)` → `config?.dataRoot` or `<os.homedir()>/.dsh/better-voice-input`.
- `readConfig(dataRoot)` → parsed config deep-merged over defaults; a missing file is the
  default config; a corrupt file throws `ConfigError` (never silently rewrites).
- `updateConfig(dataRoot, mutate)` → serialize read-modify-write within the process, write
  atomically (`.config.json.<pid>.<rand>.tmp` + `rename`, file `0600`, dir `0700`) and return
  the next config. `mutate` receives a structured clone and may be async.
- `defaultPreferences()` → `{ releaseAction: 'insert', holdDelayMs: 280, cancelDistancePx: 72,
  hintDismissed: false }`.
- `sanitizePreferences(patch, base)` → validated next preferences:
  `releaseAction ∈ {'insert','send'}`, `holdDelayMs ∈ [150, 1000]`, `cancelDistancePx ∈ [40, 200]`,
  `hintDismissed: boolean`; unknown keys are ignored, invalid values throw `ConfigError`.
- `maskSecret(value)` → `'sk-…4f2a'` style (empty → `''`); never returns the full value.

### wav.js

Canonical intake is a 16 kHz mono PCM16 WAV written by the browser.

- `validateWav(bytes, { maxAudioBytes, maxDurationSeconds })` → `{ sampleRate, channels,
  bitsPerSample, durationSeconds, dataBytes }`; throws `WavError(code, message)` with
  `code ∈ {'too-large','not-wav','unsupported-format','empty','too-long'}`.
- `parseWav(bytes)` / `wavToPcm16(bytes)` / `wavToFloat32(bytes)` / `encodeWav(samples, sampleRate)`
  / `resampleLinear(samples, fromRate, toRate)` — pure, no Node built-ins beyond typed arrays.
- `MAX_WAV_BYTES = 4 * 1024 * 1024` (official default; the service may lower it).

### http.js

- `ProviderError extends Error` with `code` (`'missing-credential' | 'http' | 'timeout' |
  'network' | 'parse' | 'unsupported'`) and optional `status`.
- `fetchJson(url, init, { timeoutMs = 30_000, fetchImpl = fetch })` → `{ status, headers, body,
  text }`; never throws on HTTP status, throws `ProviderError('network'|'timeout')` otherwise.
- `postJson` / `postMultipart(url, fields, fileField, file, init)` wrappers.
- `timeoutSignal(signal, ms)` → `AbortSignal` merged with the caller's signal.

### cloud-provider.js

`createCloudProvider(descriptor, { readConfig, env, fetchImpl })` builds the official provider
object from a **runtime descriptor** (metadata + one of `buildRequest`/`parseResponse` or
`execute`, assembled by `packages/cloud`, never by `core`):

```js
{
  info: descriptor.info,             // { id, name, location, languages, setupEstimate? }
  async transcribe({ audio, language }, signal) {
    const config = await readConfig()
    const { settings, missing } = readProviderSettings(config, descriptor, env)
    // missing required field -> ProviderError('missing-credential', 'missing: apiKey')
    if (descriptor.execute) return await descriptor.execute({ settings, wav: audio, language, signal, fetchImpl })
    const request = await descriptor.buildRequest({ settings, wav: audio, language })
    const response = await fetchJson(request.url, { ...request.init, signal }, { fetchImpl })
    return descriptor.parseResponse(response)            // { text, audioSeconds?, inferenceSeconds? }
  },
}
```

- `readProviderSettings(config, descriptor, env)` is a pure core helper: merges descriptor field
  defaults, `config.providers[descriptor.id]`, then `env[field.env]`; returns
  `{ settings, missing }` where `missing` lists required keys that no source provides.
- `createCloudProvider` fills `audioSeconds` from the WAV header when the adapter omits it and
  maps non-provider failures to `ProviderError('network'|'timeout'|'parse'|'unsupported')`.
- `execute` exists for the one multi-step vendor (Soniox upload → create → poll → transcript):
  it receives `signal` and `fetchImpl`, and owns best-effort cleanup of remote resources.
  The 13 single-request vendors use `buildRequest` + `parseResponse` only.

### catalog/cloud.js (metadata, owned by `packages/cloud`)

`CLOUD_CATALOG` exports **data only** — the single source of provider identity, settings form,
languages and docs. `core` must not import `packages/cloud` (one-way dependency), and published
tarballs cannot resolve sibling workspace paths, so request/response code stays in the cloud
package and is attached to these records there:

```js
{
  id: 'bvi-cloud-openai', vendor: 'openai',
  name: { zh: 'OpenAI 语音识别', en: 'OpenAI speech recognition' },
  location: 'cloud',
  languages: ['auto', 'zh', 'en', ...],
  docs: 'https://platform.openai.com/docs/guides/speech-to-text',
  env: ['OPENAI_API_KEY'],
  fields: [
    { key: 'apiKey', type: 'secret', required: true, label: { zh: 'API Key', en: 'API key' }, env: 'OPENAI_API_KEY' },
    { key: 'baseURL', type: 'url', default: 'https://api.openai.com/v1', label: {...} },
    { key: 'model', type: 'text', default: 'gpt-4o-transcribe', label: {...} },
  ],
  info: { id, name, location, languages },   // name is the zh display name
}
```

`packages/cloud/lib/catalog.js` must export `createCloudDescriptors()` (or equivalent) that joins
each catalog record with its adapter and returns the runtime descriptors consumed by
`createCloudProvider`. The service renders the settings form from the metadata records only.

### catalog/local.js (owned by `packages/local`)

`LOCAL_MODELS` describes the seven model families:

```js
{
  id: 'bvi-local-sensevoice', family: 'sensevoice',
  name: { zh, en },
  languages: ['auto', 'zh', 'en', 'ja', 'ko', 'yue'],
  docs: 'https://...',
  variants: [{ id, label: { zh, en }, bytes, files: [{ name, bytes, sha256, url, mirrorURL? }] }],
  defaultVariant: 'small-int8',
  runtime: { kind: 'offline' | 'online' },
  setupEstimate: { recommendedDiskBytes, expectedMemoryBytes, minimumMinutes, maximumMinutes },
}
```

The file is **data only** (no functions, no Node APIs): `packages/local` builds the sherpa-onnx
`OfflineRecognizer`/`OnlineRecognizer` configuration literals from it inside its worker adapters.
As with `catalog/cloud.js`, the module physically lives in `core` (so the service can render the
settings page without depending on the local package) and is owned by `packages/local`; the
release workflow publishes every package at the same version, so catalog edits ship in the same
release as their adapters.

## `@ds-hu/dsh-bvi-service` (host + client)

### Host (`lib/index.js`)

`inject = ['webServer']`; the speech registry is optional (`ctx.get('speechToText')` or a scoped
`ctx.inject`). Registers one prefix route with `ctx.webServer.register({ kind: 'prefix',
path: '/better-voice-input/api', handler })` and removes it on dispose. HTTP contract: see
`docs/ARCHITECTURE.md` §3.5. State response shape (frozen; the client and tests rely on it):

```json
{
  "ok": true,
  "dependency": { "speechToText": true },
  "providers": [{ "id": "bvi-cloud-openai", "name": "…", "location": "cloud", "languages": [],
                  "preparation": { "phase": "ready", "progress": 100 } }],
  "selection": { "providerId": "sensevoice-local", "language": "auto" },
  "config": { "bvi-cloud-openai": { "configured": true, "fields": { "apiKey": "sk-…4f2a", "baseURL": "…" } } },
  "cloud":   [{ "id": "bvi-cloud-openai", "name": {"zh":"…","en":"…"}, "languages": [], "env": [], "fields": [], "docs": "…", "configured": true }],
  "local":   [{ "id": "bvi-local-sensevoice", "name": {}, "languages": [], "variants": [], "defaultVariant": "…", "install": {"phase": "unprepared"} }],
  "preferences": { "releaseAction": "insert", "holdDelayMs": 280, "cancelDistancePx": 72,
                   "hintDismissed": false, "composerHint": true },
  "limits": { "maxAudioBytes": 4194304, "maxDurationSeconds": 120 }
}
```

`local[].install` is the official `preparation` state for that provider from
`speechToText.snapshot()` (`null`/`unprepared` when unavailable).

### Client (`lib/client.js`)

Registers `plugins.bundle.config` (keyed by `@ds-hu/dsh-better-voice-input`) with the settings
page. Polls `GET /state`; mutations as in §3.5. No Harness client imports; local controls only.

## `@ds-hu/dsh-bvi-input` (client)

`lib/client.js` registers the hold-to-talk component into `conversation.input.overlay`
(id `bvi-input`). It talks only to the service HTTP API (`/better-voice-input/api/state` and
`/transcribe`). Gesture, overlay and audio rules: `docs/ARCHITECTURE.md` §4.

## Testing seams

Every module is testable without native dependencies:

- cloud adapters: `createCloudProvider` with a fake `fetchImpl` + `readSettings`.
- local catalog/config builders: pure `runtime.configure(paths)` objects; no native load.
- service: `createApi({ store, speech, logger })` handler invoked with fake `IncomingMessage`
  objects and a `res.writeHead/res.end` capture.
- client modules: loaded by `test/client-harness.mjs`, a `vm` context that captures
  `window.__ModuleLoader__.load({ id, factory })`, calls `factory(require)` with React stubs,
  and returns the plugin object plus any exported test hooks.
