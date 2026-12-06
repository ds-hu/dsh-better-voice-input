# 更好的语音输入

[English →](README.en.md)

为 DeepSeek Harness 的 Web GUI 增加 **21 个语音识别服务**（其中 **7 个支持实时流式转写**），并把
输入框变成 DeepSeek App 那样**按住说话**的录音入口：支持浮层文字落位动画、可自定义的快捷键长按。

![按住输入框说话：蓝色录音浮层与上滑取消的红色浮层](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview.svg)

## 功能

- **21 个语音识别服务。** 14 家云端接口（OpenAI、火山引擎、阿里云百炼、腾讯云、智谱、
  ElevenLabs、Gemini、SiliconFlow、Soniox、阶跃星辰、Cohere、OpenRouter、小米 MiMo、
  DeepSeek），加上 7 个在本机运行的模型系列（SenseVoice、FunASR Nano、Qwen3-ASR、Parakeet、
  GigaAM、FireRedASR、X-ASR）。在插件面板里选中即用，随时切换。
- **按住输入框说话。** 桌面与触屏共用同一套长按判定：按住输入框出现全屏录音浮层与实时波形，
  上滑离开取消区、松手取消，其他位置松手开始转写。挑中支持实时流式的模型时，转写文字会在
  录音过程中实时出现在浮层上方，松手后从屏幕中间平滑飞入输入框。
- **7 个模型支持实时流式。** 本地 **X-ASR**（480 ms 增量解码），加上 6 家带实时 WebSocket 通道的
  云端服务：**ElevenLabs、Soniox、阿里云百炼、OpenAI Realtime / OpenAI 兼容、火山引擎、腾讯云**。
  实时通道与批量模型分开配置（设置页里的「流式模型 / 流式资源 ID」字段），实时失败会自动改用
  整段录音走批量识别，不会丢话。
- **自定义快捷键。** 除按住输入框外，还可以在设置里录一个组合键（例如 `Ctrl+Shift+Space`），
  长按它随时开始语音输入；`Esc` 取消，松手插入。桌面、移动端行为一致。
- **不打扰输入法。** 手机点开键盘、光标在输入框里时，长按输入框不会再触发录音（避免键盘被推走、
  浮层错位）；收起键盘后按住即可录音。提供开关可实时显示识别文字。
- **松手之后由你决定。** 默认把识别结果插入草稿光标处，也可以在设置里改成松手直接发送。
- **自部署也能用。** OpenAI 兼容服务可填任意 base URL 与模型名，API Key 允许留空，直接把本地
  X-ASR 之类以 OpenAI `/v1/audio/transcriptions` 暴露的模型接进来。
- **本地模型可离线。** 7 个本地系列下载后完全在本机推理，音频不出机器；不需要 GPU。
- **密钥留在本机。** 设置页里填写的 API Key 只写到本机配置文件，界面始终只显示掩码。

## 设置

![设置页：选择语音服务、下载本地模型、选择松手行为](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview-settings.svg)

1. 安装后在 **Plugins** 面板启用本插件，打开详情页 → **设置**。
2. 设置页按「服务 / 模型 / 交互」分为三个分区，依赖状态与分区切换固定在顶部；
   云端/本地列表都是「先点选、再在行内展开表单」，移动端不必在几十个输入框之间找。
3. 选择云端服务并填写 API Key（也支持环境变量兜底；OpenAI 兼容的自部署服务可留空），
   或下载一个本地模型；在「交互」里可以关闭实时文字、在「快捷键」里录一个组合键。
4. 回到对话，把光标放到要插入文字的位置，按住输入框（或长按快捷键）说话。

## 云端服务

