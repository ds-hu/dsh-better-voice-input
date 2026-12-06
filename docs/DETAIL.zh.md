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
  （API Key、base URL、model、供应商选项），环境变量可作为只读兜底。
- **7 个本地模型系列** —— SenseVoice、FunASR Nano、Qwen3-ASR、Parakeet、GigaAM、FireRedASR、
  X-ASR，每个系列可选不同变体。它们通过 `sherpa-onnx-node` 在本机运行，首次使用时下载到
  `$DSH_HOME/better-voice-input/models`，逐文件校验固定的 SHA-256；推理在子进程中运行，
  单个模型崩溃不会影响 Harness。

组件：**更多语音识别模型 · 云端**、**更多语音识别模型 · 本地**、**语音识别服务**
（配置存储、同源 HTTP API、本设置页）。

## 二 · 更好的输入交互

官方语音 UI 是点击录音。本 bundle 复刻 DeepSeek App 的交互：

- **按住输入框说话**（鼠标、触屏、手写笔共用同一套长按判定）。短暂按住后出现全屏浮层与实时波形。
- **上滑取消**：上滑超过取消距离后浮层由蓝变红，此时松手放弃录音；在其他位置松手则开始转写。
  一段回滞区间避免松手瞬间在「取消/发送」之间抖动。
- **松手行为可配置**：默认把识别结果插入草稿光标处；在设置里可改为松手直接发送。
- **草稿为空时组合框提示为「发消息或按住说话」**，浮层文案跟随松手行为（
  「松手插入，上滑取消」/「松手发送，上滑取消」）。
- Esc、切到后台标签页、窗口失焦都会取消录音——麦克风不会在后台保持开启。

组件：**更好的语音输入**。

## 环境要求

DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0**，Node.js **>= 20.19**。官方**语音输入** bundle 必须保持
启用（它提供本 bundle 扩展的语音转写注册表），但它自带的麦克风 UI 可以关闭。云端服务需要供应商的
API Key；本地模型需要磁盘空间与 CPU，无需 GPU。

## 隐私

语音只会发送到你所选择的服务——你配置的云端接口，或本地模型（完全在本机）。没有遥测，没有中转。
API Key 保存在 host（浏览器只看掩码，磁盘权限 `0600`）。模型从 sherpa-onnx 上游仓库下载，并按固定摘要校验。

## 链接

- [源码、文档与完整模型表](https://github.com/ds-hu/dsh-better-voice-input)
- [架构说明](https://github.com/ds-hu/dsh-better-voice-input/blob/main/docs/ARCHITECTURE.md)
- [NOTICE（第三方归属）](https://github.com/ds-hu/dsh-better-voice-input/blob/main/NOTICE)
