# 更好的语音输入 · Better voice input for DeepSeek Harness

**21 个语音识别服务，加上与 DeepSeek App 一致的「按住说话」输入体验。**

`@ds-hu/dsh-better-voice-input` 是一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
插件 bundle。它扩展官方实验性语音输入插件（`@deepseek-ai/dsh-experimental-voice-input-bundle`）
没有覆盖的两件事：

- **更多识别模型。** 官方 bundle 只内置一个本地模型（SenseVoice）。本 bundle 在同一个
  `ctx.speechToText` 接缝上注册 **14 个云端服务 + 7 个可下载的本地模型**，并在插件面板里拥有
  自己的设置页。
- **更好的输入交互。** 不再点按钮录音，而是**按住输入框**说话——与 DeepSeek App 一致：
  全屏录音浮层 + 实时波形，**上滑取消**，松手转写。

![组合框提示、蓝色录音浮层与红色取消浮层](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview.svg)

## 组件

bundle 包含四个可独立开关的组件行，与官方 bundle 的结构一一对应：

| 组件行 | 作用 |
| --- | --- |
| **更多语音识别模型 · 云端** | 14 家云端语音转写服务（`packages/cloud`） |
| **更多语音识别模型 · 本地** | 7 个本地 sherpa-onnx 模型系列，首次使用时下载（`packages/local`） |
| **语音识别服务** | 配置存储、同源 HTTP API、模型下载、本 bundle 的设置页（`packages/service`） |
| **更好的语音输入** | 组合框里的长按说话浮层（`packages/input`） |

`packages/core` 是共享库（配置存储、WAV 工具、Provider 工厂、模型目录），没有独立行。

## 模型

### 云端（14 家）

| 供应商 | 默认模型 | API Key 环境变量 |
| --- | --- | --- |
| 硅基流动 SiliconFlow | `FunAudioLLM/SenseVoiceSmall` | `SILICONFLOW_API_KEY` |
| 火山引擎 Volcengine | `bigmodel`（flash） | `VOLCENGINE_API_KEY` |
| ElevenLabs | `scribe_v3` | `ELEVENLABS_API_KEY` |
| OpenAI | `gpt-transcribe` | `OPENAI_API_KEY` |
| OpenRouter | `qwen/qwen3-asr-1.7b` | `OPENROUTER_API_KEY` |
| 阿里云百炼 DashScope | `qwen-audio-3.1-asr-flash` | `DASHSCOPE_API_KEY` |
| DeepSeek | （服务默认） | `DEEPSEEK_API_KEY` |
| Google Gemini | `gemini-3.5-transcribe` | `GEMINI_API_KEY` |
| 小米 MiMo | `mimo-v2.5-asr` | `MIMO_API_KEY` |
| 腾讯云 | 引擎 `16k_zh` | `TENCENT_ASR_APP_ID` + `TENCENT_ASR_SECRET_ID` + `TENCENT_ASR_SECRET_KEY` |
| Soniox | `stt-async-v6` | `SONIOX_API_KEY` |
| 阶跃星辰 StepAudio | `stepaudio-2.5-asr` | `STEPFUN_API_KEY` |
| 智谱 GLM | `glm-asr-2512` | `ZHIPU_API_KEY` |
| Cohere | `cohere-transcribe-03-2026` | `COHERE_API_KEY` |

所有供应商都支持自定义 base URL（直连、代理、区域端点）以及各家文档化的可选参数
（model、语言提示、prompt/热词、ITN 等）。设置页填写的 Key 保存在
`$DSH_HOME/better-voice-input/config.json`（权限 `0600`），界面上只显示掩码；环境变量作为只读兜底。

### 本地（7 个系列）

本地模型通过 npm 依赖 `sherpa-onnx-node` 使用 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
（无需编译）。模型按需下载到 `$DSH_HOME/better-voice-input/models`，逐文件校验 SHA-256，
推理运行在子进程里——模型崩溃不会带崩 Harness。

