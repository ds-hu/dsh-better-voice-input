# Architecture — better voice input for DSH

Status: design of record for v0.3. Everything here is plain ESM JavaScript, no build step.

## 1. Product

The official experimental voice input bundle (`@deepseek-ai/dsh-experimental-voice-input-bundle`,
v0.2.2-rc.5) exposes one speech-to-text provider ("SenseVoice 本地识别") and one recorder UI.
This bundle extends exactly those two seams:

1. **组件一 · 更多语音识别模型** — 21 providers registered into the official
   `ctx.speechToText` registry: 14 cloud APIs plus 7 local sherpa-onnx models. The list follows
   `BryceWG/BiBi-Keyboard` ("说点啥"); only its model/provider list is used as a reference, its
   Android implementation and UI are not copied.
2. **组件二 · 更好的语音输入** — a DeepSeek-App-style hold-to-talk composer: long-press the
   input box (one pointer-based hold detection for mouse, touch and pen), a full-screen
   recording overlay, slide up to cancel, release to transcribe and insert (default) or send.

The bundle **depends on** the official bundle. It never inserts the official rows: a second
`speech-to-text` row would create a second `ctx.speechToText` service instance and fail. Our
settings page says so explicitly when the service is missing.

## 2. Components (one switch each in the Plugins panel)

| Row id | Package | Kind | Responsibility |
| --- | --- | --- | --- |
| `bvi-service` | `@ds-hu/dsh-bvi-service` | host + client | Config store, same-origin HTTP API (catalog, selection, preparation, transcription, preferences), the bundle's own settings page in Plugins |
| `bvi-cloud` | `@ds-hu/dsh-bvi-cloud` | host | 14 cloud providers on `ctx.speechToText` |
| `bvi-local` | `@ds-hu/dsh-bvi-local` | host | 7 sherpa-onnx providers with managed model download + worker process |
| `bvi-input` | `@ds-hu/dsh-bvi-input` | client (+ no-op host) | Long-press gesture, full-screen overlay, audio capture, transcript insertion |

`@ds-hu/dsh-bvi-core` is a library dependency of `service`, `cloud` and `local` (never a row):
domain catalogs, config store primitives, WAV utilities, request builders.

Dependency direction: `bundle -> {service, cloud, local, input}`, `{service, cloud, local} -> core`.
`input` talks to `service` over the same-origin HTTP API, so it does not depend on the official
client UI being enabled.

The two model catalogs ship as **data-only** modules inside core (`core/lib/catalog/cloud.js` and
`core/lib/catalog/local.js`): the service renders its settings page from that metadata without
depending on either row package, while the request code (cloud adapters) and recognizer
configuration (local worker adapters) stay in their owning packages. All packages are released at
one version, so catalog edits and their adapters ship together.

## 3. Host design

### 3.1 Speech provider contract (official seam)

Each provider implements the official interface, unchanged:

```js
{
  info: { id, name, location: 'cloud' | 'host-local', languages: [...], setupEstimate?, downloadSources? },
  preparation?: { snapshot(), subscribe(fn), prepare(options), cancel() },  // local models only
  transcribe({ audio: Uint8Array, language }, signal) -> { text, audioSeconds, inferenceSeconds },
}
```

`ctx.speechToText.register(provider)` is called inside `apply()` and cleaned up by `ctx.effect`.
Provider rows inject `speechToText`; while absent the row stays inactive (not failed), and the
settings page reports the missing official dependency.

### 3.2 Config store (`core`)

- Location: `<dataRoot>/config.json` (`dataRoot` comes from the row config, default
  `$DSH_HOME/better-voice-input`). Directory `0700`, file `0600`, atomic write
  (`.tmp` + `rename`), JSON schema version field.
- Shape:

```json
{
  "version": 1,
  "providers": {
    "bvi-cloud-openai": { "apiKey": "...", "baseURL": "https://api.openai.com/v1", "model": "gpt-4o-transcribe" }
  },
  "local": { "bvi-local-funasr-nano": { "variant": "nano-int8" },
             "bvi-local-x-asr": { "variant": "x-asr-480ms", "modelDir": "/absolute/model/directory" } },
  "preferences": { "releaseAction": "insert", "holdDelayMs": 280, "cancelDistancePx": 72, "hintDismissed": false }
}
```

- Providers read their own entry at transcription time (`readConfig()`); env fallback names are
  part of each provider descriptor (e.g. `OPENAI_API_KEY`). Config changes apply to the next
  recording without a plugin restart. `local[id].modelDir` is written/cleared only by
  `POST /prepare`; it is cleared when the effective variant changes and never read as a download
  source by the managed installer.
