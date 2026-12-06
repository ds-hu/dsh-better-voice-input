# 更好的语音输入

[English →](README.en.md)

为 DeepSeek Harness 的 Web GUI 增加 **21 个语音识别服务**，并把输入框变成 DeepSeek App 那样
**按住说话**的录音入口。

![按住输入框说话：蓝色录音浮层与上滑取消的红色浮层](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview.svg)

## 功能

- **21 个语音识别服务。** 14 家云端接口（OpenAI、火山引擎、阿里云百炼、腾讯云、智谱、
  ElevenLabs、Gemini、SiliconFlow、Soniox、阶跃星辰、Cohere、OpenRouter、小米 MiMo、
  DeepSeek），加上 7 个在本机运行的模型系列（SenseVoice、FunASR Nano、Qwen3-ASR、Parakeet、
  GigaAM、FireRedASR、X-ASR）。在插件面板里选中即用，随时切换。
- **按住输入框说话。** 桌面与触屏共用同一套长按判定：按住输入框出现全屏录音浮层与实时波形，
  上滑离开取消区、松手取消，其他位置松手开始转写。
- **松手之后由你决定。** 默认把识别结果插入草稿光标处，也可以在设置里改成松手直接发送。
- **本地模型可离线。** 7 个本地系列下载后完全在本机推理，音频不出机器；不需要 GPU。
- **密钥留在本机。** 设置页里填写的 API Key 只写到本机配置文件，界面始终只显示掩码。

## 设置

![设置页：选择语音服务、下载本地模型、选择松手行为](https://raw.githubusercontent.com/ds-hu/dsh-better-voice-input/main/docs/preview-settings.svg)

1. 安装后在 **Plugins** 面板启用本插件，打开详情页 → **设置**。
2. 选择云端服务并填写 API Key（也支持环境变量兜底），或下载一个本地模型。
3. 需要的话，把「松手之后」从 **插入草稿** 改为 **直接发送**。
4. 回到对话，把光标放到要插入文字的位置，按住输入框说话。

## 云端服务

| 供应商 | 默认模型 | 环境变量 |
| --- | --- | --- |
| SiliconFlow 硅基流动 | `FunAudioLLM/SenseVoiceSmall` | `SILICONFLOW_API_KEY` |
| 火山引擎 | `bigmodel`（flash） | `VOLCENGINE_API_KEY` |
| ElevenLabs | `scribe_v3` | `ELEVENLABS_API_KEY` |
| OpenAI | `gpt-transcribe` | `OPENAI_API_KEY` |
| OpenRouter | `qwen/qwen3-asr-1.7b` | `OPENROUTER_API_KEY` |
| 阿里云百炼 | `qwen-audio-3.1-asr-flash` | `DASHSCOPE_API_KEY` |
| DeepSeek | 服务默认 | `DEEPSEEK_API_KEY` |
| Google Gemini | `gemini-3.5-transcribe` | `GEMINI_API_KEY` |
| 小米 MiMo | `mimo-v2.5-asr` | `MIMO_API_KEY` |
| 腾讯云 | 引擎 `16k_zh` | `TENCENT_ASR_APP_ID` / `TENCENT_ASR_SECRET_ID` / `TENCENT_ASR_SECRET_KEY` |
| Soniox | `stt-async-v6` | `SONIOX_API_KEY` |
| 阶跃星辰 | `stepaudio-2.5-asr` | `STEPFUN_API_KEY` |
| 智谱 GLM | `glm-asr-2512` | `ZHIPU_API_KEY` |
| Cohere | `cohere-transcribe-03-2026` | `COHERE_API_KEY` |

所有服务都支持自定义 base URL（代理、区域端点），以及各家文档化的 model、语言提示、热词等选项。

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
- 使用按住说话需要支持 `getUserMedia` 的浏览器（DSH Web GUI）。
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
