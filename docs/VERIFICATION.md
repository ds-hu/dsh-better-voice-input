# Verification record

This project never runs builds, tests, linters or browsers on a development laptop. CI is the
only verifier; this file records what the gates actually proved for the release, with links to the
workflow runs. The repository is public, so every link is reproducible.

## Quality gate

`.github/workflows/ci.yml` runs `npm ci && npm run check` (eslint + `node --test`) on Node 20 and
Node 22, then verifies the exact file list each package would publish
(`scripts/verify-packages.mjs`). The release workflow repeats the gate on the tagged tree before
publishing.

- Latest green run on `main`: see the [CI runs](https://github.com/ds-hu/dsh-better-voice-input/actions/workflows/ci.yml).
- v0.3.0 pre-merge run on the feature branch:
  [47636376413](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47636376413) —
  406 tests on Node 20 and 22 (eslint clean, every package tarball verified at 0.3.0).
- v0.4.0 pre-merge run on the feature branch:
  [47644994498](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47644994498) —
  430 tests on Node 20 and 22 (eslint clean, every package tarball verified at 0.4.0). The 24 new
  tests cover in-place directory verification, provider source switching and streaming,
  `/prepare` persistence/forwarding and the settings-card controls.
- Test suites: core config store / WAV / HTTP / cloud provider factory, 14 cloud wire-format
  adapters against recorded responses, six cloud realtime frame codecs plus the shared session
  lifecycle (fake transport) and the `ws` seam against loopback servers, service API, streaming
  session relay and host routes against a fake speech registry, local catalog / downloads / zip
  extraction / provider preparation / worker protocol (including the X-ASR `/stream/*` relay),
  both browser entries in a `vm` React harness (gesture state machine, virtual-keyboard guard,
  keyboard shortcut, live streaming client, fly-to-composer animation degradation, tabbed
  mobile settings page including the existing-directory controls), the in-place model-directory
  verification and source switching in the local provider, and the `/prepare` persistence and
  forwarding in the service API, plus a cross-component test that holds the 21-provider,
  seven-streaming-family, release-order and documentation contracts together.

## Cloud realtime streaming (v0.3)

No vendor account is part of this repository, so CI cannot open a real vendor websocket. The
realtime channels are verified in two layers instead:

1. **Protocol codecs** (`test/cloud-stream-elevenlabs|soniox|dashscope|openai|volc|tencent.test.mjs`)
   instantiate each vendor module with a captured `emit`, assert the exact URL/auth/query strings,
   handshake frame bytes (including Volcengine's gzip binary framing), audio encodings
   (base64/binary/resampled 24 kHz), server-frame parsing (partials, finals, error mapping) and the
   exact commit/finalize frames.
2. **Lifecycle and transport** (`test/cloud-streaming.test.mjs`, `test/cloud-stream-socket.test.mjs`)
   drive the shared session with a fake transport (credentials, language checks, handshake failure,
   early close, cancel, finish deadline, late sends) and the `ws` seam against loopback servers
   (text/binary frames, 401 upgrade, handshake timeout, one close callback).

A live manual check per vendor is still the acceptance test. With a real key configured in
**Plugins → 更好的语音输入 → 设置 → 服务**, hold the composer and confirm:

| Vendor | What to check |
| --- | --- |
| ElevenLabs | live draft appears while speaking; release inserts the committed transcript; wrong key shows an error and the take is still retranscribed via batch |
| Soniox | live draft + final agree; a custom `baseURL` proxy reaches `<proxy>/transcribe-websocket` |
| DashScope | `qwen3-asr-flash-realtime` streaming model; preview keeps earlier utterances across pauses |
| OpenAI Realtime | official host uses 24 kHz internally (no config needed); a keyless compatible gateway also streams or falls back cleanly |
| Volcengine | `streamResourceId` resource id accepted; binary frames produce incremental text |
| Tencent | `engineType` (`16k_zh`) accepted; signed URL connects; `final:1` text inserted on release |

Falling back is not an error: if a live session fails at any step (handshake, vendor error,
15 s finish deadline), the input component transcribes the same recording through the batch path.

## Local models — real download and inference

`.github/workflows/local-models-smoke.yml` is a manual workflow that downloads a pinned model,
spawns the real worker process with `sherpa-onnx-node`, and transcribes the same speech sample. It
is the acceptance test for everything the unit tests cannot cover. **All eleven catalog variants
passed** before `v0.1.0`:

| Variant | Workflow run | Transcript | Inference |
| --- | --- | --- | --- |
| sensevoice / small-int8 | [47617128571](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617128571) | 开放时间早上9点至下午5点。 | 0.73 s |
| sensevoice / small-full | [47617357697](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617357697) | 开放时间早上9点至下午5点。 | 0.56 s |
| funasr-nano / nano-int8 | [47617223657](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617223657) | 开放时间早上九点至下午五点 | 3.19 s |
| funasr-nano / mlt-int8 (zip source) | [47617347277](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617347277) | 开饭时间早上九点至下午五点。 | 4.48 s |
| qwen3-asr / qwen3-0.6b-int8 | [47617230146](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617230146) | 开放时间：早上九点至下午五点。 | 2.59 s |
| qwen3-asr / qwen3-1.7b-int8 (zip source) | [47617350807](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617350807) | 开饭时间早上九点至下午五点。 | 4.64 s |
| parakeet / 0.6b-v3-int8 | [47617236124](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617236124) | (English model on the Chinese sample — pipeline check) | 1.90 s |
| parakeet / 0.6b-v2-int8 | [47617354218](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617354218) | (English model on the Chinese sample — pipeline check) | 1.36 s |
| giga-am / giga-v3 | [47617241954](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617241954) | (Russian model on the Chinese sample — pipeline check) | 1.09 s |
| firered-asr / ctc-int8 | [47617247666](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617247666) | 开放时间早上九点至下午五点 | 2.37 s |
| x-asr / x-asr-480ms (streaming) | [47617254289](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617254289) | 开放时间早上九点至下午五点 | 1.17 s |

The local-model smoke workflow now also hands the managed model directory back through
`prepare({ modelDir })` and transcribes again, so the v0.4 in-place reuse path is exercised on real
files (not only synthetic fixtures).

The X-ASR row above exercised the batch path only. For v0.2 the same workflow also pushes the
recording through `provider.bviStreaming` in 200 ms chunks (after a cancelled session) and checks
both the cumulative partial text and the final transcript:

| Check | Workflow run | Result |
| --- | --- | --- |
| X-ASR batch + live streaming | [47626928831](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47626928831) | batch “开放时间早上九点至下午五点” (0.75 s inference); streaming produced 8 partial updates and the same final text |

Sample: the 5.59 s Chinese test clip shipped upstream with the SenseVoice model; a fresh cache
download was verified file by file against the pinned SHA-256 digests on each run (including the
zip-archive sources for `mlt-int8` and `qwen3-1.7b-int8`). The sensevoice run that first exercised
the download path also caught a real provisioning bug — a missing `Content-Length` header was
treated as zero — which is fixed and covered by a unit test.

## Existing model directory reuse (v0.4)

This path does not need a download. CI verifies the logic with synthetic files, and the manual
local-model smoke workflow re-prepares the freshly downloaded model directory through
`prepare({ modelDir })` and transcribes again, so the real worker also loads files outside the
plugin data root:

| Layer | What is verified |
| --- | --- |
| `test/local-provision.test.mjs` | in-place verification succeeds without network; missing directory / non-directory / missing file / wrong size / wrong SHA-256 are rejected with readable messages; a required VAD asset is downloaded once into the plugin root and reused |
| `test/local-provider.test.mjs` | imported prepare reaches `ready` with zero download hits and batch + streaming work; a bad directory publishes `failed` without a worker; managed -> imported -> `modelDir: null` switches restart the worker; repeated imports are idempotent; a relative path is rejected synchronously |
| `test/service-api.test.mjs` | `/prepare` persists/clears the directory and forwards `modelDir: string\|null`; `/state` exposes it; a variant change clears it; bad paths answer `invalid-directory`; non-local providers answer `invalid-body` |
| `test/service-client.test.mjs` | the local card renders the optional directory control, posts the path (or `null` when switching back), and marks the row with the local source |
| `local-models-smoke.yml` | real download + transcribe + streaming + in-place re-prepare + transcribe on the same variant files |

Manual acceptance on a machine that already has an X-ASR model directory:

| Step | Expected |
| --- | --- |
| Models → X-ASR → “Reuse an existing model directory”, enter the absolute path, apply | preparation verifies the files and reaches ready; no new variant-size download appears |
| Compare the plugin data directory before/after | no copy of the variant files was created |
| Select X-ASR as the default recognizer and dictate from a remote browser | live text and the final insert work; audio only reaches the DSH host |
| Enter a path that does not contain the pinned files and apply | the card shows a verification failure naming the path/problem; the saved path remains for correction |
| “Switch back to the downloaded model” | the managed layout is prepared (downloading only if it is not present yet) |

## OpenAI-compatible endpoint (v0.2)

`.github/workflows/openai-compat-smoke.yml` is a manual workflow that proves the
OpenAI-compatible / self-hosted path end to end, with no vendor account: it prepares the real
X-ASR model, serves it through a loopback `POST /v1/audio/transcriptions` endpoint, writes a
temporary config with an **empty API key** and that loopback base URL, then transcribes the sample
through the real `bvi-cloud-openai` adapter.

| Check | Workflow run | Result |
| --- | --- | --- |
| OpenAI-compatible, keyless | [47626933281](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47626933281) | cloud transcript equals the local model output (“开放时间早上九点至下午五点”); server logged `authorization=none`; exactly one request, WAV bytes forwarded unchanged |

## Release v0.2.0

The tag `v0.2.0` ran `.github/workflows/release.yml` on the exact tagged tree:
quality gate (Node 22) → publish-file verification → publish all six packages with
`--provenance` → poll the registry until every package resolves → create the GitHub release.

| Check | Run | Result |
| --- | --- | --- |
| Release pipeline | [47627124896](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47627124896) | success: `@ds-hu/dsh-bvi-{core,service,cloud,local,input}` and `@ds-hu/dsh-better-voice-input` all published and visible at `0.2.0` with SLSA provenance |

The GitHub release is
[v0.2.0](https://github.com/ds-hu/dsh-better-voice-input/releases/tag/v0.2.0).

## Release v0.3.0

The tag `v0.3.0` ran the same pipeline on the tagged tree — quality gate (Node 22), publish-file
verification, `npm publish --provenance` for all six packages, a registry poll until every
package resolved, then the GitHub release:

| Check | Run | Result |
| --- | --- | --- |
| Release pipeline | [47636712528](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47636712528) | success: all six packages became visible at `0.3.0`; GitHub release created |
| Registry provenance | `npm view <name>@0.3.0` for the six names | version `0.3.0` with `dist.attestations.provenance` = `https://slsa.dev/provenance/v1` |

The GitHub release is
[v0.3.0](https://github.com/ds-hu/dsh-better-voice-input/releases/tag/v0.3.0). A running profile
upgrades with
`plugin_manager` → `remove_bundle @ds-hu/dsh-better-voice-input` → `install_bundle
@ds-hu/dsh-better-voice-input@0.3.0`; the plugin's data under `$DSH_HOME/better-voice-input/`
(config and downloaded local models) is independent of the package install.

## Release v0.4.0

The tag `v0.4.0` ran the same pipeline on the tagged tree — quality gate (Node 22), publish-file
verification, `npm publish --provenance` for all six packages, a registry poll until every
package resolved, then the GitHub release:

| Check | Run | Result |
| --- | --- | --- |
| Pre-merge CI (feature branch) | [47644994498](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47644994498) | success on Node 20 and Node 22: 430 tests, eslint clean, six package tarballs verified at `0.4.0` |
| Release pipeline | [47645100858](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47645100858) | success: tag/version check, same gate on the tagged tree, all six packages published and visible at `0.4.0`, GitHub release created |
| Registry | `npm view <name>@0.4.0` for the six names | version `0.4.0` |
| Profile upgrade | `plugin_manager` remove 0.3.0 → install 0.4.0 on the running `web` profile | applied; manifest and `node_modules` resolve at `0.4.0`, no warnings; `GET /api/better-voice-input/state` answers the host auth fence (401 unauthenticated) instead of 404, so the eleven routes are mounted |

The GitHub release is
[v0.4.0](https://github.com/ds-hu/dsh-better-voice-input/releases/tag/v0.4.0). A running profile
upgrades with
`plugin_manager` → `remove_bundle @ds-hu/dsh-better-voice-input` → `install_bundle
@ds-hu/dsh-better-voice-input@0.4.0`; the plugin's data under `$DSH_HOME/better-voice-input/`
(config, downloaded models) is independent of the package install, and an existing model directory
is verified in place without copying it.

The real X-ASR directory of the maintainer machine is imported through the settings page as a
manual acceptance step (see the reuse checklist above); the same code path also runs on real files
in `local-models-smoke.yml`, which re-prepares the downloaded variant through
`prepare({ modelDir })` and transcribes again.

## What is not verified end-to-end

- **Cloud vendors** are implemented against their public HTTP APIs but were not called with real
  credentials (no vendor account is part of this repository). The six **cloud realtime
  websocket** channels (ElevenLabs, Soniox, DashScope, OpenAI Realtime, Volcengine, Tencent) are
  likewise unit-tested at the frame level against the reference app and vendor docs, and their
  handshake/teardown/timeout behaviour is exercised with fake transports and loopback sockets —
  but no real vendor handshake, key, or final-transcript timing is part of CI. A live call per
  vendor is the first thing to try when a vendor changes its realtime API; the input component
  automatically falls back to batch transcription when a live take fails.
- **The Web GUI integration** (slot rendering, the overlay's real-browser visuals, and the
  settings page styling) is exercised through a `vm` React harness and the official slot contract,
  not in a browser session, because this repository does not run browsers in CI.
- **Real audio capture** (microphone → WAV/PCM → service) is covered by unit tests of the
  gesture, encoder, streaming client and HTTP layers; it needs a user's browser and microphone to
  be observed. The real X-ASR worker streaming path is verified in CI (above), but the full
  AudioWorklet → service relay → overlay → fly-to-composer chain still needs a GUI session.
- **Mobile virtual-keyboard behavior** (the v0.2 guard) is unit-tested against `visualViewport`
  states; real iOS/Android keyboard geometry is observed by the user, not by CI.
