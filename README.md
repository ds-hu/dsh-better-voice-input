# Better voice input for DeepSeek Harness

**21 speech-recognition services and a DeepSeek-App-style hold-to-talk composer for the DSH Web GUI.**

`@ds-hu/dsh-better-voice-input` is a plugin bundle for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
It extends the official experimental voice-input plugin (`@deepseek-ai/dsh-experimental-voice-input-bundle`)
in the two places that bundle leaves open:

- **More recognizers.** The official bundle ships one host-local model (SenseVoice). This bundle
  registers **14 cloud providers and 7 downloadable local models** on the same `ctx.speechToText`
  seam, and gives the bundle its own settings page in the Plugins panel.
- **A better composer interaction.** Instead of a click-to-record toolbar button, **hold the
  composer** to talk — exactly like the DeepSeek App: a full-screen recording overlay with a live
  waveform, *slide up to cancel*, release to transcribe.

![The composer hint, the blue recording overlay and the red cancel overlay](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview.svg)

## Components

The bundle contains four independently switchable rows, mirroring the official bundle's layout:

| Row | What it does |
| --- | --- |
| **更多语音识别模型 · 云端** | 14 cloud speech-to-text providers (`packages/cloud`) |
| **更多语音识别模型 · 本地** | 7 local sherpa-onnx model families, downloaded on first use (`packages/local`) |
| **语音识别服务** | config store, same-origin HTTP API, model downloads, the bundle's settings page (`packages/service`) |
| **更好的语音输入** | long-press hold-to-talk overlay in the composer (`packages/input`) |

`packages/core` is a shared library (config store, WAV helpers, provider factory, catalogs) and
has no row of its own.

## Models

### Cloud (14)

| Provider | Default model | API-key environment variable |
| --- | --- | --- |
| SiliconFlow 硅基流动 | `FunAudioLLM/SenseVoiceSmall` | `SILICONFLOW_API_KEY` |
| Volcengine 火山引擎 | `bigmodel` (flash) | `VOLCENGINE_API_KEY` |
| ElevenLabs | `scribe_v3` | `ELEVENLABS_API_KEY` |
| OpenAI | `gpt-transcribe` | `OPENAI_API_KEY` |
| OpenRouter | `qwen/qwen3-asr-1.7b` | `OPENROUTER_API_KEY` |
| DashScope 阿里云百炼 | `qwen-audio-3.1-asr-flash` | `DASHSCOPE_API_KEY` |
| DeepSeek | (service default) | `DEEPSEEK_API_KEY` |
| Google Gemini | `gemini-3.5-transcribe` | `GEMINI_API_KEY` |
| Xiaomi MiMo 小米 | `mimo-v2.5-asr` | `MIMO_API_KEY` |
| Tencent Cloud 腾讯云 | engine `16k_zh` | `TENCENT_ASR_APP_ID` + `TENCENT_ASR_SECRET_ID` + `TENCENT_ASR_SECRET_KEY` |
| Soniox | `stt-async-v6` | `SONIOX_API_KEY` |
| StepAudio 阶跃星辰 | `stepaudio-2.5-asr` | `STEPFUN_API_KEY` |
| Zhipu 智谱 | `glm-asr-2512` | `ZHIPU_API_KEY` |
| Cohere | `cohere-transcribe-03-2026` | `COHERE_API_KEY` |

Every provider accepts a custom base URL (for proxies and regional endpoints) and its documented
optional knobs (model, language hints, prompt/hotwords, ITN, …). Keys entered in the settings page
are stored in `$DSH_HOME/better-voice-input/config.json` (mode `0600`) and are only shown masked;
environment variables act as a read-only fallback.

### Local (7)

All local models use [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) through `sherpa-onnx-node`
(a regular npm dependency — nothing to compile). Models are downloaded on demand into
`$DSH_HOME/better-voice-input/models`, verified with SHA-256 file by file, and run in a child
process so a crash never takes the Harness down.