- Seconds never leak: `GET /state` returns masked keys (`sk-…4f2a`) only; updates accept a new
  value or `{ "clear": true }`.

### 3.3 Cloud providers (`cloud`)

- One provider per vendor, id `bvi-cloud-<vendor>`, `location: 'cloud'`.
- A vendor descriptor in `core` (id, names, languages, default endpoint/model, credential fields,
  env names, docs URL) is the single source for both the provider implementation and the
  settings page.
- Audio: recordings arrive as canonical 16 kHz mono PCM16 WAV. The WAV -> PCM conversion and
  provider-specific container/base64 handling live in the request builder of each adapter.
  Providers that need a different container get an adapter-specific conversion path documented
  in `docs/research/cloud-providers.md`.
- Credentials are optional per field: `bvi-cloud-openai` doubles as the OpenAI-compatible
  self-hosted entry (editable `baseURL`/`model`, empty `apiKey` → no `Authorization` header), so a
  local X-ASR gateway exposed as an OpenAI `/v1/audio/transcriptions` server can be selected
  directly.
- Failures throw `Error` messages that the service relays to the UI (no secrets, bounded length).
- Realtime (v0.3): six vendors also expose a live websocket channel through the optional
  `provider.bviStreaming` extension — ElevenLabs, Soniox, DashScope, OpenAI Realtime,
  Volcengine and Tencent. `lib/catalog.js` joins each `streaming: true` record with its protocol
  module; `lib/streaming/session.js` owns the vendor-neutral lifecycle (credential resolution,
  language check, `ws` handshake with a 10 s timeout, cumulative partials, one terminal state,
  15 s finish deadline), `lib/streaming/socket.js` is the only `ws` import, and each vendor file
  is a pure frame codec (`url/headers/open/push/finish/message/close`) that sends and parses its
  own protocol through the session's `emit.send`/`emit.partial`/`emit.final`/`emit.fail`
  callbacks. A failed live take is not fatal: the input component retranscribes the same
  recording through the batch path, so `streaming: true` never means "live text or nothing".
  Protocol table and settings fields: `docs/CONTRACTS.md`; wire details:
  `docs/research/cloud-providers.md` §0.2 and each vendor section.

### 3.4 Local providers (`local`)

- One provider per model family (id `bvi-local-<family>`), `location: 'host-local'`;
  `preparation.snapshot()/subscribe()` drive the download UI through the official shape
  (`phase: unprepared | downloading | checking | loading | ready | standby | failed | ...`).
- Model catalog in `core`: per family the variants, file list (name/bytes/sha256), pinned
  upstream URLs (HuggingFace revision URLs), language set, setup estimate, and a
  `downloadSources` origin list (`https://huggingface.co`, `https://hf-mirror.com`).
- Download: streaming fetch -> sha256 -> atomic rename, cancelled through `AbortSignal`,
  progress throttled; verified files are reused.
- Existing directory (v0.4): `prepare({ modelDir })` adopts an absolute model directory that
  already holds the variant files. `provision/import.js` verifies the pinned size and SHA-256 of
  every file **in place**, installs only the shared VAD asset into the plugin data root when the
  family needs one, and the worker starts on that external `variantDir`. Nothing is copied,
  created, modified or deleted under the imported directory; a failed verification publishes the
  official `failed` phase with a path-specific message and the saved directory stays in the config
  for correction. Switching variant or falling back to the managed download stops the old worker
  first.
- Inference runs in a **child process** (`packages/local/lib/worker/entry.js`, one per family
  variant), which loads `sherpa-onnx-node`, owns that family's recognizer configuration
  (`worker/adapters.js`) and speaks a private loopback HTTP protocol (ephemeral port bound to
  `127.0.0.1`, a per-worker 64-hex bearer token passed through the child environment, JSON
  envelopes) like the official SenseVoice provider. `worker/runtime.js` in the parent owns the
  handshake, a serial decode queue, inference/idle timeouts, crash restart and termination on
  plugin unload or variant switch. Switching variants or model sources stops the old worker before
  starting the new one; only the selected family is resident at a time.