| 系列 | 语言 | 变体 |
| --- | --- | --- |
| SenseVoice | auto、zh、en、ja、ko、yue | small int8 / small full |
| FunASR Nano | auto、zh、en | nano int8 / 多语 int8 |
| Qwen3-ASR | auto、zh、en 等 | 0.6B int8 / 1.7B int8 |
| Parakeet | en | 0.6B v2 int8 / v3 int8 |
| GigaAM | ru | v3 Russian |
| FireRedASR | zh、en | FireRedASR2 CTC int8 |
| X-ASR | zh、en | 流式 480 ms zh-en |

设置页会给出每个模型的下载体积与上游许可证链接，下载前即可知道代价。

## 环境要求

- DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0**，Node.js **>= 20.19**。
- 官方 **语音输入** bundle（`@deepseek-ai/dsh-experimental-voice-input-bundle`）保持启用——
  它提供本 bundle 所扩展的语音转写注册表。它自带的 UI 可以关闭：本 bundle 通过自己的 host
  服务访问注册表。
- 使用按住说话需要支持 `getUserMedia` 的浏览器（DSH Web GUI）。
- 本地模型需要磁盘空间（视变体约几百 MB 到 2 GB 左右）和 CPU，不需要 GPU。

## 安装

```sh
# 从 npm 安装
dsh plugin --profile <profile> add @ds-hu/dsh-better-voice-input

# 或直接从仓库安装
dsh plugin --profile <profile> add github:ds-hu/dsh-better-voice-input
```

然后把 bundle 加进该 profile 的 `dsh.profile.bundles`，重启 `dsh web`：

```json
{ "dsh": { "profile": { "bundles": ["…", "@ds-hu/dsh-better-voice-input"] } } }
```

插件的四个组件行会出现在 **Plugins** 面板。保持官方「语音输入」bundle 启用，并启用
**更好的语音输入**。打开它的详情页 → **设置**，选择语音服务、填写 API Key、下载本地模型，
并选择松手后的行为。

## 使用

1. 在设置页选择一个语音服务（云端供应商，或已下载的本地模型）。
2. 把光标放到要插入文字的位置，然后**按住输入框**。
3. 说话。手指上滑超过取消距离后浮层变红，此时松手即取消；在其他位置松手则开始转写。
4. 默认把识别结果**插入草稿**光标处。在设置页把「松手行为」改为**发送**，松手就会直接发出消息。

桌面端同样可用：在输入框上按住鼠标左键即可。Esc 取消录音；切到后台标签页也会取消，
不会出现后台偷偷占用麦克风的情况。

## 隐私

- 语音只会发送到**你选择的服务**：你自己配置的云端接口，或本地模型（完全在本机）。
  插件没有遥测，也没有第三方中转。
- API Key 不会离开 host：浏览器只能看到掩码形式（`sk-…4f2a`），新值通过同源鉴权接口写入；
  文件权限 `0600`。
- 本地模型从 sherpa-onnx 上游模型仓库经 HTTPS 下载，并按固定的 SHA-256 校验。

## 设计与开发

- 设计文档：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；模块契约：
  [docs/CONTRACTS.md](docs/CONTRACTS.md)。
- 验证遵循 **CI 优先**：[GitHub Actions](.github/workflows/ci.yml) 跑 lint + `node --test`
  （Node 20 与 22），tag 发布由 [release.yml](.github/workflows/release.yml) 完成。仓库没有
  本地构建步骤：包是纯 ESM JavaScript，浏览器入口是手写的 lazy-CJS 模块。
- 仓库结构：

```
cordis.patch.yml        本 bundle 的四个 Loader 行
packages/core           共享库：配置存储、WAV、HTTP、Provider 工厂、模型目录
packages/cloud          14 家云端 Provider
packages/local          7 个本地 sherpa-onnx Provider
packages/service        配置存储 + HTTP API + 设置页
packages/input          按住说话的组合框组件
docs/                   架构、契约、详情页文案、插图
test/                   node:test 测试（含在 vm 中运行浏览器入口）
```

## 许可证

MIT。第三方归属见 [NOTICE](NOTICE)。本地模型的许可证由上游作者提供，设置页中有链接。
