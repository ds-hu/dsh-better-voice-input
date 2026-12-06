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
  read-only fallback. The OpenAI entry doubles as an **OpenAI-compatible** endpoint (any base URL
  and model name, and an empty API key), so a self-hosted model exposed through
  `/v1/audio/transcriptions` can be selected directly.
- **7 local model families** — SenseVoice, FunASR Nano, Qwen3-ASR, Parakeet, GigaAM, FireRedASR
  and X-ASR, each with selectable variants. They run on this machine through `sherpa-onnx-node`,
  downloaded on first use into `$DSH_HOME/better-voice-input/models` and verified file by file
  against pinned SHA-256 digests. Local inference runs in a child process, so a model failure never
  takes Harness down. If the model files already exist (for example a directory you manage with
  sherpa-onnx yourself), the settings page can reuse it in place after the same verification, with
  no copy.

Components: **更多语音识别模型 · 云端**, **更多语音识别模型 · 本地**, and **语音识别服务**
(config store, the same-origin HTTP API, and this settings page).

## 2 · A better composer interaction

The official voice UI is click-to-record. This bundle reproduces the DeepSeek App instead:

- **Press and hold the composer** (mouse, touch or pen — one gesture detector for desktop and
  mobile). After a short hold the full-screen overlay appears with a live waveform.
- **Slide up to cancel.** The overlay turns from blue to red once you pass the cancel distance;
  release there to discard the recording. Release anywhere else to transcribe. A small dead band
  prevents accidental cancel/send toggling.
- **Live streaming text.** With a streaming model (local X-ASR) the cumulative transcript appears
  above the overlay while you speak, then a smooth fly-to-composer animation moves the final line
  into the input. The live display can be turned off in settings; providers without streaming keep
  the batch behavior. Requires `AudioWorklet`; the plugin quietly falls back to whole-recording
  recognition otherwise.
- **Release behavior is yours.** By default the transcript is inserted into the draft at the
  caret; a setting switches release to *send*.
- **The composer hint reads “发消息或按住说话”** when the draft is empty, and the overlay wording
  follows the release behavior (“松手插入，上滑取消” / “松手发送，上滑取消”).
- **Keyboard shortcut.** Record a hold-to-talk combination (for example `Ctrl+Shift+Space`) in the
  settings and hold it from the conversation; releasing inserts, `Escape` cancels. It never fires
  while the focus is in another form, so settings inputs keep typing normally.
- **No keyboard fight on phones.** On touch devices the hold does not start while the caret is in
  the input box and the virtual keyboard is open — previously that pushed the keyboard away and
  shifted the overlay. Dismiss the keyboard and hold to dictate.
- Escape, a hidden tab or a lost focus cancels the recording — the microphone never stays open in
  the background.

The settings page is split into three tabs — Services, Models and Interaction — with the
dependency status and tab bar always within reach. Cloud services and local models stay
master-detail: pick an entry first, and only that entry's form expands in place, so a phone never
flattens every field into one long scroll. The interaction section decides release behavior, hold
delay, cancel distance, the composer hint and live text; the shortcut section records the keyboard
combination.

Component: **更好的语音输入**.

## Requirements

DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0** and Node.js **>= 20.19**. Live streaming needs
`AudioWorklet` (falls back to batch recognition otherwise); a plain `getUserMedia` browser is
enough for hold-to-talk. The official **Voice input** bundle must stay enabled — it provides the speech-to-text registry this bundle extends; its own
mic UI may be disabled. Cloud providers need the vendor's API key; local models need disk space
and a CPU (no GPU required).

## Privacy

Speech is sent only to the service you chose — your configured vendor endpoint, or this machine for
local models. There is no telemetry and no relay. API keys stay on the host (masked in the browser,
`0600` on disk). Model downloads come from the upstream sherpa-onnx repositories and are verified
against pinned digests. Local models run inside the DSH host process, so a phone browsing the Web
GUI remotely still sends audio only to your DSH machine — no OpenAI-compatible wrapper is needed
for remote use.

## Links

- [Source, documentation and full model tables](https://github.com/ds-hu/dsh-better-voice-input)
- [Architecture](https://github.com/ds-hu/dsh-better-voice-input/blob/main/docs/ARCHITECTURE.md)
- [NOTICE (third-party attribution)](https://github.com/ds-hu/dsh-better-voice-input/blob/main/NOTICE)