- Streaming (v0.2): X-ASR's `OnlineRecognizer` is also served incrementally. The worker gains
  four authenticated loopback routes (`/stream/start|chunk|finish|cancel`, PCM16LE 16 kHz);
  `worker/runtime.js` forwards them and `provider.js` exposes the optional `bviStreaming`
  extension described in `docs/CONTRACTS.md`. The recognizer configuration is unchanged — the
  streaming path reuses the exact X-ASR config. Other families stay batch-only.
- VAD: the shared Silero VAD asset is downloaded alongside the model and used to cut long
  recordings into 15–24 s segments for the families that truncate long inputs (FunASR Nano,
  Qwen3-ASR); the others decode the whole utterance. Exact per-family configuration, language
  mapping and streaming tail protocol: `docs/research/local-models.md`.
- Provisioning: `lib/provision/{download,archive,install,import}.js` implement source fallback,
  `.part` files, streaming SHA-256, atomic renames, zip extraction (no new dependency) with a
  path-traversal whitelist, per-variant install state and in-place verification of an existing
  model directory. Model data lives in `core/lib/catalog/local.js`.

### 3.5 Service HTTP API (`service`)

Registered as eleven exact Fetch routes through `ctx.connection.fetch.register({ path, methods,
requestBody: 'buffered', fetch })` (`inject = ['connection']`), each under
`/api/better-voice-input/`. The connection layer owns the Host/Origin fence and browser
authentication (owner Peer only), so the handlers carry no hand-written same-origin check; the
WAV body is still capped before decoding. Success is HTTP 2xx with `{ ok: true, ... }`; failure is
a 4xx/5xx with `{ ok: false, code, message }`.

| Method + path | Purpose |
| --- | --- |
| `GET /state` | provider views from `ctx.speechToText.snapshot()`, masked config, cloud metadata, local install state, preferences, limits, dependency status |
| `POST /config` | `{ providerId, values }` — validate against the field descriptor and persist |
| `POST /select` | `{ providerId, language }` — `ctx.speechToText.configure(patch)` |
| `POST /prepare` | `{ providerId, downloadSource? }` — `ctx.speechToText.prepare(...)` |
| `POST /cancel-preparation` | `{ providerId }` |
| `POST /transcribe?language=auto` | raw `audio/wav` body (≤ `limits.maxAudioBytes`) — canonical WAV validation then `ctx.speechToText.transcribe`, returns `{ ok: true, text, audioSeconds, inferenceSeconds }` |
| `POST /preferences` | partial preferences (`releaseAction`, `holdDelayMs`, `cancelDistancePx`, `hintDismissed`, `composerHint`, `streaming`, `shortcut`) |
| `POST /stream/start` | `{ providerId?, language? }` — open a live session for a `streaming` provider |
| `POST /stream/chunk?session=…` | raw PCM16LE mono 16 kHz, ≤ 1 MiB — `{ partial }` |
| `POST /stream/finish?session=…` | final `{ text, audioSeconds, inferenceSeconds }` |
| `POST /stream/cancel?session=…` | abort + dispose |

Streaming sessions are held in memory by the `api` closure (max four, 120 s idle TTL, disposed
on row unload), so no browser state outlives a recording and no Host file is written. A JSON
`{ audioBase64 }` body is also accepted on `/transcribe` for tests and as a fallback
carrier; base64 is decoded and validated the same way. `GET /state` is polled by the settings page
(1.5 s) while a preparation is running and once on open. It is cheap: in-memory snapshot + one
small file read.

### 3.6 Settings page (`service` client half)

Registered into `plugins.bundle.config` keyed by `@ds-hu/dsh-better-voice-input`, following the
official `VoicePreparation` page pattern. Sections:

1. **依赖状态** — official speech-to-text service present? selected provider + language.
2. **云端服务** — master-detail: a compact provider list (name + configured badge) plus the
   detail card of the **selected** provider only (API key write-only + masked, base URL, model,
   vendor fields, env hint, docs link, save). Nothing is flattened all at once, so a phone only
   scrolls through the list it is choosing from.
3. **本地模型** — same master-detail pattern: model list (name, variant, install state) and a
   detail pane with variant selector, download / cancel / retry, progress, languages,
   disk/memory estimate, and an optional existing-model-directory field that verifies and reuses
   an on-disk model in place (v0.4).
4. **交互** — release action (insert draft / send, default insert), hold delay, slide-up cancel
   distance, composer placeholder hint (`composerHint`, default on: “发消息或按住说话”), live
   streaming display toggle (`streaming`, default on), first-run hint reset.
5. **快捷键** — enable/disable, record a long-press combination, show its label (e.g.
   `Ctrl+Shift+Space`); validation rejects bare letters/space.
