# Better voice input

[中文 →](README.md)

**21 speech-recognition services for the DeepSeek Harness Web GUI — 7 of them with live
streaming — plus a DeepSeek-App-style hold-to-talk composer with a fly-to-composer animation and
a configurable keyboard shortcut.**

![Hold the composer to talk: blue recording overlay and red cancel overlay](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview-en.svg)

## What you get

- **21 speech-recognition services.** 14 cloud APIs (OpenAI, Volcengine, DashScope, Tencent Cloud,
  Zhipu, ElevenLabs, Gemini, SiliconFlow, Soniox, StepAudio, Cohere, OpenRouter, Xiaomi MiMo,
  DeepSeek) and 7 model families that run on your machine (SenseVoice, FunASR Nano, Qwen3-ASR,
  Parakeet, GigaAM, FireRedASR, X-ASR). Pick one in the Plugins settings page and switch whenever
  you like.
- **Hold the composer to talk.** Desktop and touch share one hold detector: hold the input box to
  get a full-screen recording overlay with a live waveform; slide up into the cancel zone and
  release to discard, release anywhere else to transcribe. With a streaming model the transcript
  appears live above the overlay while you speak and flies into the composer on release.
- **7 models stream live.** Local **X-ASR** (480 ms incremental decoding) plus six cloud services
  with realtime WebSocket channels: **ElevenLabs, Soniox, DashScope, OpenAI Realtime /
  OpenAI-compatible, Volcengine and Tencent Cloud**. The realtime model is configured separately
  from the batch model (the `streamModel` / `streamResourceId` fields in settings). If the live
  channel fails, the same recording is retranscribed through the batch path, so no take is lost.
- **Configurable shortcut.** Record a key combination (for example `Ctrl+Shift+Space`) in the
  settings and hold it to dictate from anywhere in a conversation; `Esc` cancels, releasing
  inserts.
- **Never fights the keyboard.** On phones, holding the composer while the caret is in the input
  and the virtual keyboard is open no longer starts recording (which used to push the keyboard
  away and shift the overlay). Dismiss the keyboard and hold to talk; live text can be switched
  off in settings.
- **Your choice on release.** The transcript is inserted into the draft by default; a setting makes
  release send the message instead.
- **Self-hosted friendly.** The OpenAI-compatible entry takes any base URL and model name and lets
  the API key stay empty, so a local X-ASR model exposed as an OpenAI
  `/v1/audio/transcriptions` endpoint just works.
- **Offline local models.** The 7 local families run entirely on this machine once downloaded —
  audio never leaves it, and no GPU is required.
- **Keys stay on the host.** API keys entered in the settings page are written to the local config
  file and only ever shown masked.

## Settings

![Settings page: pick a speech service, download a local model, choose the release behavior](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview-settings-en.svg)

1. After installing, enable this plugin in **Plugins** and open its detail page → **Settings**.
2. The page is split into three tabs — Services, Models and Interaction — with the dependency
   status and tab bar pinned at the top. Both lists are master-detail: pick an entry first, and
   only that entry's form expands in place, so a phone never scrolls through every field at once.
3. Pick a cloud service and paste its API key (environment variables work as a fallback; the
   OpenAI-compatible self-hosted entry may stay empty), or download a local model. Under
   *Interaction* you can turn live text off; under *Shortcut* you can record a key combination.
4. Back in a conversation, put the caret where the text should go and hold the composer (or hold
   the shortcut).

## Cloud services

