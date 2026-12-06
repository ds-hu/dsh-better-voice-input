# Better voice input for DeepSeek Harness

**21 speech-recognition services and a DeepSeek-App-style hold-to-talk composer.**

![Hold the composer to record, slide up to cancel, release to insert](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview-en.svg)

This bundle extends the official experimental voice input plugin
(`@deepseek-ai/dsh-experimental-voice-input-bundle`) in two directions.

## 1 · More recognizers

The official bundle ships one host-local model. This bundle registers **21 services** on the same
`ctx.speechToText` seam and adds a settings page to the Plugins panel:

- **14 cloud providers** — SiliconFlow, Volcengine, ElevenLabs, OpenAI, OpenRouter, DashScope,
  DeepSeek, Gemini, Xiaomi MiMo, Tencent Cloud, Soniox, StepAudio, Zhipu and Cohere. Each has its
  own form for API key, base URL, model and vendor options; environment variables work as a
  read-only fallback.
- **7 local model families** — SenseVoice, FunASR Nano, Qwen3-ASR, Parakeet, GigaAM, FireRedASR
  and X-ASR, each with selectable variants. They run on this machine through `sherpa-onnx-node`,
  downloaded on first use into `$DSH_HOME/better-voice-input/models` and verified file by file
  against pinned SHA-256 digests. Local inference runs in a child process, so a model failure never
  takes Harness down.

Components: **更多语音识别模型 · 云端**, **更多语音识别模型 · 本地**, and **语音识别服务**
(config store, the same-origin HTTP API, and this settings page).

## 2 · A better composer interaction

The official voice UI is click-to-record. This bundle reproduces the DeepSeek App instead:

- **Press and hold the composer** (mouse, touch or pen — one gesture detector for desktop and
  mobile). After a short hold the full-screen overlay appears with a live waveform.
- **Slide up to cancel.** The overlay turns from blue to red once you pass the cancel distance;
  release there to discard the recording. Release anywhere else to transcribe. A small dead band
  prevents accidental cancel/send toggling.
- **Release behavior is yours.** By default the transcript is inserted into the draft at the
  caret; a setting switches release to *send*.
- **The composer hint reads “发消息或按住说话”** when the draft is empty, and the overlay wording
  follows the release behavior (“松手插入，上滑取消” / “松手发送，上滑取消”).
- Escape, a hidden tab or a lost focus cancels the recording — the microphone never stays open in
  the background.

Component: **更好的语音输入**.

## Requirements

DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0** and Node.js **>= 20.19**. The official **Voice input**
bundle must stay enabled — it provides the speech-to-text registry this bundle extends; its own
mic UI may be disabled. Cloud providers need the vendor's API key; local models need disk space
and a CPU (no GPU required).

## Privacy

Speech is sent only to the service you chose — your configured vendor endpoint, or this machine for
local models. There is no telemetry and no relay. API keys stay on the host (masked in the browser,
`0600` on disk). Model downloads come from the upstream sherpa-onnx repositories and are verified
against pinned digests.

## Links

- [Source, documentation and full model tables](https://github.com/ds-hu/dsh-better-voice-input)
- [Architecture](https://github.com/ds-hu/dsh-better-voice-input/blob/main/docs/ARCHITECTURE.md)
- [NOTICE (third-party attribution)](https://github.com/ds-hu/dsh-better-voice-input/blob/main/NOTICE)