6. **说明** — audio destination per provider (cloud upload vs local), dependency on the
   official plugin, where data is written.

Only theme tokens (`--dsw-*`) are used; controls are written locally (no Harness client imports).

## 4. Browser design — hold to talk (`input` client half)

### 4.1 Registration

`lib/client.js` is a lazy-CJS module. Inside `apply(ctx)`, after `ctx.inject(['slots','locale'])`:

- register locale dictionaries (zh/en) via `ctx.locale.register(NS, ...)`;
- `ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({ name: 'conversation.input.overlay', id: 'bvi-input', locale: NS }, VoiceGesture))`.

`conversation.input.overlay` is a session-scoped list slot rendered inside the composer card, so
the component receives `inputActions` (captureInsertion/insertText/setDraft/submit) and renders a
zero-size anchor. The overlay itself portals to `document.body` (fixed overlay; sanctioned by the
slot contract). The slot id is stable, so re-registration on graph updates is idempotent.

### 4.2 Gesture detection (unified desktop + touch)

- A capture-phase `pointerdown` on the composer card (`[data-composer-card]`) starts a hold
  candidate. Pointer events cover mouse, touch and pen with one code path.
- Start conditions: primary button only; not inside an interactive control (`button`, `a`,
  `input`, `select`, `[role=button]`, `[contenteditable=false]`); composer editable and not
  disabled; no active session; not while a transcript is being inserted.
- **Focused-editor guard (v0.2)**: on touch/pen the hold never starts when the composer editor
  has focus or the virtual keyboard is open (`visualViewport` height materially shorter than
  `innerHeight`). The keyboard would otherwise be pushed away mid-gesture, moving the overlay
  and losing the user's cursor. Desktop mouse users keep the gesture while the editor is focused
  (no software keyboard). A first tap focuses the editor as usual; the user dismisses the
  keyboard (tap outside / back) and then holds to speak.
- Hold window: default 280 ms (`preferences.holdDelayMs`), movement <= 8 px, pointer not
  released/cancelled, window not blurred.
- On hold commit: suppress `contextmenu`/`selectstart`, clear the text selection, add a
  `user-select: none` / `touch-action: none` class to the editor for the session, start the
  microphone pipeline, show the overlay.
- While recording: `pointermove` drives the slide-up distance; release -> finish, slide-up past
  `cancelDistancePx` -> cancel state (with hysteresis: re-arm below 60 %), `pointercancel`,
  Escape, window blur and tab hide cancel. Page scroll is prevented during the session.
- Desktop and mobile share this exact state machine; the only platform-specific inputs are the
  pointer events themselves and optional `navigator.vibrate(10)`.
- **Keyboard shortcut (v0.2)**: `preferences.shortcut` (e.g. hold `Ctrl+Shift+Space`) starts the
  same hold flow from a `keydown` (`event.code` + modifiers, no repeat) and releases on `keyup`;
  Escape cancels. It only fires while a composer exists and the active element is the composer,
  its card or `document.body` — settings inputs and other forms keep typing normally. The
  shortcut hold duration is the same `holdDelayMs`. Because the pipeline is shared, insert/send,
  cancel, streaming and toasts behave identically for pointer and keyboard triggers.

### 4.3 Overlay states (DeepSeek App replication)

Full-screen (100dvh, safe-area aware), portal to body:

| State | Background | Status text | Visual |
| --- | --- | --- | --- |
| preparing | blue gradient | `正在准备麦克风…` | dim waveform placeholder |
| recording | deep navy -> electric blue gradient | `松手插入，上滑取消` (or `松手发送，…`) | live waveform bars |
| cancel-armed | deep maroon -> red gradient | `松手取消` | waveform bars in red |
| transcribing | last gradient | `正在识别…` | soft pulsing dots |
| streaming | recording gradient | `松手插入，上滑取消` | live cumulative transcript above the waveform, updating as chunks arrive |
| settling | recording gradient fading | — | final line cloned into a `.bvi-flight` element and flown to the composer input (~360 ms), then inserted |
| error | last gradient | failure sentence | dismiss on tap/release |

Motion: 160 ms fade in, 200 ms gradient crossfade, waveform driven by a 60 fps meter from the
audio worklet. Typography: system UI for chrome, a serif stack for the status line to match the
reference; text is centered around 38 % of the viewport height, waveform band around 62 %.

### 4.4 Audio pipeline