| Family | Languages | Variants |
| --- | --- | --- |
| SenseVoice | auto, zh, en, ja, ko, yue | small int8 / small full |
| FunASR Nano | auto, zh, en | nano int8 / multilingual int8 |
| Qwen3-ASR | auto, zh, en, and more | 0.6B int8 / 1.7B int8 |
| Parakeet | en | 0.6B v2 int8 / v3 int8 |
| GigaAM | ru | v3 Russian |
| FireRedASR | zh, en | FireRedASR2 CTC int8 |
| X-ASR | zh, en | streaming 480 ms zh-en |

The settings page links each model's upstream license and shows the download size before you
commit to it.

## Requirements

- DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0**, Node.js **>= 20.19**.
- The official **Voice input** bundle (`@deepseek-ai/dsh-experimental-voice-input-bundle`) enabled —
  it provides the speech-to-text registry this bundle extends. Its own UI is optional: this bundle
  talks to the registry through its own host service.
- A browser with `getUserMedia` (the DSH Web GUI) for the hold-to-talk component.
- Local models need disk space (a few hundred MB to ~2 GB depending on the variant) and a CPU;
  no GPU is required.

## Install

```sh
# from npm
dsh plugin --profile <profile> add @ds-hu/dsh-better-voice-input

# or straight from the repository
dsh plugin --profile <profile> add github:ds-hu/dsh-better-voice-input
```

Then add the bundle to that profile's `dsh.profile.bundles` and restart `dsh web`:

```json
{ "dsh": { "profile": { "bundles": ["…", "@ds-hu/dsh-better-voice-input"] } } }
```

The four rows appear in **Plugins**. Keep the official Voice input bundle enabled; enable
**Better voice input**. Open its detail page → **设置** to pick a speech service, store API keys,
download a local model and choose the release behavior.

## Use

1. Pick a speech service in the settings page (cloud provider or a downloaded local model).
2. Put the caret where the text should go, then **press and hold the composer**.
3. Speak. The overlay turns red as soon as you slide up past the cancel distance; release there to
   discard. Release anywhere else to transcribe.
4. By default the transcript is **inserted into the draft** at the caret. Change *release action*
   to **send** in the settings page if you want release to submit the message directly.

Also works with a mouse: hold the left button on the composer instead of tapping. Escape cancels a
recording; a hidden browser tab cancels it too, so a background capture can never keep the
microphone open.

## Privacy

- Speech audio goes **only** to the service you selected: a cloud vendor endpoint you configured,
  or your own machine for local models. The plugin has no telemetry and no third-party relay.
- API keys never leave the host: the browser sees a masked form (`sk-…4f2a`) and writes new values
  through a same-origin, authenticated route; keys are stored with `0600` permissions.
- Local model downloads come from the upstream sherpa-onnx model repositories over HTTPS and are
  verified against pinned SHA-256 digests.

## Design and development

- The design of record is [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); module contracts live in
  [docs/CONTRACTS.md](docs/CONTRACTS.md).
- Verification is **CI-first**: the repository is developed against
  [GitHub Actions](.github/workflows/ci.yml) (lint + `node --test` on Node 20 and 22) and is
  published from tags with [release.yml](.github/workflows/release.yml). No local build step is
  involved — packages are plain ESM JavaScript and browser entries are hand-written lazy-CJS
  modules.
- Repository layout:

```
cordis.patch.yml        four Loader rows for this bundle
packages/core           shared library: config store, WAV, HTTP, provider factory, catalogs
packages/cloud          14 cloud providers
packages/local          7 local sherpa-onnx providers
packages/service        config store + HTTP API + settings page
packages/input          hold-to-talk composer component
docs/                   architecture, contracts, detail pages, artwork
test/                   node:test suites (also exercises the browser entries in a vm)
```

## License

MIT. Third-party attribution is in [NOTICE](NOTICE). Local model licenses are linked from the
settings page and belong to their upstream authors.