| 供应商 | 默认批量模型 | 实时流式模型 | 环境变量 |
| --- | --- | --- | --- |
| SiliconFlow 硅基流动 | `FunAudioLLM/SenseVoiceSmall` | — | `SILICONFLOW_API_KEY` |
| 火山引擎 | `bigmodel`（flash） | 资源 ID `volc.seedasr.sauc.duration` | `VOLCENGINE_API_KEY` |
| ElevenLabs | `scribe_v3` | `scribe_v3_live` | `ELEVENLABS_API_KEY` |
| OpenAI / OpenAI 兼容 | `gpt-transcribe`（可自定义） | `gpt-4o-mini-transcribe` | `OPENAI_API_KEY`（可留空） |
| OpenRouter | `qwen/qwen3-asr-1.7b` | — | `OPENROUTER_API_KEY` |
| 阿里云百炼 | `qwen-audio-3.1-asr-flash` | `qwen3-asr-flash-realtime` | `DASHSCOPE_API_KEY` |
| DeepSeek | 服务默认 | — | `DEEPSEEK_API_KEY` |
| Google Gemini | `gemini-3.5-transcribe` | — | `GEMINI_API_KEY` |
| 小米 MiMo | `mimo-v2.5-asr` | — | `MIMO_API_KEY` |
| 腾讯云 | 引擎 `16k_zh` | 引擎 `16k_zh` | `TENCENT_ASR_APP_ID` / `TENCENT_ASR_SECRET_ID` / `TENCENT_ASR_SECRET_KEY` |
| Soniox | `stt-async-v6` | `stt-rt-v6` | `SONIOX_API_KEY` |
| 阶跃星辰 | `stepaudio-2.5-asr` | — | `STEPFUN_API_KEY` |
| 智谱 GLM | `glm-asr-2512` | — | `ZHIPU_API_KEY` |
| Cohere | `cohere-transcribe-03-2026` | — | `COHERE_API_KEY` |

多数服务支持自定义 base URL（代理、区域端点）与文档化的 model、语言提示等选项；OpenAI 兼容
一项可以完整指向自建网关（例如把本地模型以 OpenAI 接口暴露），无需 API Key。如果模型文件已经
在本机，也可以直接复用已有模型目录，不必再包一层兼容接口。
实时流式模型独立于批量模型配置；「—」表示该供应商暂无公开的实时 WebSocket 接口，仍可正常
批量识别。

## 本地模型

| 系列 | 语言 | 变体 |
| --- | --- | --- |
| SenseVoice | auto、zh、en、ja、ko、yue | small int8 / small full |
| FunASR Nano | auto、zh、en | nano int8 / 多语 int8 |
| Qwen3-ASR | auto、zh、en 等 | 0.6B int8 / 1.7B int8 |
| Parakeet | en | 0.6B v2 int8 / v3 int8 |
| GigaAM | ru | v3 Russian |
| FireRedASR | zh、en | FireRedASR2 CTC int8 |
| X-ASR | zh、en | 流式 480 ms |

模型首次使用时下载到本机并逐文件校验，设置页会给出下载体积与上游许可证链接。

如果模型已经在本机（例如用 sherpa-onnx 自己跑过），可以在设置页「模型」里直接填写该模型目录：
插件按内置的大小与 SHA-256 逐文件校验后**原地使用**，不复制文件，也不需要为远程访问再包一层
OpenAI 兼容接口。本地模型在 DSH 宿主进程内运行，手机等远程浏览器访问 Web GUI 时同样可用，
音频只会到你的 DSH 主机。

## 安装

```sh
dsh plugin --profile <profile> add @ds-hu/dsh-better-voice-input
```

把 bundle 加入该 profile 的 `dsh.profile.bundles`，重启 `dsh web`：

```json
{ "dsh": { "profile": { "bundles": ["…", "@ds-hu/dsh-better-voice-input"] } } }
```

保持官方**语音输入** bundle 启用（本插件扩展它的语音识别注册表），再启用**更好的语音输入**。
官方的麦克风按钮可以关闭，两者的录音入口互不影响。

## 环境要求

- DeepSeek Harness **>= 0.2.2-rc.5 < 0.3.0**，Node.js **>= 20.19**。
- 使用按住说话需要支持 `getUserMedia` 的浏览器（DSH Web GUI）；流式实时文字还需要
  `AudioWorklet`，不支持时自动退回整段识别，功能不受影响。
- 本地模型需要磁盘空间（视变体约几百 MB 到 2 GB）与 CPU，无需 GPU。

## 隐私

语音只会发送到你选中的服务：你配置的云端接口，或本地模型（完全在本机）。插件没有遥测，也没有
第三方中转。API Key 保存在本机配置文件（权限 `0600`），浏览器只看到掩码。本地模型从 sherpa-onnx
上游仓库下载，并按固定摘要校验。

## 文档

- [架构说明](docs/ARCHITECTURE.md)（技术路线、组件边界、HTTP 接口）
- [模块契约](docs/CONTRACTS.md)
- [验证记录](docs/VERIFICATION.md)：CI 门禁、11 个本地变体的真实下载+推理运行记录
- [NOTICE](NOTICE)：第三方归属与模型许可证

## 许可证

MIT。