- `getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true,
  autoGainControl: true } })`; AudioContext kept alive (unlocked from the initial pointer gesture
  so iOS/desktop autoplay policies are satisfied), AudioWorklet (inline blob module) captures
  Float32 frames and posts RMS/peak meter values at ~30 Hz.
- Two capture modes share one microphone: **batch** keeps `MediaRecorder` and produces the
  canonical WAV at release; **streaming** (v0.3, selected provider declares `streaming` — local
  X-ASR or one of the six cloud realtime vendors) taps the AudioWorklet Float32 frames,
  downsamples to 16 kHz, chunks every ~200 ms and POSTs them to `/stream/chunk`. If
  `AudioWorklet` is unavailable, or `/stream/start` fails, the recording transparently falls
  back to batch. The waveform meter works in both modes.
- Stop: disconnect tracks, resample to 16 kHz linear interpolation, encode canonical mono PCM16
  WAV (44-byte header), enforce `limits.maxAudioBytes`/`maxDurationSeconds`.
- The recording limit auto-finishes the take instead of dropping it.
- Permission errors and pipeline failures close the overlay and show a localized inline notice
  above the composer; one sentence, no modal.

### 4.5 Result handling

- Streaming: `finish` returns the final transcript; a DOM flight clone animates the last live
  line into the composer, then the normal insertion runs (reduced-motion skips the animation).
  Slide-up cancel or Escape calls `/stream/cancel` and inserts nothing. If the live session
  fails or times out (handshake, vendor error, 15 s finish deadline), the same recording is
  retranscribed through `/transcribe` and inserted normally; the user sees live text only when
  the channel actually works.
- `insert` (default): `inputActions.insertText(text, inputActions.captureInsertion())`; if the
  draft moved concurrently, fall back to `setDraft(current + text)`; empty/whitespace -> notice.
- `send`: insert with the same guards, then `inputActions.submit()` on the next microtask.
- Cancel: abort fetch + stop capture, no text.
- While a take is running, a second long-press is ignored.

## 5. Data, privacy, security

- Audio leaves the host only if the selected provider is a cloud provider, sent by that
  provider's own request; local models keep audio in the worker process. The settings page states
  this per provider (`location`).
- API keys live in `<dataRoot>/config.json` (0600) and are never returned unmasked; environment
  fallbacks are read-only.
- The HTTP API is same-origin only, validates content type/length, caps base64 audio to the
  provider-neutral WAV limit, and does not accept provider selection outside the registry.
- No model-facing tools, no session events, no changes to the user's profile outside
  `ctx.speechToText.configure()` (the documented seam for selection).

## 6. Testing and release

- `npm test` runs `node --test`: core store/WAV/HTTP/provider-factory invariants, per-provider
  request/response adapters against a local mock HTTP server, service API/host against a fake
  `speechToText` service, local catalog/provision/worker protocol, in-place model-directory
  verification/source switching and recognizer-config builders (no native load), both browser
  entries loaded in a `vm` harness (factory contract, placement,
  gesture state machine, WAV encoder, preference handling), streaming session relays and the
  optional-credential path, the six cloud realtime frame codecs against the shared session
  harness (no network: fake socket + fake protocol), and one cross-component test that holds the
  21-provider and release/documentation contracts together.
- `npm run lint` is part of `npm run check`; CI (`.github/workflows/ci.yml`) is the only place
  these run, on Node 20 and 22.
- `.github/workflows/release.yml` publishes core -> service/cloud/local/input -> bundle on a `v*`
  tag, then creates the GitHub release.
- Optional `workflow_dispatch` smoke workflows: `local-models-smoke.yml` downloads a pinned model
  (or every family, one dispatch at a time) and runs one real transcription;
  `openai-compat-smoke.yml` downloads the pinned X-ASR model, serves it through a local
  OpenAI-compatible `/v1/audio/transcriptions` endpoint, drives the real `bvi-cloud-openai`
  adapter with an **empty API key**, and asserts the transcript plus the absence of an
  authorization header. Neither runs on PRs. Evidence is recorded in `docs/VERIFICATION.md`.

## 7. Non-goals for v0.3

- Realtime channels for vendors without a documented public websocket (the other eight cloud
  entries) — they stay batch-only; `streaming` is a per-record catalog fact, not a universal mode.
- Selecting a browser microphone device (system default only).
- Downloading models in the browser; all model I/O stays on the host.
- Replacing the official recording component (both can coexist; keep the official bundle's
  `ui-voice-input` row on when you want its microphone picker and setup dialog).
