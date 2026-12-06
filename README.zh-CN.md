# Better voice input for DeepSeek Harness

**21 speech-recognition models and a DeepSeek-App-style hold-to-talk composer for the DSH Web GUI.**

This bundle extends the official experimental voice input plugin
(`@deepseek-ai/dsh-experimental-voice-input-bundle`) in the two places it leaves open:

- **Model catalogue** — the official bundle ships one recognizer (local SenseVoice). This bundle
  adds 14 cloud providers and 7 downloadable local models on the same `ctx.speechToText` seam.
- **Interaction** — long-press the composer to talk, exactly like the DeepSeek App: a full-screen
  recording overlay with a live waveform, slide up to cancel, release to transcribe and insert.

> Work in progress. The detailed design lives in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Components

| Component | What it does |
| --- | --- |
| 更多语音识别模型 · 云端 | 14 cloud ASR providers |
| 更多语音识别模型 · 本地 | 7 local sherpa-onnx models, downloaded on first use |
| 语音识别服务与设置 | API keys, default service, model downloads, interaction preferences |
| 更好的语音输入 | Long-press hold-to-talk overlay |

## Install

```
dsh plugin --profile <profile> add @ds-hu/dsh-better-voice-input
```

Then enable **Better voice input** in **Plugins**, keeping the official **Voice input**
bundle enabled (it supplies the speech-to-text registry this plugin registers into).

## License

MIT. See [NOTICE](NOTICE) for third-party attribution.