| Provider | Default batch model | Realtime model | Environment variable |
| --- | --- | --- | --- |
| SiliconFlow | `FunAudioLLM/SenseVoiceSmall` | — | `SILICONFLOW_API_KEY` |
| Volcengine | `bigmodel` (flash) | `volc.seedasr.sauc.duration` resource | `VOLCENGINE_API_KEY` |
| ElevenLabs | `scribe_v3` | `scribe_v3_live` | `ELEVENLABS_API_KEY` |
| OpenAI / OpenAI-compatible | `gpt-transcribe` (editable) | `gpt-4o-mini-transcribe` | `OPENAI_API_KEY` (optional) |
| OpenRouter | `qwen/qwen3-asr-1.7b` | — | `OPENROUTER_API_KEY` |
| DashScope (Alibaba Cloud) | `qwen-audio-3.1-asr-flash` | `qwen3-asr-flash-realtime` | `DASHSCOPE_API_KEY` |
| DeepSeek | service default | — | `DEEPSEEK_API_KEY` |
| Google Gemini | `gemini-3.5-transcribe` | — | `GEMINI_API_KEY` |
| Xiaomi MiMo | `mimo-v2.5-asr` | — | `MIMO_API_KEY` |
| Tencent Cloud | engine `16k_zh` | engine `16k_zh` | `TENCENT_ASR_APP_ID` / `TENCENT_ASR_SECRET_ID` / `TENCENT_ASR_SECRET_KEY` |
| Soniox | `stt-async-v6` | `stt-rt-v6` | `SONIOX_API_KEY` |
| StepAudio | `stepaudio-2.5-asr` | — | `STEPFUN_API_KEY` |
| Zhipu GLM | `glm-asr-2512` | — | `ZHIPU_API_KEY` |
| Cohere | `cohere-transcribe-03-2026` | — | `COHERE_API_KEY` |

Most services accept a custom base URL (proxies, regional endpoints) and their documented model
and language-hint options. The OpenAI-compatible entry can point at a fully self-hosted gateway
(for example a local X-ASR model exposed through an OpenAI endpoint) with no API key at all. The
realtime model is configured independently from the batch model; "—" means the vendor has no
public realtime websocket yet and stays batch-only.

## Local models

| Family | Languages | Variants |
| --- | --- | --- |
| SenseVoice | auto, zh, en, ja, ko, yue | small int8 / small full |
| FunASR Nano | auto, zh, en | nano int8 / multilingual int8 |
| Qwen3-ASR | auto, zh, en, and more | 0.6B int8 / 1.7B int8 |
| Parakeet | en | 0.6B v2 int8 / v3 int8 |
| GigaAM | ru | v3 Russian |
| FireRedASR | zh, en | FireRedASR2 CTC int8 |
| X-ASR | zh, en | streaming 480 ms |

Models are downloaded on first use and verified file by file; the settings page shows each
variant's download size and links its upstream license.

If the files already exist on this machine, reuse an existing model directory from the models
tab instead: the plugin verifies the pinned sizes and SHA-256 digests **in place** and then uses
it as-is. Nothing is
copied, and no OpenAI-compatible wrapper is needed for remote access. Host-local inference runs
inside the DSH host process, so a phone browsing the Web GUI remotely still sends audio only to
your DSH machine.

## Install

```sh
dsh plugin --profile <profile> add @ds-hu/dsh-better-voice-input
```

Then add the bundle to that profile's `dsh.profile.bundles` and restart `dsh web`:

```json
{ "dsh": { "profile": { "bundles": ["…", "@ds-hu/dsh-better-voice-input"] } } }
```

Keep the official **Voice input** bundle enabled (this plugin extends its speech-to-text registry)
and enable **Better voice input**. The official mic button can be disabled; the two recording
entries do not interfere with each other.

## Requirements

- DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0**, Node.js **>= 20.19**.
- A browser with `getUserMedia` (the DSH Web GUI) for hold-to-talk.
- Local models need disk space (a few hundred MB up to ~2 GB depending on the variant) and a CPU;
  no GPU required.

## Privacy

Speech is sent only to the service you selected: the cloud endpoint you configured, or a local
model running on your own machine. There is no telemetry and no third-party relay. API keys live in
the host config file (`0600`) and the browser only sees masks. Local models come from the upstream
sherpa-onnx repositories and are verified against pinned digests.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — technical design, component boundaries, HTTP API
- [Module contracts](docs/CONTRACTS.md)
- [Verification record](docs/VERIFICATION.md) — CI gates and the real download + inference runs for all 11 local variants
- [NOTICE](NOTICE) — third-party attribution and model licenses

## License

MIT.
