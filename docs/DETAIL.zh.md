# 更好的语音输入

**21 个语音识别服务，以及与 DeepSeek App 一致的「按住说话」输入体验。**

![按住输入框录音，上滑取消，松手插入](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview.svg)

本 bundle 从两个方向扩展官方实验性语音输入插件
（`@deepseek-ai/dsh-experimental-voice-input-bundle`）。

## 一 · 更多识别模型

官方 bundle 只内置一个本地模型。本 bundle 在同一个 `ctx.speechToText` 接缝上注册 **21 个服务**，
并在插件面板里增加自己的设置页：

- **14 家云端服务** —— 硅基流动、火山引擎、ElevenLabs、OpenAI、OpenRouter、阿里云百炼、
  DeepSeek、Gemini、小米 MiMo、腾讯云、Soniox、阶跃星辰、智谱、Cohere。每家都有独立表单
  （API Key、base URL、model、供应商选项），环境变量可作为只读兜底。OpenAI 一项同时是
  **OpenAI 兼容**入口：base URL、模型名都可改，API Key 允许留空，因此把本地模型以
  `/v1/audio/transcriptions` 暴露出来的自部署服务可以直接接入。
- **7 个本地模型系列** —— SenseVoice、FunASR Nano、Qwen3-ASR、Parakeet、GigaAM、FireRedASR、
  X-ASR，每个系列可选不同变体。它们通过 `sherpa-onnx-node` 在本机运行，首次使用时下载到
  `$DSH_HOME/better-voice-input/models`，逐文件校验固定的 SHA-256；推理在子进程中运行，
  单个模型崩溃不会影响 Harness。如果模型目录已经存在（例如用 sherpa-onnx 自己下载过），
  设置页可以直接复用该目录：逐文件校验后原地使用，不复制文件。

组件：**更多语音识别模型 · 云端**、**更多语音识别模型 · 本地**、**语音识别服务**
（配置存储、同源 HTTP API、本设置页）。

## 二 · 更好的输入交互

官方语音 UI 是点击录音。本 bundle 复刻 DeepSeek App 的交互：

- **按住输入框说话**（鼠标、触屏、手写笔共用同一套长按判定）。短暂按住后出现全屏浮层与实时波形。
- **上滑取消**：上滑超过取消距离后浮层由蓝变红，此时松手放弃录音；在其他位置松手则开始转写。
  一段回滞区间避免松手瞬间在「取消/发送」之间抖动。
- **流式实时文字**：选中支持流式的模型（本地 X-ASR）时，录音过程中累计转写会实时出现在浮层
  上方；松手后最终文字从屏幕中间平滑飞入输入框。实时显示可在设置里关闭；不支持流式的服务仍
  走整段识别。需要浏览器支持 `AudioWorklet`，否则自动退回整段识别，功能不受影响。
- **松手行为可配置**：默认把识别结果插入草稿光标处；在设置里可改为松手直接发送。
- **草稿为空时组合框提示为「发消息或按住说话」**，浮层文案跟随松手行为（
  「松手插入，上滑取消」/「松手发送，上滑取消」）。
- **快捷键长按**：在设置里录制一个组合键（例如 `Ctrl+Shift+Space`），在对话里长按它即可开始
  语音输入；松手插入，`Esc` 取消。焦点在其他表单里时不会触发，设置页输入不受影响。
- **不与输入法打架**：触屏设备上，光标在输入框且虚拟键盘弹出时，长按输入框不会启动录音
  （此前会把键盘推下去、浮层错位）；收起键盘后按住即可说话。
- Esc、切到后台标签页、窗口失焦都会取消录音——麦克风不会在后台保持开启。

设置页按「服务 / 模型 / 交互」分成三个分区，依赖状态与分区切换始终在顶部可及；云端服务与本地
模型采用「先选模型、再看设置」的 master-detail 折叠列表：先点一个服务或模型，只展开它自己的
表单，手机上不需要在几十个输入框之间长距离滚动。交互区决定松手行为、长按时长、取消距离、输入框
提示与实时文字；快捷键区负责录制组合键。

组件：**更好的语音输入**。

## 环境要求

DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0**，Node.js **>= 20.19**。官方**语音输入** bundle 必须保持
启用（它提供本 bundle 扩展的语音转写注册表），但它自带的麦克风 UI 可以关闭。云端服务需要供应商的
API Key；本地模型需要磁盘空间与 CPU，无需 GPU。

## 隐私

语音只会发送到你所选择的服务——你配置的云端接口，或本地模型（完全在本机）。没有遥测，没有中转。
API Key 保存在 host（浏览器只看掩码，磁盘权限 `0600`）。模型从 sherpa-onnx 上游仓库下载，并按固定摘要校验。
本地模型在 DSH 宿主进程内运行，手机等远程浏览器打开 Web GUI 时音频也只到你的 DSH 主机，
不需要为远程访问再套一层 OpenAI 兼容接口。

## 链接

- [源码、文档与完整模型表](https://github.com/ds-hu/dsh-better-voice-input)
- [架构说明](https://github.com/ds-hu/dsh-better-voice-input/blob/main/docs/ARCHITECTURE.md)
- [NOTICE（第三方归属）](https://github.com/ds-hu/dsh-better-voice-input/blob/main/NOTICE)
