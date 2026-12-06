# 云端 ASR 供应商接口规格（14 家）

> 适用范围：`packages/cloud`（`@ds-hu/dsh-bvi-cloud`）中 14 个云供应商的请求/响应适配器实现。
> 参考实现：`BryceWG/BiBi-Keyboard`（Android/Kotlin，"说点啥"输入法）。本文只借鉴其供应商
> 清单与协议事实，不复制其 Android 代码；下文源码路径均相对
> `/workspace/projects/github/ref/BiBi-Keyboard`，写作 `app/src/main/java/com/brycewg/asrkb/...:行号`。
>
> 事实来源优先级：**供应商官方文档（2026-12 抓取）> BiBi 源码**。两者冲突处均已标注。
> 官方文档无法确认、只能从 BiBi 代码或第三方资料推断的结论标 「未验证」，并在 §18 给出验证方法。
> 每节顶部的「置信度」表示该节端点/鉴权/请求体/响应路径四项的可实施程度。

---

## 0. 结论速览

1. **14 家全部可以直接接受 16 kHz 单声道 16-bit PCM WAV（44 字节头），不需要 ffmpeg / 编码器。**
   v0.1 的统一策略就是上传 canonical WAV，任何"转码路径"只在 ElevenLabs（可剥离 WAV 头传
   raw PCM）这类可选项中出现，不构成依赖。
2. 请求形态只有三类：
   - **multipart 文件上传**：SiliconFlow、ElevenLabs、OpenAI、DeepSeek、Zhipu、Cohere、
     StepAudio（同步接口）、Soniox（第一步）、OpenRouter（可选兼容模式）。
   - **JSON + base64 音频**：Volc（flash）、OpenRouter、DashScope、Gemini、MiMo、StepAudio（SSE 接口）。
   - **签名 + 原始二进制 body**：Tencent。
3. **需要二次轮询的只有 2 家**：Volc「录音文件识别标准版」（submit → query；v0.1 用 flash 版可完全避开）、
   Soniox（upload → create → poll → transcript）。其余 12 家都是单次同步请求，与 v0.1「不做流式/不做
   分段」的约束完全兼容。
4. 认证方式：9 家 `Authorization: Bearer <key>`；ElevenLabs `xi-api-key`；Volc `X-Api-Key`（新控制台）
   或 `X-Api-App-Key` + `X-Api-Access-Key`（旧控制台）；Tencent HMAC-SHA1 自签名；MiMo `api-key` 头
   （也接受 Bearer）；Gemini `x-goog-api-key`（也接受 `?key=`）。
5. 响应文本路径最统一的是顶层 `.text`（9 家：SiliconFlow/ElevenLabs/OpenAI/OpenRouter/DeepSeek/
   Zhipu/Cohere/Soniox/StepAudio 同步接口）；其余：Volc `result.text`、DashScope `output.text`、
   Gemini `outputs[].text`（或 `steps[].content[].text`）、MiMo `choices[0].message.content`、
   Tencent `flash_result[*].text`、StepAudio SSE `transcript.text.done.text`。
6. **时长上限差距很大**：Zhipu ≤ 30 s、DeepSeek ≤ 120 s、DashScope ≤ 5 min、Gemini ≤ 60 min、
   Volc/Tencent ≤ 2 h、Soniox ≤ 300 min。v0.1 的服务层录音上限（`limits.maxDurationSeconds`）
   建议 120 s，并在每个适配器内对"超过该供应商上限"给出可读错误，不做自动切分。
7. **支持 `auto` 的程度不同**：Gemini / OpenAI / Soniox / Volc / DashScope / DeepSeek / MiMo / SiliconFlow /
   OpenRouter 可通过省略参数或显式 `auto` 自动识别；**Cohere 没有自动识别**（`language` 必填），
   Tencent / StepAudio 只有有限集合。因此 `provider.info.languages` 必须按供应商真实能力生成，
   不能所有供应商都塞 `auto`（官方服务会用 `info.languages.includes(language)` 做校验）。
8. BiBi 的默认配置**有明显过时项**，不能照抄默认值：OpenAI 默认 `gpt-4o-mini-transcribe`（官方已标记
   deprecation，2027-02-26 关停）、OpenRouter 默认 `qwen/qwen3-asr-flash-2026-02-10`（当前模型目录已无此
   slug）、Gemini 默认走 `gemini-2.5-flash` 提示词模式（官方现在推荐 `gemini-3.5-transcribe`）。

### 0.1 横评表

| ID | 端点（默认） | 鉴权 | 请求体 | 响应文本路径 | 时长/体积上限 | 单次/异步 | 置信度 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `siliconflow` | `POST https://api.siliconflow.cn/v1/audio/transcriptions` | Bearer | multipart | `.text` | 1 h / 50 MB | 单次 | 高 |
| `volc` | `POST https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | `X-Api-Key` / 双头 | JSON+base64 | `.result.text` | 100 MB / 2 h | 单次 | 高 |
| `elevenlabs` | `POST https://api.elevenlabs.io/v1/speech-to-text` | `xi-api-key` | multipart | `.text` | 5 GB，≥100 ms | 单次 | 高 |
| `openai` | `POST https://api.openai.com/v1/audio/transcriptions` | Bearer | multipart | `.text` | 25 MB | 单次 | 高 |
| `openrouter` | `POST https://openrouter.ai/api/v1/audio/transcriptions` | Bearer | JSON+base64（或 multipart） | `.text` | 25 MB；上游 60 s 超时 | 单次 | 高 |
| `dashscope` | `POST {origin}/api/v1/services/aigc/multimodal-generation/generation` | Bearer | JSON+dataURI | `.output.text` | 3.1：5 min / ≤2 GB（qwen3-asr-flash：5 min / ≤10 MB） | 单次 | 高 |
| `deepseek` | `POST https://api.deepseek.com/v1/tools/asr` | Bearer | multipart | `.text` | 8 MiB / 120 s | 单次 | 高 |
| `gemini` | `POST https://generativelanguage.googleapis.com/v1beta/interactions` | `x-goog-api-key` | JSON+inline base64 | `outputs[].text`（或 `steps[].content[].text`） | 60 min（分离/时间戳 30 min）；inline ≤100 MB | 单次 | 高 |
| `mimo` | `POST https://api.xiaomimimo.com/v1/chat/completions` | `api-key` | JSON+dataURI | `choices[0].message.content` | base64 ≤ 10 MB（时长未写） | 单次 | 高 |
| `tencent` | `POST https://asr.cloud.tencent.com/asr/flash/v1/{appid}?{query}` | HMAC-SHA1 自签 | raw WAV body | `.flash_result[*].text` | 100 MB / 2 h | 单次 | 高 |
| `soniox` | `POST /v1/files` → `POST /v1/transcriptions` → 轮询 → `GET .../transcript` | Bearer | multipart + JSON | `.tokens[*].text` 拼接 | 300 min / 文件存储上限 | 异步 4 步 | 高 |
| `stepaudio` | `POST https://api.stepfun.com/v1/audio/transcriptions`（同步）或 `/v1/audio/asr/sse` | Bearer | multipart / JSON+base64 | `.text` / SSE `transcript.text.done.text` | 同步接口 <100 MB；SSE 未写 | 单次 | 高 |
| `zhipu` | `POST https://open.bigmodel.cn/api/paas/v4/audio/transcriptions` | Bearer | multipart | `.text` | 25 MB / **30 s** | 单次 | 高 |
| `cohere` | `POST https://api.cohere.com/v2/audio/transcriptions` | Bearer | multipart | `.text` | 25 MB；**language 必填** | 单次 | 高 |

---

### 0.2 实时 WebSocket 通道（v0.3，6 家）

v0.1/v0.2 的批量接口仍是 §2–§15 的主体；本节是 v0.3 新增的实时通道规格。参考实现同样是
BiBi（各引擎 `*StreamAsrEngine.kt`），任一处「参考实现走 SDK」都已注明，原始协议以供应商文档为准。

统一约定（详见 `docs/CONTRACTS.md` 的 `provider.bviStreaming` 一节）：浏览器把
**16 kHz / 单声道 / PCM16LE** 音频按约 200 ms 分片经 service relay 送进
`packages/cloud/lib/streaming/` 下的 vendor 协议；vendor 文件只做帧编解码（URL、auth、JSON/binary
帧、错误映射），连接生命周期、凭据解析、15 s 收尾超时由共享的 `session.js` 负责。实时失败时
输入组件用同一段录音回退到批量 `/transcribe`，因此「实时」是增强而不是唯一路径。

| 供应商 | 实时端点（默认） | 鉴权 | 目录字段（默认） | 客户端关键帧 | 最终结果信号 |
| --- | --- | --- | --- | --- | --- |
| `elevenlabs` | `wss://api.elevenlabs.io/v1/speech-to-text/realtime` | `xi-api-key` | `streamModel` (`scribe_v3_live`) | JSON `input_audio_chunk`（base64 PCM），finish 发空音频 + `commit:true` | `committed_transcript` |
| `soniox` | `wss://stt-rt.soniox.com/transcribe-websocket` | `Authorization: Bearer` | `streamModel` (`stt-rt-v6`) | 先发 config JSON，再发 binary PCM；finish 发 `{"type":"finalize"}` + 空帧 | token 流 `finished:true` |
| `dashscope` | `wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=…` | `Authorization: Bearer` + `OpenAI-Beta: realtime=v1` | `streamModel` (`qwen3-asr-flash-realtime`) | `session.update`、base64 `input_audio_buffer.append`、`session.finish` | `.completed` / `session.finished` |
| `openai` | `wss://api.openai.com/v1/realtime?intent=transcription` | `Authorization: Bearer`（可留空 = 自部署网关） | `streamModel` (`gpt-4o-mini-transcribe`) | `session.update`、base64 append、`input_audio_buffer.commit` | transcription `.completed` |
| `volc` | `wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async` | `X-Api-Key` 或 `X-Api-App-Key`+`X-Api-Access-Key`；`X-Api-Resource-Id` | `streamResourceId` (`volc.seedasr.sauc.duration`) | gzip binary：full client request、audio 帧、last 空帧 | 返回帧 flags 低 2 位 = 3 且 `result.text` |
| `tencent` | `wss://asr.cloud.tencent.com/asr/v2/{appid}?{签名 query}` | HMAC-SHA1 自签名 | `engineType` (`16k_zh`) | binary PCM 帧，finish 发 `{"type":"end"}` | `final:1`（或累计 `slice_type`） |

**ElevenLabs**（参考 `app/src/main/java/com/brycewg/asrkb/asr/ElevenLabsStreamAsrEngine.kt`）：
wss URL query 使用 `model_id=<streamModel>&audio_format=pcm_16000&sample_rate=16000&commit_strategy=vad`，
具体语言时附 ISO-639-1 `language_code`。客户端每片发
`{message_type:"input_audio_chunk", audio_base_64, commit:false, sample_rate:16000}`；服务端
`partial_transcript` 是累计稿，`committed_transcript`/`committed_transcript_with_timestamps`
是已提交全文；`error`/`auth_error` 映射为失败。参考实现默认 `scribe_v3_live`（`Prefs.kt`
`elevenLabsStreamModel`），实时与批量模型分开配置。

**Soniox**（参考 `SonioxStreamAsrEngine.kt`）：实时 host 与异步 API host **不同**——异步是
`api.soniox.com`，实时是 `stt-rt.soniox.com`（`Prefs.kt` 的 `SONIOX_WS_URL`）。鉴权用
`Authorization: Bearer`；连接后先发 config JSON（`model: streamModel`、`audio_format:"pcm_s16le"`、
`sample_rate:16000`、`num_channels:1`、`enable_endpoint_detection`、`enable_language_identification`、
具体语言时 `language_hints:[code]` + `language_hints_strict`），随后每片 PCM 作为 binary 帧。
finish 先发 `{"type":"finalize"}` 再发空字符串帧结束；服务端 token 流里 `is_final` 区分稳定/临时，
`<end>` 标记句尾，`finished:true` 时以稳定文本收尾。

**DashScope / 阿里云百炼**（参考 `DashscopeStreamAsrEngine.kt`，其实现走 DashScope SDK 的
`OmniRealtimeConversation`；原始帧规格按官方 WebSocket 文档
<https://platform.qianwenai.com/docs/api-reference/speech-recognition/qwen-asr-realtime/websocket-api>）：
`wss {base}/api-ws/v1/realtime?model=<streamModel>`，头 `Authorization: Bearer` +
`OpenAI-Beta: realtime=v1`；`session.update` 开启 `modalities:["text"]`、
`input_audio_format:"pcm"`、`sample_rate:16000`、`turn_detection:{type:"server_vad"}`（VAD 模式），
每片发 base64 `input_audio_buffer.append`，结束发 `session.finish`。服务端
`conversation.item.input_audio_transcription.text` 的 `text`+`stash` 拼出实时预览，
`.completed` 的 `transcript` 是最终句，`session.finished` 表示会话结束；`.failed` 与 `error` 映射失败。
默认实时模型 `qwen3-asr-flash-realtime`（`fun-asr-realtime` 为另一族）；北京与新加坡 base URL 不互通。

**OpenAI Realtime**（参考 `OpenAiRealtimeAsrEngine.kt`）：URL 由 `baseURL` 推到
`/v1/realtime?intent=transcription`（保留路径前缀，http→ws、https→wss）。官方
`api.openai.com` 只接受 **24 kHz** PCM（适配器用线性重采样从 16 kHz 升采样），自部署/兼容
网关用 16 kHz。`session.update` 里 `session.type:"transcription"`、
`audio.input.format:{type:"audio/pcm", rate}`、`noise_reduction:{type:"near_field"}`、
`transcription:{model: streamModel, language?, prompt?}`、`turn_detection:{type:"server_vad"}`；
音频用 base64 `input_audio_buffer.append`；finish 发 `input_audio_buffer.commit`，随后监听
`input_audio_buffer.committed` / `conversation.item.input_audio_transcription.delta|completed`
按 item 顺序拼全文。VAD 已自动提交时，额外 commit 可能返回 benign 的
`buffer too small` 错误——参考实现把它当作「以已有文本收尾」而非失败。

**Volcengine / 火山引擎**（参考 `VolcStreamAsrEngine.kt`、`VolcAuthHeaders.kt`）：
`wss {base}/api/v3/sauc/bigmodel_async`；鉴权二选一（新控制台 `X-Api-Key` / 旧控制台
`X-Api-App-Key`+`X-Api-Access-Key`），另加 `X-Api-Resource-Id: streamResourceId`、
`X-Api-Connect-Id`。二进制帧格式：4 字节头
`[version|headerSize, msgType|flags, serialization|compression, 0]` + 大端 u32 负载长度 + 负载；
`open()` 发 **full client request**（msgType=1，JSON+gzip）：`user.uid`、`audio`
（`format:"pcm"`, `rate:16000`, `bits:16`, `channel:1`, 具体语言时 `language`）、`request`
（`model_name:"bigmodel"`, `enable_itn`, `enable_punc`, `show_utterances`, `end_window_size`,
`force_to_speech_time`）；每片音频为 msgType=2、gzip 负载；结束发空负载 + flags=2 的 last 帧。
服务端帧头后按 msgType 解析：9 = 完整结果（跳 4 字节 sequence，再 u32 长度 + gzip JSON），
15 = 错误（u32 code + u32 长度 + 消息）；flags 低 2 位为 3 表示最终，`result.text` 即文本。
**不要**把 gzip/帧偏移写错——这是六家里唯一非 JSON-text 的协议。

**Tencent / 腾讯云**（参考 `TencentStreamAsrEngine.kt`）：`wss://{host}/asr/v2/{appId}?{query}&signature=…`，
host 默认 `asr.cloud.tencent.com`（可由 baseURL 覆盖）；query 参数按键排序并 URL 编码：
`engine_model_type`（目录 `engineType`，如 `16k_zh`）、`expired`（now+86400）、`needvad=1`、
`nonce`、`secretid`、`timestamp`（秒）、`voice_format=1`（PCM）、`voice_id`；签名
`base64(HMAC-SHA1("{host}/asr/v2/{appId}?{query}", secretKey))` 再 URL 编码追加。连接后 binary
PCM 帧直接发送，结束发文本 `{"type":"end"}`。服务端 JSON：`code != 0` 为错误（参考实现会忽略
45000000 的偶发 decode 噪声）；`result.slice_type` 0=开始、1=中间（累计预览 = 已累计 + 本片）、
2=本句确定（追加）；`final:1` 时 `result.voice_text_str` 为最终全文，否则用累计文本收尾。

**验证边界**：CI 只能对上述帧做协议级单元测试（fake socket / fake emit，无网络、无真实密钥），
真实鉴权与供应商行为需要用户用自己的 key 在设置页手测；这与批量接口的验证策略一致
（§18 的手测清单同样适用于实时通道）。若某供应商调整端点/模型，优先改 catalog 字段默认值，
协议实现只负责读 `settings`。

---

## 1. 与 DSH 官方 speechProvider 契约的对接

官方 seam（`dsh-experimental-speech-to-text`）每个供应商实现：

```js
{
  info: { id, name, location: 'cloud', languages: [...] },   // languages 必须含用户可选语言
  async transcribe({ audio, language }, signal) -> { text, audioSeconds, inferenceSeconds },
}
```

实现要点（本仓库架构文档 §3.1/§3.3 已定）：

- `audio` 是浏览器产出的 canonical WAV（16 kHz、单声道、PCM16、44 字节头）。
- `language` 是用户在设置页选择的统一语言码；官方服务在 `resolve()` 时用
  `provider.info.languages.includes(language)` 校验，不在列表内会直接抛错。
  因此每个适配器必须：**先按本供应商能力列出 `languages`，再对 `language` 做映射**；
  无法表达的语言不要列进 `languages`。
- 返回 `audioSeconds`：用 WAV 头计算 `(bytes - 44) / (16000 * 1 * 2)`；`inferenceSeconds`：从调用开始到 settle 的
  `performance.now()` 差值。
- **`text` 允许空字符串**（官方 `Transcript` 注释：空串表示没识别到语音）。适配器遇到 HTTP/业务成功但文本
  为空时应返回 `{ text: '' }`，不要抛错；只有 HTTP/业务错误才抛 `Error`。§2–§15 的伪代码里为了简洁常写
  `if (!text) throw`，实现时请改成「返回空串」，是否提示用户由服务层/UI 决定。
- 失败抛 `Error`（消息里不带 key；服务层会截断长度）。`fetch` 统一带 `signal` 做取消。
- Node >= 20.19 自带 `fetch` / `FormData` / `Blob` / `File` / `AbortSignal.any` / `AbortSignal.timeout`，
  不需要任何 HTTP/编码依赖。

### 1.1 统一语言码与 `info.languages` 约定

统一码沿用官方 SenseVoice provider 的集合：`auto, zh, en, yue, ja, ko`（v0.1 至少这 6 个）。
各供应商实际能表达的集合见每节的「语言能力」与 §16 映射总表。要点：

- `auto` 只能出现在**真的支持自动识别**的供应商列表里；Cohere 不能有 `auto`。
- 映射函数 `mapLanguage(vendor, unified)` 对每个供应商独立实现（各节给出对照）。
- 用户切换供应商时若旧语言不被新供应商支持，服务层已有 `configure(patch)` 校验失败路径；
  设置页应在切换后自动落到新供应商语言列表的首项。

### 1.2 环境变量与配置字段约定

每个供应商在 `core` 的 vendor descriptor 中声明：

```js
{
  id: 'bvi-cloud-openai',
  env: ['OPENAI_API_KEY'],                 // 只读回退，环境变量存在时配置页提示
  defaults: { baseURL: 'https://api.openai.com/v1', model: 'gpt-transcribe' },
  fields: ['apiKey', 'baseURL', 'model'],  // 供应商特有字段按节补充
}
```

建议的环境变量名（与主流程一致，避免每家有多个别名）：

| 供应商 | 环境变量 | 备注 |
| --- | --- | --- |
| siliconflow | `SILICONFLOW_API_KEY` | |
| volc | `VOLCENGINE_API_KEY`；旧控制台 `VOLCENGINE_APP_KEY` + `VOLCENGINE_ACCESS_KEY` | 两个都支持，优先新头 |
| elevenlabs | `ELEVENLABS_API_KEY` | |
| openai | `OPENAI_API_KEY` | |
| openrouter | `OPENROUTER_API_KEY` | |
| dashscope | `DASHSCOPE_API_KEY` | |
| deepseek | `DEEPSEEK_API_KEY` | ASR 与 LLM 共用一把 key |
| gemini | `GEMINI_API_KEY` | 也接受 `GOOGLE_API_KEY` 读法，只声明一个为准 |
| mimo | `MIMO_API_KEY` | |
| tencent | `TENCENT_ASR_APP_ID` + `TENCENT_ASR_SECRET_ID` + `TENCENT_ASR_SECRET_KEY` | 三个都必填 |
| soniox | `SONIOX_API_KEY` | |
| stepaudio | `STEPFUN_API_KEY` | |
| zhipu | `ZHIPU_API_KEY` | |
| cohere | `COHERE_API_KEY` | |

### 1.3 三类请求的通用写法（Node ESM）

**multipart**：`FormData` + `File`；**不要手动设置 `Content-Type`**（boundary 由运行时生成）。

```js
function wavFile(bytes) {
  return new File([bytes], 'audio.wav', { type: 'audio/wav' });
}
const form = new FormData();
form.set('model', model);
form.set('file', wavFile(audio));   // File 是 Node 20 全局；也可 new Blob([...], {type})
const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal });
```

**JSON + base64**：`Buffer.from(bytes).toString('base64')`（这里不需要流式 base64）。
注意 base64 会膨胀约 4/3，判断供应商体积上限时以原始字节还是 base64 为准要看文档（各节已写）。

**错误处理**：先看 `res.ok`，再尽量解析 JSON 取 `error.message` / `message` / `detail`；
个别供应商业务错误在 HTTP 200 的 body 或响应头里（Volc、Tencent）。不要把 `res.text()` 全文塞进
错误消息（可能含请求 ID，但长度受限；服务层会截断）。

**超时**：`AbortSignal.any([signal, AbortSignal.timeout(ms)])`（Node ≥ 20.3）。
按供应商建议：multipart 60 s、JSON base64 60 s、Soniox 轮询每次 10 s / 总 120 s。

---

## 2. SiliconFlow（ID: `siliconflow`）

**置信度：高。** 端点、鉴权、请求体、响应字段与上传规格（≤1 h / ≤50 MB）均来自官方 API 页。

| 项目 | 值 |
| --- | --- |
| 端点 | 国内 `https://api.siliconflow.cn/v1/audio/transcriptions`；国际 `https://api.siliconflow.com/v1/audio/transcriptions` |
| 方法 | `POST`，`multipart/form-data` |
| 鉴权 | `Authorization: Bearer <SILICONFLOW_API_KEY>` |
| 默认模型 | `FunAudioLLM/SenseVoiceSmall`（BiBi 默认，官方文档示例一致） |
| 其他模型 | 官方 API 枚举只有 `FunAudioLLM/SenseVoiceSmall`、`TeleAI/TeleSpeechASR`；BiBi 选项列表额外列出 `XingChenASR` 系列、`Qwen/Qwen3-ASR-1.7B`、`Qwen/Qwen3-Omni-30B-A3B-Instruct/Thinking`（可能来自控制台模型上线，未在 API 文档枚举中） |
| 音频 | WAV/MP3 等常见容器；**时长 ≤ 1 h、文件 ≤ 50 MB**；canonical WAV 直接可用 |
| 响应 | `{ "text": "..." }` |
| 错误 | 400/401/403/404/429/503/504：400/503 为 `{ code, message, data }`，429 为 `{ message, data }`（限流），401 纯文本 `Invalid token`，403 纯文本 `Forbidden` |
| 配置字段 | `apiKey`, `baseURL`, `model` |
| 环境变量 | `SILICONFLOW_API_KEY` |
| BiBi 默认 | `Prefs.kt:2463-2466`：endpoint、`FunAudioLLM/SenseVoiceSmall`；另有内置免费服务 key（`BuildConfig.SF_FREE_API_KEY`），本插件不可用/不复制 |

### 2.1 请求

```js
/** POST multipart；language 参数不被该接口接受，语言靠模型自动识别。 */
async function transcribeSiliconFlow({ audio, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.siliconflow.cn/v1').replace(/\/+$/, '');
  const form = new FormData();
  form.set('model', config.model || 'FunAudioLLM/SenseVoiceSmall');
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  const res = await fetch(`${base}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readKey()}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`siliconflow ${res.status}: ${body?.message || 'request failed'}`);
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('siliconflow: empty transcript');
  return text;
}
```

- 官方 API 只有 `file` + `model` 两个表单字段（另有可选的 `X-Trace-Id`/`traceparent` 请求头）；
  没有 `language`、`response_format`、`temperature`。BiBi 也只发 `model` + `file`。
- 上传规格官方明确：**时长 ≤ 1 小时、文件 ≤ 50 MB**；canonical WAV 2 min ≈ 3.8 MB，安全。
- 多模态模型（如 `Qwen/Qwen3-Omni-30B-A3B-*`）在 BiBi 中走 **chat/completions**：
  `POST {base}/chat/completions`，`messages[0].content = [{type:'input_audio', input_audio:{data:'data:audio/wav;base64,...'}}, {type:'text', text: 提示词}]`，
  响应 `choices[0].message.content`。v0.1 不需要 Omni 路径（默认 SenseVoice 足够），列为可选。

### 2.2 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'en', 'yue', 'ja', 'ko']   // SenseVoice 自动识别；接口无 language 参数，选择只影响 UX
```

注意：`TeleAI/TeleSpeechASR` 只支持中文；如果模型可配置，语言列表应随模型收窄（v0.1 可固定默认模型、不暴露语言选择之外的行为）。

### 2.3 坑

- `.cn` / `.com` 是两个独立站点与 key，默认按部署区域二选一；baseURL 必须可配置。
- 官方 API 的模型枚举（2 个）比 BiBi 选项列表窄得多；BiBi 里 `XingChenASR`、`Qwen3-ASR-1.7B` 等
  可能来自控制台模型上线，**使用前需用该账号实际调用验证**（未验证）。
- 50 MB / 1 h 是官方 API 页明确写的上传规格；v0.1 录音 ≤ 2 min 不会触雷。
- 免费服务模式（BiBi 内置 key）不可复用；本插件必须要求用户填自己的 key。

### 2.4 BiBi 源码参考

- `asr/SiliconFlowFileAsrEngine.kt:119-134`：免费服务 multipart（`model` + `file`，Bearer 内置 key）。
- `asr/SiliconFlowFileAsrEngine.kt:185-215`：自有 key 的 Omni 分支（chat/completions + `input_audio` + prompt）。
- `asr/SiliconFlowFileAsrEngine.kt:241-253`：自有 key 的 transcriptions 分支（`model` + `file`，无其他字段）。
- `asr/SiliconFlowFileAsrEngine.kt:300-330`：`parseSfChatText`（取 `choices[0].message.content`）。
- `store/Prefs.kt:2463-2466`：endpoint / 默认模型常量。
- `store/PrefsOptionLists.kt:9-31`：模型选项列表（SenseVoice、XingChenASR、TeleSpeechASR、Qwen3-ASR、Qwen3-Omni）。

---

## 3. Volcengine 火山引擎（ID: `volc`）

**置信度：高（flash 版）；标准版 submit/query 高，`audio.data` 在标准版是否被接受为中（未验证）。**
v0.1 只用 flash 版（单次同步返回），避开 submit+query 轮询。

| 项目 | 值 |
| --- | --- |
| 端点（flash） | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` |
| 端点（标准版） | submit `https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit`；query `.../query` |
| 方法 | `POST`，`application/json` |
| 鉴权（新控制台） | `X-Api-Key: <key>` |
| 鉴权（旧控制台） | `X-Api-App-Key: <appid>` + `X-Api-Access-Key: <token>` |
| 必需头 | `X-Api-Resource-Id`, `X-Api-Request-Id`（UUID，客户端生成）, `X-Api-Sequence: -1`（仅 flash） |
| Resource-Id | flash：`volc.bigasr.auc_turbo`（极速版）；标准版：1.0 大模型 `volc.bigasr.auc`、2.0 大模型 `volc.seedasr.auc` |
| 默认模型名 | 请求体 `request.model_name = "bigmodel"`（资源版本靠 Resource-Id 区分） |
| 音频 | flash：WAV/MP3/OGG OPUS，≤100 MB，≤2 h；`audio.url` 与 `audio.data`（base64）二选一 |
| 响应 | HTTP body 一般是 JSON，**业务状态在响应头 `X-Api-Status-Code`**；文本 `body.result.text` |
| 配置字段 | `apiKey`（新）或 `appKey`+`accessKey`（旧）, `resourceId`, `modelName`?（固定 bigmodel）, `baseURL`, `language` |
| 环境变量 | `VOLCENGINE_API_KEY`（旧：`VOLCENGINE_APP_KEY` + `VOLCENGINE_ACCESS_KEY`） |
| BiBi 默认 | `Prefs.kt:2462` 标准版 endpoint；`VolcAsrModelCatalog.kt` 默认 `doubao_streaming_v2`；flash 引擎见 `VolcFileAsrEngine.kt` |

### 3.1 请求（flash，推荐）

```js
const VOLC_STATUS_OK = '20000000';
/** 注意：language 放在 audio 对象里；format/rate/bits/channel 与 canonical WAV 一致。 */
async function transcribeVolcFlash({ audio, language, config, signal, readKey }) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Api-Key': readKey(),
    'X-Api-Resource-Id': config.resourceId || 'volc.bigasr.auc_turbo',
    'X-Api-Request-Id': crypto.randomUUID(),
    'X-Api-Sequence': '-1',
  };
  const body = {
    user: { uid: config.uid || 'bvi' },
    audio: {
      data: Buffer.from(audio).toString('base64'),
      format: 'wav', rate: 16000, bits: 16, channel: 1,
      ...(language !== 'auto' ? { language: mapVolcLanguage(language) } : {}),
    },
    request: {
      model_name: 'bigmodel',
      enable_itn: true,     // 默认 true
      enable_punc: true,    // 默认 true
      enable_ddc: false,
      // 省略 audio.language 时：中文/英文/中文方言自动识别；
      // 想覆盖 25 语种自动识别则显式开启 enable_auto_lang（与 audio.language 二选一）
      ...(language === 'auto' ? { enable_auto_lang: true } : {}),
    },
  };
  const res = await fetch(`${config.baseURL || 'https://openspeech.bytedance.com'}/api/v3/auc/bigmodel/recognize/flash`, {
    method: 'POST', headers, body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  const status = res.headers.get('X-Api-Status-Code');
  const message = res.headers.get('X-Api-Message') || 'request failed';
  const payload = await res.json().catch(() => null);
  if (!res.ok || status !== VOLC_STATUS_OK) throw new Error(`volc ${status || res.status}: ${message}`);
  const text = String(payload?.result?.text ?? '').trim();
  if (!text) throw new Error('volc: empty transcript (possibly silence)');
  return text;
}
```

`mapVolcLanguage`：`zh → zh-CN`, `yue → yue-CN`, `en → en-US`, `ja → ja-JP`, `ko → ko-KR`,
`de → de-DE`, `fr → fr-FR`, `es → es-MX`, `pt → pt-BR`, `id → id-ID`, `ms → ms-MY`, `th → th-TH`,
`ar → ar-SA`, `fil → fil-PH`, `it → it-IT`, `ru → ru-RU`（官方 language 枚举见 §16）。
省略 `audio.language` 或传空即自动识别。

### 3.2 标准版（submit → query，v0.1 不用）

- submit：同一个 URL 前缀 `/api/v3/auc/bigmodel/submit`，官方示例 body 为
  `{ user: { uid }, audio: { format: "mp3", url: "http://xxx/sample.mp3" }, request: { model_name: "bigmodel", enable_itn: true } }`
  —— **官方字段表把 `audio.url` 标为必填（公网可访问 URL）**，提交音频不超过 512 MB；
  headers 同上但**不带 `X-Api-Sequence`**；响应 200 且 `X-Api-Status-Code: 20000000` 表示提交成功，
  `X-Api-Request-Id` 即任务 ID。极速版（flash）另有官方 HTTP 文档明确 `audio.url` 与
  `audio.data`（base64）**二选一**，所以本插件用 `audio.data` 传本地 WAV；该行为在标准版 submit
  上未验证（见 §18 #1）。
- query：`POST .../query`，body `{}`（空 JSON object），headers 带同一个 `X-Api-Request-Id` 与
  `X-Api-Resource-Id`（2.0 模型 `volc.seedasr.auc`，1.0 模型 `volc.bigasr.auc`）；
  完成后 body 为 `{ audio_info: { duration }, result: { text, utterances[] } }`。
- BiBi 标准版发的是 `audio.data` base64 而不是 `audio.url`——**官方文档未确认标准版接受 base64，
  标未验证**；v0.1 选 flash 版即可完全绕过。
- 轮询间隔建议 500 ms、上限 120 s；query 每次请求也要带 `X-Api-Request-Id`（与任务同值）。

### 3.3 状态码与错误码（响应头 `X-Api-Status-Code`）

**flash 极速版**：成功 `20000000`，`20000003` 是静音（没有检测到人声）；其余 `X-Api-Status-Code`
直接透出 `X-Api-Message`（官方极速版页面没有完整错误码表，完整错误码见官方「错误码查询」页；
社区资料常见 `20000015` 空音频、`20000018` 音频格式不正确，未验证）。**HTTP 429** 表示 QPS/并发超限。

**标准版**官方错误码表：

| Code | 含义 | 说明 |
| --- | --- | --- |
| `20000000` | 成功 | |
| `20000001` | 正在处理中 | 继续轮询 |
| `20000002` | 任务在队列中 | 继续轮询 |
| `20000003` | 静音音频 | 没有检测到人声（视为空文本，不要报错） |
| `45000001` | 请求参数无效 | 缺必需字段 / 字段值无效 / 重复请求 |
| `45000002` | 空音频 | |
| `45000131` | 超过提交速率限制 | 默认半小时最多提交 500 小时音频，降低提交速度 |
| `45000132` | 超过音频大小限制 | 上传音频超过 512 MB |
| `45000151` | 音频格式不正确 | |
| `550xxxx` | 服务内部处理错误 | |
| `55000031` | 服务器繁忙 | 服务过载，无法处理当前请求 |

错误消息在 `X-Api-Message`；`X-Tt-Logid` 是服务端 logid，排障时记录。

### 3.4 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'id', 'ms', 'th', 'ar', 'fil', 'it', 'ru', 'tr', 'vi', 'pl', 'ro', 'uk', 'el', 'nl', 'bn', 'ne']
```

说明：flash 官方 `audio.language` 枚举正好是上面 25 个码（`zh-CN` … `yue-CN`，无 `auto` 码；
自动识别靠省略 `language` 或 `enable_auto_lang`）；`zh` 含多方言、`yue` 单独可选。
`languages` 不必与文档枚举完全一致，但不要列出未支持语言（如 `hi` 未在 flash 文档枚举中出现，需验证后再加）。

### 3.5 坑

- **业务状态在响应头**：HTTP 200 不代表成功，必须读 `X-Api-Status-Code`；`20000003` 是"静音"而不是错误。
- `X-Api-Resource-Id` 必须与端点匹配（flash 用 `volc.bigasr.auc_turbo`；标准版 submit/query 用
  `volc.seedasr.auc` 或 `volc.bigasr.auc`），错配会返回 `45000001` 一类的参数错误。
- `X-Api-Request-Id` 必须每次 UUID 且不重复；服务端可能用于幂等，重试时换新 UUID。
- flash 传本地音频用 `audio.data`（base64）；官方极速版字段表只写了 `url`，但官方另一篇 HTTP 文档
  明确两者二选一——上线前用真实 key + 小 WAV 验证一次 `data` 路径（§18 #1）。若 `data` 被拒，
  只能改用标准版 submit + 公网 URL（v0.1 不可行），因此这一验证优先级高。
- 鉴权头二选一：新控制台 API Key（`X-Api-Key`）与旧控制台 AppKey/AccessKey **不要混发**；
  BiBi 两种都支持（`VolcAuthHeaders.kt`）。
- BiBi 的模型目录以"streaming/large model"命名（`doubao_streaming_v2` 等），文件名引擎的
  Resource-Id 映射由 `VolcAsrModelCatalog` 决定，容易把流式模型资源 ID 用于文件接口——本插件
  固定 `volc.bigasr.auc_turbo`，不要把"模型"暴露给用户选择（v0.1）。
- 官方 flash 输出示例外面包了一层 `{ "headers": {...}, "body": {...} }` 是文档展示形式；实际 HTTP
  响应 body 即 JSON（`result` 在 body 顶层），不要把 `body.body.result` 写进代码。

### 3.6 BiBi 源码参考

- `asr/VolcFileAsrEngine.kt:61-160`：flash 端点、headers、base64 body（`audio.data`）、`result.text` 解析。
- `asr/VolcStandardFileAsrEngine.kt:40-43`：标准版 submit/query URL 常量；`:100-235`：状态码处理与轮询。
- `asr/VolcAuthHeaders.kt:18-50`：新旧鉴权头二选一、`X-Api-Resource-Id`/`X-Api-Request-Id`/`X-Api-Sequence`。
- `asr/VolcAsrModelCatalog.kt:40-85`：模型 → Resource-Id 映射（flash/标准版差异）。
- `store/Prefs.kt:2462`；`ui/settings/compose/screens/AsrVolcengineConfig.kt:136-150`：语言选项。

---

## 4. ElevenLabs（ID: `elevenlabs`）

**置信度：高。** 依据官方 OpenAPI spec（2026-12 抓取）与 API reference。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://api.elevenlabs.io/v1/speech-to-text`（EU 数据中心可换 `https://api.eu.residency.elevenlabs.io`） |
| 方法 | `multipart/form-data` |
| 鉴权 | `xi-api-key: <ELEVENLABS_API_KEY>` |
| 模型 | 必填 `model_id`：`scribe_v3`（推荐）/ `scribe_v2` / `scribe_v2_medical` |
| 音频 | `file` ≤ 5 GB、≥ 100 ms；支持 WAV/MP3/M4A/OGG；可选 `file_format=pcm_s16le_16` 表示文件是 16 kHz 单声道 PCM16 **裸数据**（无 WAV 头） |
| 可选参数 | `language_code`（ISO-639-1/3；省略 = 自动识别）、`secondary_language_codes`、`tag_audio_events`、`num_speakers`（≤32）、`timestamps_granularity`、`diarize`、`no_verbatim`、`keyterms`（≤1000 个，每个 ≤50 字符、≤5 词） |
| 响应 | `{ text, language_code, language_probability, words[], audio_duration_secs?, transcription_id? }`（`language_code` 是 ISO-639-3，如 `eng`/`cmn`） |
| 错误 | 非 2xx + `{ detail: { message } }` 或 `{ detail: "..." }` |
| 配置字段 | `apiKey`, `baseURL`, `model`, `tagAudioEvents?`, `numSpeakers?` |
| 环境变量 | `ELEVENLABS_API_KEY` |
| BiBi 默认 | `ElevenLabsFileAsrEngine.kt:38-90`：`scribe_v3`、`tag_audio_events=false`、`num_speakers=1`、可选 `language_code` |

### 4.1 请求

```js
/** multipart；language 省略即自动识别（不要把 'auto' 传给 language_code）。 */
async function transcribeElevenLabs({ audio, language, config, signal, readKey }) {
  const form = new FormData();
  form.set('model_id', config.model || 'scribe_v3');
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  form.set('tag_audio_events', String(config.tagAudioEvents ?? false));
  form.set('num_speakers', String(config.numSpeakers ?? 1));
  if (language !== 'auto') form.set('language_code', language);   // BCP-47/ISO-639 code
  const res = await fetch(`${config.baseURL || 'https://api.elevenlabs.io'}/v1/speech-to-text`, {
    method: 'POST',
    headers: { 'xi-api-key': readKey() },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.detail?.message || body?.detail || body?.message || 'request failed';
    throw new Error(`elevenlabs ${res.status}: ${msg}`);
  }
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('elevenlabs: empty transcript');
  return text;
}
```

- 优化（可选）：若传递的是 canonical WAV，可以 `audio.subarray(44)` 去掉 44 字节头并以
  `file_format=pcm_s16le_16` + 文件名 `audio.pcm` 上传，省一次容器解析；但这是可选项，WAV 直传即可。
- `timestamps_granularity`、`keyterms`、`webhook` 等 v0.1 不用；`keyterms` 上限 1000 个，每个 ≤5 词。
- 语言码：请求接受 ISO-639-1（如 `zh`、`en`、`ja`）或 3 位码（`cmn`、`eng`）；yue 用 `yue`。
- 响应里的 `language_code` 是 3 位码，和请求的 2 位码不同，不要回填到配置。

### 4.2 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'ru', 'it', 'ar', 'hi', 'id', 'ms', 'nl', 'pl', 'tr', 'vi', 'th', 'uk', 'cs', 'da', 'fi', 'no', 'sv', 'el', 'he', 'ro', 'hu']
```

scribe_v3 官方宣传 90+ 语言；`yue`（粤语）在 BiBi 的语言选项里（`AsrOnlineVendorConfigs.kt` 中 ElevenLabs
列表：`zh,yue,en,ja,ko,de,fr,es,pt,ru,it` + 空 = auto）。不要列 BiBi 列表之外未验证的语种时，
以官方 "supported languages" 页的 3 位码为准。

### 4.3 坑

- `model_id` 必填且必须是 `scribe_*`；漏传会 422。
- 不要传 `language_code: 'auto'`——省略即自动检测；传 `auto` 可能被当成非法语言码。
- 响应 `.words[]` 可能很大；只取 `.text`。
- 免费额度 10k credits/月；超限 401/429，错误体 `detail.status` 区分。
- 5 GB 是文件上限，不是时长上限；v0.1 录音远小于此。

### 4.4 BiBi 源码参考

- `asr/ElevenLabsFileAsrEngine.kt:33-90`：`SCRIBE_MODEL` 常量、multipart 构造、`language_code` 可选、`tag_audio_events=false`、`num_speakers=1`。
- `ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：ElevenLabs 语言选项列表。

---

## 5. OpenAI（ID: `openai`）

**置信度：高。** 官方 Audio API（2026-12 抓取）：`gpt-transcribe` 为推荐模型；`gpt-4o-transcribe` /
`gpt-4o-mini-transcribe` 标记 deprecation（shutdown 2027-02-26）；`whisper-1` 亦 deprecated。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://api.openai.com/v1/audio/transcriptions`；兼容第三方 baseURL（本插件必须可配） |
| 方法 | `multipart/form-data` |
| 鉴权 | `Authorization: Bearer <OPENAI_API_KEY>` |
| 模型 | 推荐 `gpt-transcribe`（2026-07-29 发布）；`gpt-live-transcribe` 只用于 Realtime 实时会话（本插件不用）；`gpt-4o-transcribe` / `gpt-4o-mini-transcribe` / `whisper-1` 已 deprecation，2027-02-26 关停 |
| 音频 | mp3/mp4/mpeg/mpga/m4a/wav/webm（`gpt-transcribe` 官方列表，不含 flac/ogg）；**文件 ≤ 25 MB** |
| 可选参数 | `gpt-transcribe` 用 `languages[]`（每项 ISO-639-1 或选定 ISO-639-3 / `zh-cn` 等 locale）；老模型用 `language`（ISO-639-1）。二者**不要同时发**。另有 `prompt`、`keywords[]`、`response_format`、`temperature`、`stream` |
| 响应 | `{ text, languages: [{ code }], usage? }`（`languages` 是**检测到的**语种，可能为空数组；`verbose_json` 才含 segments） |
| 错误 | 非 2xx + `{ "error": { "message", "type", "code" } }`；已关停模型会返回 404（提示模型 deprecated） |
| 配置字段 | `apiKey`, `baseURL`, `model`, `prompt?`, `useCompletions?`（兼容无 transcriptions 端点的第三方） |
| 环境变量 | `OPENAI_API_KEY` |
| BiBi 默认 | `Prefs.kt:2482-2483`：endpoint + `gpt-4o-mini-transcribe`（**过时**）；`OpenAiFileAsrEngine.kt` 另有 chat/completions 兼容模式 |

### 5.1 请求

```js
/** multipart；language 省略 = 自动识别；response_format 用 json 即可。 */
async function transcribeOpenAi({ audio, language, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = config.model || 'gpt-transcribe';
  const form = new FormData();
  form.set('model', model);
  form.set('response_format', 'json');
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  // gpt-transcribe 用 languages[]（可单值）；老模型用 language。两者不要同时发。
  if (language !== 'auto') {
    if (model.startsWith('gpt-transcribe')) form.append('languages[]', language);
    else form.set('language', language);   // ISO-639-1
  }
  if (config.prompt) form.set('prompt', config.prompt);
  const res = await fetch(`${base}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readKey()}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`openai ${res.status}: ${body?.error?.message || 'request failed'}`);
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('openai: empty transcript');
  return text;
}
```

- `gpt-transcribe` 用 `languages[]`（可多值），老模型用 `language`；**不要同时发两者**（迁移最常见
  错误，官方明说 `languages` replaces `language`）。适配器按模型名前缀分支即可。
- 请求语言码格式：ISO-639-1（`en`/`zh`）、选定的 ISO-639-3（`eng`/`spa`/**`yue`**/`cmn`）、
  以及中文 locale（`zh-cn`/`zh-tw`/`zh-hk`）。因此 `yue` 在 `gpt-transcribe` 上是**明确支持**的。
- 响应 `languages` 是检测结果（如 `[{code:"fr"}]`），不保证非空；不要拿它当请求语言的回执。
- 音频格式比 Whisper 时代更窄（见上表）：`gpt-transcribe` 不接受 flac/ogg；WAV 没问题。
- `keywords[]` 每项单行，不能包含 `<`、`>`、回车或换行，否则整个请求会被 400 拒绝；
  `prompt` 也有长度上限。
- 兼容模式（`useCompletions`）：`POST {base}/chat/completions`，body
  `{ model, messages:[{role:'user', content:[{type:'input_audio', input_audio:{data: base64, format:'wav'}}, {type:'text', text: prompt}]}] }`，
  响应 `choices[0].message.content`。用于只提供 chat/completions 的 OpenAI 兼容网关，v0.1 可选。
- **不能照抄 BiBi 默认模型**：`gpt-4o-mini-transcribe` 已 deprecated；默认用 `gpt-transcribe`。
- 流式（`stream=true`）最终事件 `transcript.text.done` 带 `text` 与 `languages`；v0.1 不用流式。

### 5.2 语言能力（`info.languages` 建议）

`gpt-transcribe` 支持"ISO-639-1 + 选定 ISO-639-3 + 中文 locale"（官方只列格式与示例，未给完整
语言表）；`yue`/`cmn` 是明确示例。保守列表：

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms', 'th', 'vi', 'tr', 'nl', 'pl', 'uk', 'cs', 'sv', 'da', 'fi', 'no', 'el', 'he', 'ro', 'hu']
```

说明：`info.languages` 与模型强相关——v0.1 若允许换模型，设置页语言列表应按模型切换（或固定
默认 `gpt-transcribe`）。中文 locale 变体（`zh-cn`/`zh-tw`/`zh-hk`）如需细分，可在设置页作为
额外选项暴露，但统一码只保留 `zh`。

### 5.3 坑

- **25 MB 硬上限**（所有格式合计）；16 kHz mono WAV 约 32 KB/s，2 min ≈ 3.8 MB，安全。
- 第三方 OpenAI 兼容端点常常只实现 `whisper-1` + multipart，或只实现 chat/completions；baseURL、
  model、`useCompletions` 必须都可配。
- `language` 只传 ISO-639-1 两位码；传 `zh-CN` 会被 400（未验证但官方枚举是两位码）。
- 错误体是 `{error:{message}}`；部分兼容网关返回 `{message}` / 纯文本，解析要兜底。
- 老模型 deprecation 日期在 2027-02-26，v0.1 就应默认 `gpt-transcribe`，避免上线即倒计时。

### 5.4 BiBi 源码参考

- `asr/OpenAiFileAsrEngine.kt:213-262`：multipart（`model`、`file`、`response_format=json`、`prompt?`、`language?`）、Bearer、错误提取。
- `asr/OpenAiFileAsrEngine.kt:39-90`：chat/completions 兼容模式 body（`input_audio` base64）与响应解析。
- `store/Prefs.kt:2482-2483`：endpoint / 默认模型（已过时）。
- `ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：语言选项。

---

## 6. OpenRouter（ID: `openrouter`）

**置信度：高。** 官方 STT 文档（2026-12）确认 JSON base64 请求体与 OpenAI 兼容 multipart 两种模式。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://openrouter.ai/api/v1/audio/transcriptions` |
| 方法 | JSON（推荐）或 multipart（OpenAI 兼容） |
| 鉴权 | `Authorization: Bearer <OPENROUTER_API_KEY>` |
| 模型 | 必填，带厂商前缀，例如 `openai/gpt-transcribe`、`openai/whisper-large-v3`、`qwen/qwen3-asr-1.7b`、`qwen/qwen3-asr-0.6b`、`google/gemini-3.5-transcribe` 等（实际可用列表随目录变化，应允许用户手填） |
| 音频 | JSON：`input_audio.data` 为**裸 base64**（非 data URI），`input_audio.format` 必填（`wav`/`mp3`/`flac`/`m4a`/`ogg`/`webm`/`aac`）；multipart：≤25 MB |
| 可选参数 | `language`（ISO-639-1）、`prompt`、`temperature`、`response_format`（json/verbose_json）、`timestamp_granularities`、`provider`、`diarize`、`keyterms`、`user`、`session_id` |
| 响应 | `{ text, usage? }`；`verbose_json` 时含 `segments`/`words` |
| 错误 | 非 2xx + `{ error: { message, code } }` |
| 配置字段 | `apiKey`, `baseURL`, `model` |
| 环境变量 | `OPENROUTER_API_KEY` |
| BiBi 默认 | `Prefs.kt:2486-2487`：endpoint + `qwen/qwen3-asr-flash-2026-02-10`（**当前模型目录已无此 slug**）；`OpenRouterFileAsrEngine.kt:110-165` |

### 6.1 请求

```js
/** JSON + 裸 base64；language 省略 = 自动识别。 */
async function transcribeOpenRouter({ audio, language, config, signal, readKey }) {
  const base = (config.baseURL || 'https://openrouter.ai/api').replace(/\/+$/, '');
  const payload = {
    model: config.model || 'qwen/qwen3-asr-1.7b',
    input_audio: { data: Buffer.from(audio).toString('base64'), format: 'wav' },
  };
  if (language !== 'auto') payload.language = language;
  const res = await fetch(`${base}/v1/audio/transcriptions`, {   // base 已含 /api
    method: 'POST',
    headers: { Authorization: `Bearer ${readKey()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`openrouter ${res.status}: ${body?.error?.message || 'request failed'}`);
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('openrouter: empty transcript');
  return text;
}
```

- 模型中带 `vendor/` 前缀；漏前缀会 400（`"model": "qwen3-asr-1.7b"` 无效）。
- 上游各 provider 的请求超时约 60 s，长音频会被上游切断（OpenRouter 文档建议超长音频分段/用
  文件上传接口）。v0.1 录音 2 min 内一般无问题，但错误信息要能透出「upstream timeout」。
- multipart 兼容模式：`file` + `model`（OpenAI SDK 可直接指向 `https://openrouter.ai/api/v1`）；
  v0.1 用 JSON 即可，multipart 作为不支持 JSON 的代理回退。

### 6.2 语言能力（`info.languages` 建议）

语言能力**由所选模型决定**，端点不校验。默认模型建议 `qwen/qwen3-asr-1.7b`（多语种、便宜、快），
保守列表：

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms', 'th', 'vi', 'tr', 'nl', 'pl', 'cs', 'sv', 'da', 'fi', 'fil', 'fa', 'el', 'hu', 'mk', 'ro']
```

默认模型 `qwen/qwen3-asr-1.7b` 的语言集合来自 Qwen3-ASR 官方模型卡：30 种语言（含 `yue`、`fil`、
`fa` 等）+ 中文方言；语种由模型自动识别，OpenRouter 端点不校验。若用户换成
`openai/whisper-large-v3` 等，能力更广；v0.1 不动态计算，语言列表取默认模型的集合，设置页提示
「换模型可能改变支持语言」。

### 6.3 坑

- BiBi 默认 slug `qwen/qwen3-asr-flash-2026-02-10` 已不在当前目录（OpenRouter `/models` 里是
  `qwen/qwen3-asr-1.7b`、`qwen/qwen3-asr-0.6b`）；照抄会 404，必须更新默认值。
- `input_audio.data` 是**裸 base64**；传 `data:audio/wav;base64,...` 会解析失败。
- `format` 不传会 400；WAV 用 `wav`（不是 `audio/wav`）。
- 25 MB 限制按 base64 后的请求体算（文档写 inline/multipart 均 25 MB），2 min WAV 约 5 MB base64，安全。
- 该端点聚合第三方，偶发 429/502；重试 1 次即可，不要无限重试。

### 6.4 BiBi 源码参考

- `asr/OpenRouterFileAsrEngine.kt:59-64`：endpoint/默认模型常量。
- `asr/OpenRouterFileAsrEngine.kt:104-124`：JSON body（`input_audio.data/format`）。
- `asr/OpenRouterFileAsrEngine.kt:145-165`：`choices`/`text` 解析与错误提取。
- `store/Prefs.kt:2486-2487`。

---

## 7. DashScope / 阿里云百炼（ID: `dashscope`）

**置信度：高。** 官方文档（阿里云百炼、千问 AI 平台、Qwen Cloud）确认端点、body、`output.text`、
5 min 上限。注意 2026 年域名有迁移，旧 `dashscope.aliyuncs.com` 与新工作空间域名并存。

| 项目 | 值 |
| --- | --- |
| 端点（非实时，默认） | `POST https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation`（北京）；新加坡 `https://dashscope-intl.aliyuncs.com/...` |
| 端点（新域名） | `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com` / `https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com` / `https://maas.qianwenaiapi.com`（CN） / `https://maas.qwencloudapi.com`（INTL） |
| 端点（OpenAI 兼容） | `{origin}/compatible-mode/v1/chat/completions`（qwen3-asr-flash、Omni 模型） |
| 方法 | `POST application/json`；HTTP 同步需 `X-DashScope-SSE: disable`（否则默认 SSE 流式返回） |
| 鉴权 | `Authorization: Bearer <DASHSCOPE_API_KEY>` |
| 默认模型 | `qwen-audio-3.1-asr-flash`（2026-10 起官方推荐短音频模型）；BiBi 默认 `qwen-audio-3.0-asr-flash` |
| 其他模型 | `qwen-audio-3.0-asr-flash`、`fun-asr-flash-2026-06-15`、`qwen3-asr-flash`、`qwen3.5-omni-flash`、`qwen3.8-omni-flash`、`qwen3.5-omni-plus`（Omni 走 compat chat） |
| 音频 | 同步接口 `data:audio/wav;base64,...` 或公网 URL；`parameters.format` 必须与音频一致（`wav`），`sample_rate` 可传 `"16000"`；WAV 直接可用 |
| 时长/体积 | qwen-audio / fun-asr 系列 ≤ 5 min、≤ 2 GB；`qwen3-asr-flash` ≤ 5 min、≤ 10 MB；长音频用 filetrans（需要公网 URL，v0.1 不适用） |
| 响应 | `output.text`（同步）；OpenAI 兼容路径 `choices[0].message.content` |
| 错误 | 非 2xx + `{ code, message, request_id }`；部分 200 但 `output` 为空（风控/静音） |
| 配置字段 | `apiKey`, `baseURL`（必配，默认北京 legacy）, `model`, `languageHints?`（≤4 个）, `keepDialect?`, `disfluencyRemoval?`, `vocabulary?` |
| 环境变量 | `DASHSCOPE_API_KEY` |
| BiBi 默认 | `Prefs.kt:2509-2520` 模型常量；`DashScopePrefsCompat.kt:31-40` 新域名；`DashscopeFileAsrEngine.kt` 三分支 |

### 7.1 请求（qwen-audio / fun-asr，同步）

```js
/** canonical WAV → data URI；5 min 以内。language 用 language_hints（≤4）。 */
async function transcribeDashScope({ audio, language, config, signal, readKey }) {
  const origin = (config.baseURL || 'https://dashscope.aliyuncs.com').replace(/\/+$/, '');
  const parameters = { format: 'wav', sample_rate: '16000' };
  if (language !== 'auto') parameters.language_hints = [mapDashScopeLanguage(language)];
  if (config.keepDialect) parameters.keep_dialect = true;                 // 3.1 专属
  if (config.disfluencyRemoval) parameters.disfluency_removal_enabled = true;
  const body = {
    model: config.model || 'qwen-audio-3.1-asr-flash',
    input: { messages: [{ role: 'user', content: [{
      type: 'input_audio',
      input_audio: { data: `data:audio/wav;base64,${Buffer.from(audio).toString('base64')}` },
    }] }] },
    parameters,
  };
  const res = await fetch(`${origin}/api/v1/services/aigc/multimodal-generation/generation`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${readKey()}`,
      'Content-Type': 'application/json',
      'X-DashScope-SSE': 'disable',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`dashscope ${res.status}: ${payload?.message || payload?.code || 'request failed'}`);
  const text = String(payload?.output?.text ?? '').trim();
  if (!text) throw new Error('dashscope: empty transcript');
  return text;
}
```

- `mapDashScopeLanguage`：官方 `language_hints` 枚举为 `zh, en, ja, de, ko, ru, fr, pt, ar, it, es`
  （BiBi 语言选项一致，另含可空 auto）；方言靠模型自动识别 + `keep_dialect: true`（3.1 专属），
  没有 `yue` 提示码。qwen-audio-3.1-asr-flash 默认把方言转成普通话，只有 `keep_dialect` 才保留
  方言表达；**开启说话人分离后 `keep_dialect` 与 `language_hints` 都不生效**。
- 说话人分离（可选）：`parameters.speaker_diarization_enabled: true`，结果在
  `output.sentences[].speaker_id`；v0.1 不需要。
- 请求体输入已验证支持 **URL 或 Base64 Data URI**（官方限制表原文），所以 data URI 路径可用；
  音频格式官方列表含 wav/mp3/m4a/mkv 等，`format`/`sample_rate` 与实际文件一致即可。
- `qwen3-asr-flash` 仍可用但为旧代（官方推荐 3.1；new 5 min / 10 MB 限制），`fun-asr-flash-2026-06-15`
  是官方短音频替代（≤2 GB / 5 min、按秒计费）。v0.1 默认 3.1，模型可配。
- **qwen3-asr-flash / Omni 走 OpenAI 兼容路径**（BiBi 对这两类分别处理）：
  `POST {origin}/compatible-mode/v1/chat/completions`，
  `messages[0].content = [{type:'input_audio', input_audio:{data:<dataURI>}}]`，
  顶层可选 `asr_options: { language, enable_itn }`；响应 `choices[0].message.content`。
  官方 REST 同步（非实时）也可用 DashScope 原生 body：`content:[{ audio: "data:audio/wav;base64,..." }]`
  + `parameters.asr_options`（BiBi 形状），两种二选一，v0.1 统一用 multimodal-generation 一条路径，
  仅 Omni 模型时切 compat。
- filetrans 异步接口要求公网 `file_url`（v0.1 不适用）；`qwen3-asr-flash-filetrans` 可达 12 h。

### 7.2 响应与错误

- 成功：`{ request_id, output: { text: "...", sentence?: {...} }, usage: { duration } }`。
- 错误：HTTP 4xx/5xx，body `{ code: "InvalidParameter", message: "...", request_id }`；
  常见：`InvalidApiKey`（401）、`Arrearage`（欠费）、`Throttling`（429）、
  `InvalidParameter`（模型/参数不匹配，比如把 3.1 的 `keep_dialect` 发给不支持模型）。
- `output.choices` 形状只出现在 Omni/部分模型；按 `output.text` 兜底，不要假设永远是 string
  （官方示例里 qwen3-omni 返回 `output.choices[0].message.content[{text}]`）。

### 7.3 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'th', 'vi', 'tr', 'ms', 'fil', 'nl', 'pl', 'uk', 'cs', 'da', 'fi', 'no', 'sv', 'el', 'he', 'ro', 'hu']
```

qwen-audio-3.0/3.1 支持 30 语种 + 中文七大方言（详见 §16）；qwen3-asr-flash 为 11 语种。
v0.1 用默认 qwen-audio-3.1-asr-flash，列 30 语种 + `auto` 即可；`yue` 建议保留（粤语口音可识别，
`keep_dialect` 语义是"保留方言用词"，不是语言选择）。

### 7.4 坑

- **同步调用显式带 `X-DashScope-SSE: disable`**：官方示例就是如此；只有 `enable` 才开启 SSE
  流式（流式时 `output.text` 是累计文本，需要替换而不是拼接）。漏了 `disable` 在多数模型上仍返回
  JSON，但为与官方示例一致、避免个别模型默认流式，建议保留该头（BiBi 同做法）。
- 域名迁移：官方新文档用工作空间域名（`{WorkspaceId}.cn-beijing.maas.aliyuncs.com`），BiBi 用
  `maas.qianwenaiapi.com` / `maas.qwencloudapi.com`，旧 `dashscope.aliyuncs.com` 仍可用但属 legacy；
  **baseURL 必须可配**，默认值建议 legacy 北京 + 文档提示可换。
- `parameters.format`/`sample_rate` 与音频不一致会报错或识别乱码；canonical WAV 用 `wav`/`16000`。
- 5 min 上限是硬限制；录音超时服务层应先拦截（或 adapter 抛「音频超过 5 分钟」可读错误）。
- 不同模型参数不通用：`keep_dialect`、`disfluency_removal_enabled`、`speaker_diarization_enabled`
  仅 3.1 支持；对 3.0/qwen3 模型发送可能报参数错误。v0.1 默认 3.1，参数随模型白名单控制。
- 模型名会随版本演进（3.0 → 3.1 → 3.5/3.8），默认值写死会过时；允许用户填模型。
- 阿里云 key 分地域（北京/新加坡不通用）；错误不明显时先查 key 与 baseURL 是否同地域。

### 7.5 BiBi 源码参考

- `asr/DashscopeFileAsrEngine.kt:123-182`：multimodal-generation 同步路径（`output.text`）。
- `asr/DashscopeFileAsrEngine.kt:486-533`：请求体（data URI + `parameters.format/sample_rate/language_hints`）。
- `asr/DashscopeFileAsrEngine.kt:535-572`：qwen3-asr-flash 的 `asr_options` body 分支。
- `asr/DashscopeFileAsrEngine.kt:429-484`：Omni 的 compatible-mode chat 分支。
- `store/DashScopePrefsCompat.kt:31-40`：新域名常量与路径。
- `store/Prefs.kt:2509-2520`：模型常量；`ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：语言选项（zh,en,ja,de,ko,ru,fr,pt,ar,it,es + 空）。

---

## 8. DeepSeek（ID: `deepseek`）

**置信度：高。** 官方 2026-11-13 起提供异步语音识别（文件转写）API，HTTP 规格明确，是 14 家里最"即插即用"的语音转写接口之一；但**限制也最紧**：8 MiB / 120 s。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://api.deepseek.com/v1/tools/asr` |
| 方法 | `multipart/form-data` |
| 鉴权 | `Authorization: Bearer <DEEPSEEK_API_KEY>` |
| 模型 | 无模型参数（接口固定后端，支持中英日韩德法西葡意俄阿等 20 语种自动识别） |
| 音频 | WAV（16-bit PCM，采样率 8/16/22.05/24/32/44.1/48 kHz）或 Ogg Opus；**单声道或双声道（只转写左声道）**；≤ 8 MiB、≤ 120 s |
| 可选参数 | 无语言/热词参数；multipart 只有 `file` |
| 响应 | `{ "request_id": "...", "text": "...", "duration_ms": 12345 }` |
| 错误 | 400 参数错误 / 408 处理超时 / 413 文件过大 / 429 限流 / 503 服务繁忙 / 504 超时 |
| 配置字段 | `apiKey`, `baseURL`（默认官方；兼容代理） |
| 环境变量 | `DEEPSEEK_API_KEY` |
| BiBi 默认 | `DeepSeekFileAsrEngine.kt:33-102`；`PrefsAsrVendorFields.kt:134-136` 只有一个 credential 字段 |

### 8.1 请求

```js
/** multipart 只有 file；没有 language/model 参数，自动识别。 */
async function transcribeDeepSeek({ audio, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const form = new FormData();
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  const res = await fetch(`${base}/v1/tools/asr`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readKey()}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`deepseek ${res.status}: ${body?.error?.message || body?.message || 'request failed'}`);
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('deepseek: empty transcript');
  return text;
}
```

- **multipart 直接发 canonical WAV 即可**（16 kHz 在支持列表内；官方示例就是 WAV）。
- 双声道时官方只识别左声道（`left channel only`）；本插件始终单声道，无需处理。
- 上传需在 10 分钟内完成（超时 408）；识别本身也可能超时（504）。HTTP 客户端超时给 120 s 足够。
- 并发上限 50/账号，超过 429；v0.1 单用户不会触及。
- 计费按音频时长（官方刊例 0.78 元/小时，限时 5 折）。

### 8.2 错误码

| HTTP | 含义 | 建议提示 |
| --- | --- | --- |
| 400 | 参数错误（如 format 不对/缺 file） | 显示 body 的 error.message |
| 408 | 上传未在 10 分钟内完成 | 检查网络/文件大小后重试 |
| 413 | 文件过大（>8 MiB） | 录音过长或码率过高 |
| 429 | 账号并发请求数超过上限（50） | 稍后重试 |
| 503 | 服务繁忙 | 稍后重试 |
| 504 | 网关超时 | 稍后重试 |

### 8.3 语言能力（`info.languages` 建议）

官方自动识别列表（20 种 + 中文方言）：`zh`（含粤语等方言）、`yue`、`en`、`ja`、`ko`、`de`、`fr`、
`es`、`pt`、`it`、`ru`、`ar`、`hi`、`id`、`vi`、`th`、`tr`、`ms`、`fil`、`pl`、`hu`。

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'vi', 'th', 'tr', 'ms', 'fil', 'pl', 'hu']
```

接口没有 language 参数，选择只影响 UX 与提示；自动识别准确率官方称较高。

### 8.4 坑

- 8 MiB 是**文件**上限，不是 base64；canonical WAV 2 min ≈ 3.8 MiB，安全；但 4 min 会超。
  服务层 120 s 录音上限与此正好吻合。
- 只接受 WAV/Ogg Opus；传 MP3/M4A 会 400（不要照搬"支持常见格式"的假设）。
- 没有 language 参数——若用户选 `ja` 而音频实际是中文，接口仍按内容识别，不会强制语种。
- 该 API 与 DeepSeek LLM 共用 key 和余额；欠费错误可能表现为 401/402（以官方错误体为准）。
- 官方 endpoint 是 `/v1/tools/asr`，不是 `/v1/audio/transcriptions`；第三方代理可能路径不同，
  baseURL 可配时要允许填完整前缀。

### 8.5 BiBi 源码参考

- `asr/DeepSeekFileAsrEngine.kt:33`：endpoint 常量 `https://api.deepseek.com/v1/tools/asr`。
- `asr/DeepSeekFileAsrEngine.kt:66-102`：multipart（只 `file`）、Bearer、`.text` 解析。
- `store/PrefsAsrVendorFields.kt:134-136`：唯一配置字段是 API key（与"接口无参数"一致）。
- `ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：DeepSeek 无语言/模型配置项。

---

## 9. Google Gemini（ID: `gemini`）

**置信度：高。** 官方「Audio transcription」页（2026-12）明确：转写走 **Interactions API**
（`POST /v1beta/interactions`），模型 `gemini-3.5-transcribe`；响应取 `outputs[].text`（SDK 为
`output_text`）。旧的「提示词 + gemini-2.5-flash / generateContent」模式仍可用但不推荐。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://generativelanguage.googleapis.com/v1beta/interactions` |
| 方法 | `application/json`，inline base64（小文件）或 Files API（大文件） |
| 鉴权 | `x-goog-api-key: <GEMINI_API_KEY>`（也接受 `?key=`） |
| 模型 | `gemini-3.5-transcribe`（推荐）；`gemini-3.5-transcribe-live` 仅 Live API（本插件不用） |
| 音频 | inline：`input:[{type:'audio',data:base64,mime_type:'audio/wav'}]`，单请求 ≤100 MB；也支持 Files API URI / 公网 URL（≤15 MB） |
| 时长 | 单次 ≤60 min；开启说话人分离/词级时间戳时 ≤30 min；**超限会被静默截断且仍返回 completed** |
| 可选参数 | `generation_config.transcription_config`：`language_codes`（BCP-47 数组，空 = 自动）、`mode`（`"smart"` 或 `{type:'verbatim', timestamp_granularities, diarization_mode}`）、`custom_vocabulary`（≤1000，与 diarization/timestamps 互斥）、`source_text`（smart 语音编辑用） |
| 响应 | `outputs[].text`（整段；SDK `output_text`）；`steps[].content[]` 里也可能带 `text` 与 `annotations` |
| 错误 | 非 2xx + `{ error: { code, message, status } }`；413 `Request too large` |
| 配置字段 | `apiKey`, `baseURL`, `model`, `mode?`（smart/verbatim，默认 smart）, `customVocabulary?` |
| 环境变量 | `GEMINI_API_KEY` |
| BiBi 默认 | `Prefs.kt:2524-2526`：`https://generativelanguage.googleapis.com/v1beta`、`gemini-2.5-flash`（旧提示词模式）、transcribe 模式默认 `gemini-3.5-transcribe`；`GeminiFileAsrEngine.kt` 同时有 generateContent 与 interactions 两套实现 |

### 9.1 请求（Interactions，推荐）

```js
/** Interactions + inline base64；transcription_config 控制语言/模式。 */
async function transcribeGemini({ audio, language, config, signal, readKey }) {
  const base = (config.baseURL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const model = config.model || 'gemini-3.5-transcribe';
  const transcriptionConfig = { mode: config.mode || 'smart' };  // 服务端默认 verbatim
  if (language !== 'auto') transcriptionConfig.language_codes = [mapGeminiLanguage(language)];
  if (config.customVocabulary?.length) transcriptionConfig.custom_vocabulary = config.customVocabulary;
  const payload = {
    model: `models/${model}`,
    input: [{ type: 'audio', data: Buffer.from(audio).toString('base64'), mime_type: 'audio/wav' }],
    generation_config: { transcription_config: transcriptionConfig },
  };
  const res = await fetch(`${base}/interactions`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': readKey(),
      'Content-Type': 'application/json',
      'Api-Revision': '2026-05-20',          // 官方 REST 示例带的版本头
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`gemini ${res.status}: ${body?.error?.message || 'request failed'}`);
  const fromOutputs = (body?.outputs ?? []).filter((o) => o?.type === 'text' || o?.text).map((o) => o?.text ?? '').join('');
  const fromSteps = (body?.steps ?? []).flatMap((st) => st?.content ?? []).map((c) => c?.text ?? '').join('');
  const text = String(fromOutputs || fromSteps).trim();
  if (!text) throw new Error('gemini: empty transcript');
  return text;
}
```

- 官方 REST 示例的 `model` 是 `models/gemini-3.5-transcribe`，**带 `models/` 前缀**；SDK 可只传模型名。
- `input` 数组可以混合 `{type:'text'}` 与音频；v0.1 只传音频。
- inline 走 `{type:'audio', data:<base64>, mime_type:'audio/wav'}`（与官方「inline base64」文档一致）；
  大文件/长音频用 Files API：先 `POST /upload/v1beta/files` 拿 `uri`，再
  `input:[{type:'file', file_uri: uri}]`（官方 transcribe 示例）或 `{type:'audio', uri, mime_type}`。
- `mode`：服务端默认 `verbatim`（逐字，保留语气词）；**smart** 会去口头语、自动标点/改写/列表化，
  更适合输入法场景（注意 smart 会做"语音编辑"，可能改变原话）。开启 `timestamp_granularities`
  或 `diarization_mode` 必须用 `verbatim`，且二者与 `custom_vocabulary` 互斥。
- `language_codes` 传空数组 = 自动检测（可跨语种 code-switch）；传具体 BCP-47 提升准确率。
- 时间戳/说话人 v0.1 不用；词级时间戳会降低转写准确率（官方提示）。
- 旧模式：`generateContent` + 提示词（`gemini-2.5-flash` / `gemini-3-flash`）仍可跑，但结果可能带
  解释性文字；`generationConfig.audioTranscriptionConfig`（camelCase）是另一端点的形状，
  **官方 3.5-transcribe 文档不推荐/未展示**，v0.1 不实现，仅作为 baseURL 兼容性备注。

### 9.2 响应与错误

- 成功：优先取 `outputs[].text`（REST 原始响应）/ SDK 的 `output_text`；raw REST 也可能是
  `steps[].content[].text`。两者都兜底拼接。
- 开启 timestamps/diarization 时，`steps[].content[].annotations[]` 里有 `word_info`
  （`speaker`、`start_offset`/`end_offset`、`text`）；v0.1 忽略。
- 错误：`{ error: { code: 400/401/403/404/413/429/500, message, status } }`；
  400 常见 "API key not valid"、"Model not found"；403 无模型权限；429 配额；
  413 inline 请求过大（换 Files API）。
- **超时长静默截断**：>60 min（或开 diar/timestamps 时 >30 min）不会报错，而是截断后返回
  `status:"completed"`；适配器应在调用前用 WAV 估算时长并拦截。
- 语言检测：响应本身不返回检测语种（`outputs` 只有 text）；不要指望从响应回填语言。

### 9.3 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms', 'th', 'vi', 'tr', 'nl', 'pl', 'uk', 'cs', 'sv', 'da', 'fi', 'no', 'el', 'he', 'ro', 'hu', 'fil', 'fa', 'bn', 'ta', 'te', 'ur']
```

官方 85+ locales，完整 BCP-47 表见 <https://ai.google.dev/gemini-api/docs/transcribe#supported-languages>。
常用映射：`zh → cmn-Hans-CN`、`yue → yue-Hant-HK`、`en → en-US`、`ja → ja-JP`、`ko → ko-KR`、
`es → es-419`（官方表只有 `es-419`/`es-US`，**没有 `es-ES`**）、`pt → pt-BR`、`ar → ar-EG`、
`no → nb-NO`、`fil → fil-PH`。设置页可提供「自定义 BCP-47」字段兜底。

### 9.4 坑

- **端点别写成 `:generateContent`**：3.5-transcribe 官方路径是 `/v1beta/interactions`；
  用错端点会 400/404 或返回非转写文本。
- `model` 在 interactions body 里带 `models/` 前缀（`models/gemini-3.5-transcribe`）。
- 传 `language_codes: ['auto']` 会 400；省略或传 `[]` 才是自动检测。
- **smart 模式会改写内容**（去语气词、合并自我纠正、列表化），做"逐字稿"时改 `verbatim`；
  但输入法场景 smart 更符合预期，默认值应显式写清楚。
- `custom_vocabulary`（≤1000）与说话人分离/词级时间戳互斥，开了会被 API 拒绝。
- inline 单请求 ≤100 MB（body 含 base64）；2 min WAV ≈ 5 MB base64，安全。
- `Api-Revision: 2026-05-20` 出现在官方 REST 示例里，带上更稳（不带通常也可以，未验证差异）。
- 免费层与付费层模型权限不同；403 时提示用户检查结算账号。

### 9.5 BiBi 源码参考

- `asr/GeminiFileAsrEngine.kt:81-110`：generateContent 端点/模型（`gemini-2.5-flash` 旧模式）。
- `asr/GeminiFileAsrEngine.kt:137-217`：transcribe 模型 + `interactions` 请求（`generation_config.transcription_config`）。
- `asr/GeminiFileAsrEngine.kt:273-317`：`buildGeminiRequestBody`（inline_data、thinking 开关）。
- `asr/GeminiFileAsrEngine.kt:337-360`：endpoint/model URL 归一化。
- `store/Prefs.kt:2524-2526`：endpoint / 默认模型 / transcribe 模型常量。
- `ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：transcribe 语言选项（空 = auto、`cmn-Hans-CN`、`yue-Hant-HK`、`en-US`、`ja-JP`、`ko-KR`、自定义）。

---

## 10. 小米 MiMo（ID: `mimo`）

**置信度：高。** 官方 API 文档确认 chat/completions + `input_audio` + `asr_options` 的转写方式。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://api.xiaomimimo.com/v1/chat/completions`；Token Plan 另有 `https://api-token-plan-cn.xiaomimimo.com/v1/chat/completions`、`...-sgp...`、`...-ams...` |
| 方法 | `application/json` |
| 鉴权 | `api-key: <MIMO_API_KEY>`（官方文档主用）；也接受 `Authorization: Bearer <key>` |
| 模型 | `mimo-v2.5-asr`（ASR 模型）；`mimo-v2.5`（音频理解，需提示词） |
| 音频 | `input_audio.data` 为 data URI（`data:audio/wav;base64,...`），`format: 'wav'`；**仅 wav/mp3**；base64 ≤ 10 MB |
| 可选参数 | `asr_options.language`：`auto` / `zh` / `en`（仅这三个）；`thinking: {type:'disabled'}`（仅音频理解模型） |
| 响应 | `choices[0].message.content`（字符串） |
| 错误 | 非 2xx + `{ error: { message } }` 或 `{ message }` |
| 配置字段 | `apiKey`, `baseURL`, `model`, `endpointPreset?`（paygo/token-plan） |
| 环境变量 | `MIMO_API_KEY` |
| BiBi 默认 | `Prefs.kt:2490,2500-2506`：endpoint 与 `mimo-v2.5-asr`、预设端点、`language` 默认 `auto`；`MiMoFileAsrEngine.kt:80-235` |

### 10.1 请求

```js
/** chat/completions + data URI；asr_options.language 只有 auto/zh/en。 */
async function transcribeMiMo({ audio, language, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.xiaomimimo.com/v1').replace(/\/+$/, '');
  const asrLanguage = language === 'zh' || language === 'en' ? language : 'auto';
  const payload = {
    model: config.model || 'mimo-v2.5-asr',
    messages: [{
      role: 'user',
      content: [{
        type: 'input_audio',
        input_audio: { data: `data:audio/wav;base64,${Buffer.from(audio).toString('base64')}` },
      }],
    }],
    asr_options: { language: asrLanguage },
  };
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'api-key': readKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`mimo ${res.status}: ${body?.error?.message || body?.message || 'request failed'}`);
  const text = String(body?.choices?.[0]?.message?.content ?? '').trim();
  if (!text) throw new Error('mimo: empty transcript');
  return text;
}
```

- 音频输入两种方式（官方文档）：data URL（`data:audio/wav;base64,...`）时 `format` 可省略；
  纯 base64 时 **`format` 必填**（`wav`/`mp3`）。本插件用 data URL，与 BiBi 实现一致。
- 音频理解模型（`mimo-v2.5`）需要额外 `content: [{type:'input_audio'...}, {type:'text', text:'...'}]`
  并限制 `max_completion_tokens`；v0.1 不实现，只支持 `mimo-v2.5-asr`。
- Token Plan 端点与普通 paygo 端点 key 不同（`sk-sp-` 前缀），baseURL 必须可配。

### 10.2 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'en']
```

**这是 v0.1 里语言列表最短的供应商之一**：`asr_options.language` 只接受 auto/zh/en，但模型本身
可识别粤语等方言（auto 模式下）；不要列出 ja/ko，官方参数不支持，且服务层校验会挡住。
中文用户默认 `auto` 即可（模型自动识别中英混合）。

### 10.3 坑

- 只支持 wav/mp3；data URI 格式必须是 `data:audio/wav;base64,`；传裸 base64 可能被拒。
- base64 ≤ 10 MB（文档写"音频数据 base64 编码后 ≤ 10 MB"）——16 kHz WAV 2 min 的 base64 ≈ 5 MB，安全；
  3 min 会接近上限。服务层 120 s 上限合理。
- 请求头是 `api-key`（不是 `Authorization`）；两者都接受但官方文档主用 `api-key`。
- `asr_options` 位于请求体顶层，不在 messages 内；放错位置会被忽略或 400。
- Token Plan 预设端点（`api-token-plan-cn/sgp/ams`）是给订阅用户的，普通用户用主域名；配置错误会 401。
- 音频理解模型会输出"思考/解释"文本，不是纯转写；不要把它当 ASR 模型用。

### 10.4 BiBi 源码参考

- `asr/MiMoFileAsrEngine.kt:40-41`：模型常量（`mimo-v2.5-asr` / `mimo-v2.5`）。
- `asr/MiMoFileAsrEngine.kt:58-80`：音频理解模型识别与端点预设选择。
- `asr/MiMoFileAsrEngine.kt:99-121`：请求构造（`api-key` 头、JSON body）。
- `asr/MiMoFileAsrEngine.kt:150-235`：`buildRequestBody`（data URI + `asr_options.language`）。
- `store/Prefs.kt:2490,2500-2506`：endpoint、Token Plan 预设、默认模型/语言。
- `ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：语言选项 auto/zh/en。

---

## 11. 腾讯云（ID: `tencent`）

**置信度：高。** 官方「录音文件识别极速版」文档（2026-12 抓取）给出完整签名规则、请求示例、
响应示例与错误码；BiBi 实现与文档一致。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://asr.cloud.tencent.com/asr/flash/v1/{appid}?{按字典序排序的 query}` |
| 方法 | HTTPS POST，body 为**原始音频字节**（`Content-Type: application/octet-stream`） |
| 鉴权 | `Authorization: Base64(HMAC-SHA1(secretKey, "POST" + host + path + "?" + sortedQuery))` |
| 签名串 | 所有 query 参数按 key 字典序排序，`k=v` 用 `&` 连接；签名原文 = `POST` + `asr.cloud.tencent.com` + `/asr/flash/v1/{appid}` + `?` + sortedQuery；key 不参与 URL |
| 必填参数 | `appid`（路径）, `secretid`, `engine_type`, `voice_format=wav`, `timestamp`（UNIX 秒，±3 min） |
| 可选参数 | `hotword_list`（"词\|权重"逗号分隔，≤128 个）、`hotword_id`、`customization_id`、`filter_dirty`、`filter_modal`、`filter_punc`、`convert_num_mode`、`first_channel_only`、`speaker_diarization`、`word_info`、`sentence_max_length`、`input_sample_rate` |
| 引擎 | `16k_zh`（默认）、`16k_zh_en`（中英粤+9 方言，大模型）、`16k_multi_lang`（15 语种自动）、`16k_zh-PY`（中英粤）、`16k_yue`、`16k_en`、`16k_ja`、`16k_ko`、`16k_vi`、`16k_ms`、`16k_id`、`16k_fil`、`16k_th`、`16k_pt`、`16k_tr`、`16k_ar`、`16k_es`、`16k_hi`、`16k_fr`、`16k_de` 等 |
| 音频 | WAV/PCM/OGG-Opus/Speex/Silk/MP3/M4A/AAC/AMR；≤100 MB、≤2 h |
| 响应 | `{ code: 0, message, request_id, audio_duration, flash_result: [{ channel_id, text, sentence_list[] }] }` |
| 错误 | **HTTP 可能 200 但 `code != 0`**（业务错误，如 4001-4012 参数/签名类、5001-5003 服务类）；`message` 是错误文案 |
| 配置字段 | `appId`, `secretId`, `secretKey`, `engineType`(默认 `16k_zh`), `baseURL` |
| 环境变量 | `TENCENT_ASR_APP_ID` + `TENCENT_ASR_SECRET_ID` + `TENCENT_ASR_SECRET_KEY` |
| BiBi 默认 | `PrefsAsrVendorFields.kt:196-203`：appid/secretid/secretkey/engine 两个字段；`TencentAsrModelCatalog.kt:67-70` 默认 `16k_zh`；`TencentFileAsrEngine.kt:31-77` |

### 11.1 请求

```js
import { createHmac } from 'node:crypto';

const TENCENT_HOST = 'asr.cloud.tencent.com';
/** 原始 WAV body + HMAC-SHA1 签名；query 必须先排序再签名，URL 用同一字符串。 */
async function transcribeTencent({ audio, language, config, signal }) {
  const path = `/asr/flash/v1/${config.appId}`;
  const params = {
    engine_type: mapTencentEngine(language, config.engineType || '16k_zh'),
    secretid: config.secretId,
    timestamp: String(Math.floor(Date.now() / 1000)),
    voice_format: 'wav',
  };
  const sortedQuery = Object.keys(params).sort()
    .map((k) => `${k}=${encodeURIComponent(params[k])}`).join('&');
  const signature = createHmac('sha1', config.secretKey)
    .update(`POST${TENCENT_HOST}${path}?${sortedQuery}`).digest('base64');
  const res = await fetch(`https://${TENCENT_HOST}${path}?${sortedQuery}`, {
    method: 'POST',
    headers: { Authorization: signature, 'Content-Type': 'application/octet-stream' },
    body: audio,                        // Uint8Array 即原始 WAV，不经 multipart
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`tencent http ${res.status}: ${body?.message || res.statusText}`);
  if (body?.code !== 0) throw new Error(`tencent ${body?.code}: ${body?.message || 'request failed'}`);
  const text = (body?.flash_result ?? []).map((r) => r?.text ?? '').join('\n').trim();
  if (!text) throw new Error('tencent: empty transcript');
  return text;
}
```

- `mapTencentEngine`：按统一语言选引擎——`auto` → 配置的默认引擎（`engineType`，默认 `16k_zh`；
  账号已开通大模型计费可改 `16k_zh_en`）；`zh` → `16k_zh`；`yue` → `16k_yue`（或 `16k_zh-PY` 中英粤）；
  `en` → `16k_en`；`ja` → `16k_ja`；`ko` → `16k_ko`；其余按目录映射。**腾讯没有统一的 auto 引擎**：
  `16k_multi_lang` 只自动识别 15 个外语语种（不含中文），`16k_zh_en` 是大模型中英粤+方言混合引擎，
  两者语义不同。
- 签名的 query **必须与 URL 中完全一致**（含 URL 编码）；服务端按实际 URL 重算签名。
  `secretid` 参与签名但不参与鉴权头。`timestamp` 与服务器时间差 > 3 min 会签名失败。
- 文件较大时官方建议改用「录音文件识别」（异步，需要对象存储 URL）；v0.1 不实现。

### 11.2 响应与错误

```json
{
  "code": 0,
  "message": "success",
  "request_id": "6810d6f958de50265f4837b0",
  "audio_duration": 520,
  "flash_result": [
    { "channel_id": 0, "text": "野望。", "sentence_list": [ { "text": "野望。", "start_time": 0, "end_time": 520 } ] }
  ]
}
```

- `code` 非 0 时 `message` 为错误原因；按 4xxx（参数/签名/引擎）、5xxx（服务/超时/忙）分桶提示。
- `flash_result` 每个声道一项；本插件单声道，取 `[0].text`，若多声道则 join。
- HTTP 非 200 时 body 可能不是 JSON（网关错误页），`res.json()` 需 catch。

### 11.3 语言能力（`info.languages` 建议）

```js
['zh', 'yue', 'en', 'ja', 'ko', 'th', 'id', 'vi', 'ms', 'fil', 'pt', 'tr', 'ar', 'es', 'hi', 'fr', 'de', 'auto']
```

（具体取决于 engine 是否开通；`auto` 映射到默认引擎，见上。）不要把 `yue`/方言当作独立 locale 之外
再列一堆方言码——腾讯用 engine_type 表达，不是语言码。

### 11.4 坑

- **签名最容易错**：参数排序、URL 编码、`POST` 前缀不带空格、host 不含 `https://`、path 含 appid。
  官方示例：`Base64Encode(HmacSha1("POSTasr.cloud.tencent.com/asr/flash/v1/125922***?engine_type=16k_zh_beta&...&voice_format=wav&word_info=1", secretKey))`。
  如果 query 里有中文/特殊字符（`hotword_list`），必须对值做 `encodeURIComponent` 且签名原文用同一编码值。
- `timestamp` 单位秒，偏差超过 3 min 报"签名失败"（不是时间戳错误）；服务器时间要准。
- query 参数顺序：签名用排序后的串，但实际 URL 也建议直接用排序后的串，避免服务端重排后不一致。
- 业务错误藏在 200 的 body 里，必须检查 `code`。
- SecretKey 不能放前端；本插件在 host 侧调用，天然安全，但错误消息和日志不要打印它。
- 腾讯按 voice_format 与 body 实际格式匹配；canonical WAV 用 `wav`，不要写 `pcm`。
- 大模型引擎（`16k_zh_en` 等）计费不同且可能未开通（code 400x），默认 `16k_zh` 最稳。

### 11.5 BiBi 源码参考

- `asr/TencentFileAsrEngine.kt:31-77`：flash 请求构造、签名、原始 body、响应解析。
- `asr/TencentStreamAsrEngine.kt:493-500`：其他接口的签名辅助函数（同为 HMAC-SHA1 + 排序）。
- `asr/TencentAsrModelCatalog.kt:60-110`：五大类引擎目录与默认 `16k_zh`。
- `store/PrefsAsrVendorFields.kt:196-203`：三个凭据字段 + engine 字段。

---

## 12. Soniox（ID: `soniox`）

**置信度：高（异步 4 步流程与字段）；文件中转/清理与部分账户级限制为"文档没写全"，标未验证。**
Soniox 没有同步的"一次上传即返回"接口（异步转写是主路径），因此适配器要串 4 个 HTTP 调用；
它的优势是语言多（60+）、可强制 `language_hints`、支持 speaker diarization，且接口稳定。

| 项目 | 值 |
| --- | --- |
| Base | `https://api.soniox.com` |
| 步骤 1 | `POST /v1/files`，multipart `file`，Bearer；响应 `{ id }`（file id） |
| 步骤 2 | `POST /v1/transcriptions`，JSON；响应 `{ id, status }`（transcription id） |
| 步骤 3 | `GET /v1/transcriptions/{id}` 轮询；`status`: `queued`/`processing`/`completed`/`error` |
| 步骤 4 | `GET /v1/transcriptions/{id}/transcript`；响应 `{ id, text, tokens: [{ text, start_ms, end_ms, confidence, speaker?, language? }] }` |
| 清理 | 成功/失败后 `DELETE /v1/transcriptions/{id}` 与 `DELETE /v1/files/{fileId}`（best effort） |
| 鉴权 | `Authorization: Bearer <SONIOX_API_KEY>` |
| 模型 | `stt-async-v6` |
| 音频 | 自动检测格式（aac/aiff/amr/asf/flac/mp3/ogg/wav/webm/m4a/mp4）；WAV 直接可用；单文件 ≤ 300 min（固定上限） |
| 创建参数 | `model`、`file_id`（与 `audio_url` 二选一）、`language_hints[]`（≤10）、`language_hints_strict`、`enable_speaker_diarization`、`enable_language_identification`、`context`、`webhook_url`、`client_reference_id`（≤256） |
| 语言 | 自动识别（不传 hints）；60+ ISO-639-1；`language_hints` 限定候选，`strict=true` 只允许候选 |
| 错误 | 非 2xx + `{ error: { message, code } }` 或 `{ message }`；轮询 `status:'error'` 时取 `error_message` |
| 配置字段 | `apiKey`, `baseURL`, `languages?`（hints）, `strictHints?`, `diarization?` |
| 环境变量 | `SONIOX_API_KEY` |
| BiBi 默认 | `Prefs.kt:2606-2608`：base/files/transcriptions URL、`stt-async-v6`；`SonioxFileAsrEngine.kt:108-270` 四步流程 |

### 12.1 请求（4 步）

```js
/** upload → create → poll → transcript；任一步失败都要清理远端资源。 */
async function transcribeSoniox({ audio, language, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.soniox.com').replace(/\/+$/, '');
  const auth = { Authorization: `Bearer ${readKey()}` };
  const timeout = (ms) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);

  // 1) 上传音频
  const form = new FormData();
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  const upRes = await fetch(`${base}/v1/files`, { method: 'POST', headers: auth, body: form, signal: timeout(60_000) });
  const up = await upRes.json().catch(() => null);
  if (!upRes.ok) throw new Error(`soniox upload ${upRes.status}: ${up?.error?.message || 'failed'}`);
  const fileId = up?.id;

  try {
    // 2) 创建转写任务
    const created = await fetch(`${base}/v1/transcriptions`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'stt-async-v6',
        file_id: fileId,
        ...(language !== 'auto'
          ? { language_hints: [language], language_hints_strict: Boolean(config.strictHints) }
          : {}),
      }),
      signal: timeout(30_000),
    }).then((r) => r.json());

    // 3) 轮询（1 s 间隔，总上限 ~120 s）
    let status = created?.status;
    let id = created?.id;
    for (let i = 0; i < 120 && status !== 'completed'; i += 1) {
      if (status === 'error') throw new Error(`soniox: ${created?.error_message || 'transcription failed'}`);
      if (i > 0) await new Promise((r) => setTimeout(r, 1000));
      const res = await fetch(`${base}/v1/transcriptions/${id}`, { headers: auth, signal: timeout(10_000) });
      const state = await res.json().catch(() => null);
      if (!res.ok) throw new Error(`soniox poll ${res.status}`);
      status = state?.status;
      if (status === 'error') throw new Error(`soniox: ${state?.error_message || 'transcription failed'}`);
    }
    if (status !== 'completed') throw new Error('soniox: transcription timed out');

    // 4) 取转写结果：优先整段 text；没有则按序拼接 tokens
    const tr = await fetch(`${base}/v1/transcriptions/${id}/transcript`, { headers: auth, signal: timeout(30_000) })
      .then((r) => r.json());
    const joined = (tr?.tokens ?? []).map((t) => t?.text ?? '').join('');
    const text = String(tr?.text ?? joined).trim();
    if (!text) throw new Error('soniox: empty transcript');
    return text;
  } finally {
    // 清理远端资源（失败不影响结果）
    if (id) await fetch(`${base}/v1/transcriptions/${id}`, { method: 'DELETE', headers: auth }).catch(() => {});
    if (fileId) await fetch(`${base}/v1/files/${fileId}`, { method: 'DELETE', headers: auth }).catch(() => {});
  }
}
```

> 实现时把 `id` 提到 `try` 外声明，避免 `finally` 里引用未初始化变量导致 ReferenceError；
> 上面为了可读性写在 try 内，实际代码需按 ESM 严格模式处理。

- transcript 响应同时有 `text`（整段）与 `tokens`（增量片段，含标点）；用 `text` 最简单，
  `tokens` 只在需要时间戳/说话人时使用。
- `enable_language_identification: true` 时每个 token 有 `language`，可用于调试，但 v0.1 不需要。
- 可选 `context`（字符串/对象）做领域提示，v0.1 不用。
- 转写任务与会话都可 `webhook_url` 回调；v0.1 用轮询更简单。

### 12.2 响应与错误

- 文件上传：`{ id, name, size, created_at, ... }`；错误 400/401/413。
- 创建：`{ id, status, file_id, model, ... }`；`audio_url` 与 `file_id` 二选一。
- 轮询：`status` 四态；`error` 时 `error_message` 给出原因；`completed` 后可取 transcript。
- transcript：`{ id, text, tokens[] }`（官方 API 参考示例同时给出整段 `text` 与逐 token 数组）。
- 错误体：`{ error: { message, code } }` 或 `{ message }`；HTTP 401 = key 错误，413 = 文件过大，
  429 = 限流。

### 12.3 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms', 'th', 'vi', 'tr', 'tl', 'nl', 'pl', 'uk', 'cs', 'sv', 'da', 'fi', 'no', 'el', 'he', 'ro', 'hu', 'fa', 'bn', 'hr', 'bg', 'sk', 'sr', 'ca', 'eu', 'gl', 'af', 'sq', 'az', 'be', 'bs', 'et', 'is', 'kk', 'kn', 'lv', 'lt', 'mk', 'ml', 'mr', 'pa', 'sl', 'su', 'sw', 'ta', 'te', 'ur', 'uz', 'cy']
```

官方 60+ 语言（ISO-639-1，完整表见 docs.soniox.com/stt/concepts/supported-languages）；**没有独立的
`yue`**（粤语归在 `zh` 下），菲律宾语用 `tl`（不是 `fil`）。`language_hints` 最多 10 个；`auto` =
省略 hints（服务端自动识别，可能跨语种）。`language_hints_strict` 的语义是"更依赖 hints"而不是
"只允许 hints"，短音频两类都试一次再定默认值。

### 12.4 坑

- 4 步里任何一步失败都要清理：否则账户会积累 files/transcriptions（官方配额见下一条）。
- **轮询必须有总超时**：v0.1 建议 120 s；上传/创建/查询各自再设单步超时。
- 账户配额：文件存储 10 GB / 1,000 个文件；pending 转写 100；转写总数 2,000；文件时长 300 min
  （固定不可提额）。**文件/转写结果 30 天后自动删除**，但官方仍要求用完手动删除 file 与 transcription。
- `language_hints_strict: true` 会把不在候选里的语言强行识别为候选之一，短音频慎用（可能乱码）；
  默认 false。
- 上传文件与 transcription 都只对当前 key 可见；不要复用别的会话的 id。
- `file_id` 与 `audio_url` 二选一；本插件用 `file_id`。
- 远端清理失败要吞掉异常（不要覆盖识别成功的文本）。

### 12.5 BiBi 源码参考

- `asr/SonioxFileAsrEngine.kt:29-36`：`MODEL = "stt-async-v6"`。
- `asr/SonioxFileAsrEngine.kt:112-158`：`POST /v1/files` multipart 上传。
- `asr/SonioxFileAsrEngine.kt:161-197`：`POST /v1/transcriptions`（`file_id`、`enable_language_identification`、`language_hints`、`language_hints_strict`）。
- `asr/SonioxFileAsrEngine.kt:199-247`：1 s 轮询状态（`queued/processing/completed/error`）。
- `asr/SonioxFileAsrEngine.kt:250-317`：`GET .../transcript` 后 `tokens[].text` 拼接。
- `store/Prefs.kt:2606-2608`：base URL / files / transcriptions 常量。

---

## 13. StepAudio / 阶跃星辰（ID: `stepaudio`）

**置信度：高。** 官方文档给了两条路：同步 `/v1/audio/transcriptions`（multipart，最简单）与
SSE `/v1/audio/asr/sse`（字段更丰富、支持大模型）。v0.1 建议用同步接口，SSE 作为"需要
`language`/`stepaudio-3-asr-max`"时的备选。

| 项目 | 值 |
| --- | --- |
| 端点（同步，推荐） | `POST https://api.stepfun.com/v1/audio/transcriptions` |
| 端点（SSE） | `POST https://api.stepfun.com/v1/audio/asr/sse`；Step Plan 用户 `https://api.stepfun.com/step_plan/v1/audio/asr/sse` |
| 端点（异步，不用） | `POST https://api.stepfun.com/v1/audio/asr/file/submit` → `POST /v1/audio/asr/file/query`；只收公网 URL，v0.1 不需要 |
| 方法 | 同步：multipart；SSE：JSON + `Accept: text/event-stream` |
| 鉴权 | `Authorization: Bearer <STEPFUN_API_KEY>` |
| 默认模型 | 同步接口：`stepaudio-2.5-asr`（`step-asr` 为旧名）；SSE：`stepaudio-3-asr-max` / `stepaudio-2.5-asr` / `stepaudio-2-asr-pro` |
| 音频 | 同步：`file`，mp3/pcm/ogg/wav，<100 MB；SSE：`audio.data` base64 + `audio.input.format`（`wav`/`pcm` 等，pcm 需 `rate/bits/channel`） |
| 参数 | 同步：`model`、`response_format`（必填 `json`/`text`）、`hotwords`（JSON 数组字符串）；SSE：`transcription.model/language/hotwords/enable_itn/enable_timestamp` |
| 响应 | 同步：`{ "text": "..." }`；SSE：`transcript.text.delta` / `transcript.text.done` / `error` 事件 |
| 错误 | 非 2xx + `{ error: { message, code } }`；SSE 错误走 `error` 事件 |
| 配置字段 | `apiKey`, `baseURL`, `model`（同步默认 2.5；想用 3-max 走 SSE）, `mode`（sync/sse）, `language?` |
| 环境变量 | `STEPFUN_API_KEY` |
| BiBi 默认 | `Prefs.kt:2536-2547`：SSE endpoint + `stepaudio-2.5-asr`、`stepaudio-3-asr-max`；`StepAudioFileAsrEngine.kt:91-200` |

### 13.1 请求（推荐：同步 multipart）

```js
/** 同步接口：multipart；没有 language 参数，auto 即可。 */
async function transcribeStepAudioSync({ audio, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.stepfun.com/v1').replace(/\/+$/, '');
  const form = new FormData();
  form.set('model', config.model || 'stepaudio-2.5-asr');
  form.set('response_format', 'json');
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  if (config.hotwords?.length) form.set('hotwords', JSON.stringify(config.hotwords));
  const res = await fetch(`${base}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readKey()}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`stepaudio ${res.status}: ${body?.error?.message || body?.message || 'request failed'}`);
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('stepaudio: empty transcript');
  return text;
}
```

### 13.2 请求（备选：SSE，支持 language 与 3-asr-max）

```js
/** SSE → 解析 transcript.text.done.text（没有 done 时拼 delta）；body 里放 base64 PCM/WAV。 */
async function transcribeStepAudioSse({ audio, language, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.stepfun.com/v1').replace(/\/+$/, '');
  const payload = {
    audio: {
      data: Buffer.from(audio).toString('base64'),
      input: {
        transcription: {
          model: config.model || 'stepaudio-3-asr-max',
          ...(language !== 'auto' ? { language } : {}),   // zh / en
          enable_itn: true,
        },
        format: { type: 'wav', rate: 16000, bits: 16, channel: 1 },
      },
    },
  };
  const res = await fetch(`${base}/audio/asr/sse`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${readKey()}`,
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  if (!res.ok) throw new Error(`stepaudio sse ${res.status}: ${res.statusText}`);
  const raw = await res.text();
  let doneText = '';
  const deltas = [];
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const evt = JSON.parse(data);
      if (evt.type === 'transcript.text.done') doneText = evt.text ?? '';
      else if (evt.type === 'transcript.text.delta') deltas.push(evt.delta ?? '');
      else if (evt.type === 'error') throw new Error(evt.message || 'stepaudio error');
    } catch { /* 非 JSON 行忽略 */ }
  }
  const text = (doneText || deltas.join('')).trim();
  if (!text) throw new Error('stepaudio: empty transcript');
  return text;
}
```

- SSE 官方事件名：`transcript.text.delta`（`delta` 字段）、`transcript.text.done`（`text` 字段）、
  `error`（`message`）；也兼容 OpenAI 风格 `[DONE]`。
- `format.type` 传 `wav` 时不需要 `codec/rate/bits/channel`（建议显式带上，便于排障）；传 `pcm` 时必填。
- `language` 只支持 `zh` / `en`；不传 = 自动识别（官方文档标注）。

### 13.3 语言能力（`info.languages` 建议，按模式不同）

- 同步接口：没有 language 参数，自动识别，但模型以中英为主：

```js
['auto', 'zh', 'en']
```

- SSE 接口：`language` 只有 `zh`/`en`：

```js
['auto', 'zh', 'en']
```

不要列 `ja/ko/yue`。`hotwords` 可传中文热词数组（同步接口是 JSON 字符串）。

### 13.4 坑

- 同步接口 `response_format` 是 **required**（官方文档标必填），漏传可能 400；`text` 类型返回纯文本，
  本插件用 `json` 统一解析。`hotwords` 是 JSON 数组的**字符串**（不是 multipart 多值）。
- 同步接口文档只写支持 `stepaudio-2.5-asr` / `step-asr`；想用 `stepaudio-3-asr-max` 必须走 SSE
  （官方未说同步接口支持 3-max）。配置页应把"模型选择"与"接口模式"分离，避免选了 3-max 却走同步接口。
- 第三条路是异步文件接口（submit/query），只接受公网 URL、≤100 MB，v0.1 不用；不要把它和同步接口混用。
- Step Plan（编码套餐）用户端点不同（`/step_plan/v1/...`），普通 paygo key 用默认端点；baseURL 可配。
- SSE 响应是一次性 `text()` 读完整流（v0.1 不需要真流式 UI）；Node fetch 的 `res.text()` 会等流结束，
  2 min 音频可接受。
- `pcm` 格式不带 WAV 头；本插件 canonical WAV 用 `type:'wav'`，不要传 `pcm` 除非先剥头。
- 官方 SSE 示例里 URL 是 `/v1/audio/asr/sse`；BiBi 的 Step Plan 预设是 `/step_plan/v1/audio/asr/sse`。

### 13.5 BiBi 源码参考

- `asr/StepAudioFileAsrEngine.kt:90-120`：SSE 请求（`Accept: text/event-stream`、Bearer、JSON body）。
- `asr/StepAudioFileAsrEngine.kt:132-190`：body 构造（`transcription.model/language/enable_itn` + `format` + `audio.data`）。
- `asr/StepAudioFileAsrEngine.kt:191-240`：SSE 事件解析（`transcript.text.delta/done`、`error`）。
- `store/Prefs.kt:2536-2547`：默认/备选模型、Step Plan 端点常量。
- `ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：语言选项（空 = auto、`zh`、`en`）。

---

## 14. 智谱 GLM（ID: `zhipu`）

**置信度：高（接口规格）；注意 30 s 时长上限是本插件所有供应商里最紧的。**

| 项目 | 值 |
| --- | --- |
| 端点（CN） | `POST https://open.bigmodel.cn/api/paas/v4/audio/transcriptions` |
| 端点（INTL） | `POST https://api.z.ai/api/paas/v4/audio/transcriptions` |
| 方法 | `multipart/form-data`（也支持 `file_base64` 表单字段） |
| 鉴权 | `Authorization: Bearer <ZHIPU_API_KEY>` |
| 模型 | `glm-asr-2512` |
| 音频 | `file`：wav/mp3，**≤25 MB 且 ≤30 s**；或 `file_base64`（二选一，同时传时 file 优先） |
| 可选参数 | `stream`（默认 false）、`prompt`（≤8000 字符）、`hotwords`（数组，maxItems 100）、`request_id`（6–64）、`user_id`（6–128） |
| 响应 | `{ id, created, model, text }` |
| 错误 | 非 2xx 或 HTTP 200 + `{ code, message }`（智谱风格错误码；如 1213 等，以官方错误码表为准） |
| 配置字段 | `apiKey`, `baseURL`, `prompt?`（可选），`hotwords?` |
| 环境变量 | `ZHIPU_API_KEY` |
| BiBi 默认 | `Prefs.kt:2530` 附近；`ZhipuFileAsrEngine.kt:34-95`（BiBi 额外发送未文档化的 `temperature: 0.95`） |

### 14.1 请求

```js
/** multipart；≤30 s 硬上限，超时要在调用前拦截。 */
async function transcribeZhipu({ audio, config, signal, readKey }) {
  const base = (config.baseURL || 'https://open.bigmodel.cn').replace(/\/+$/, '');
  const form = new FormData();
  form.set('model', config.model || 'glm-asr-2512');
  form.set('stream', 'false');
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  if (config.prompt) form.set('prompt', config.prompt);
  // hotwords 是 array 类型；multipart 的编码方式官方未给示例（重复字段或 JSON 字符串），
  // v0.1 先不传，需要时用真实 key 试一次再启用。
  const res = await fetch(`${base}/api/paas/v4/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readKey()}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`zhipu ${res.status}: ${body?.message || body?.error?.message || 'request failed'}`);
  if (body?.code) throw new Error(`zhipu ${body.code}: ${body.message || 'request failed'}`);
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('zhipu: empty transcript');
  return text;
}
```

- 官方参数表没有 `temperature`；BiBi 发 `temperature=0.95` 是历史遗留（可能被忽略，也可能未来变严格）。
  **v0.1 不要发**（未验证的字段是兼容性风险）。
- 响应字段：`{ id, created, request_id, model, text }`；错误体 `{ code, message }`（HTTP 200 也可能带 code）。
- `stream=true` 时返回 SSE 增量；v0.1 固定 false。
- `prompt` 可放领域词/上下文（≤8000 字符），`hotwords` 提升专名识别。
- 语言自动识别（中文方言 + 多语种），没有 language 参数。

### 14.2 语言能力（`info.languages` 建议）

```js
['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'ar']
```

官方称支持"中文（普通话 + 四川话/粤语/闽南/吴语等方言）+ 数十种全球语言（法、德、日、韩、西、阿等）"，
但**没有给出完整语种枚举**；不要凭猜测加 `pt/it/ru` 等未确认语种。没有 language 参数，
列表只影响 UX，实际由模型自动识别。

### 14.3 坑

- **30 s 上限**：这是最容易踩的。v0.1 默认录音上限 120 s，若用户选 Zhipu 且录音 >30 s，
  服务端会报错。适配器应做前置检查：`audioSeconds > 30` 时抛可读错误（"智谱 GLM ASR 单次最长 30 秒"），
  或在设置页显示该限制。**不要静默截断**（用户会以为转写丢了内容）。
- 25 MB 与 30 s 是两条独立限制，canonical WAV 30 s ≈ 1 MB，20 MB 不会先触。
- 错误可能 HTTP 200 + `{code,message}`；必须检查 `code` 字段（智谱 GLM 系列通用风格）。
- CN 与 INTL 是两个站点/两套 key；baseURL 可配。
- 模型版本号（`glm-asr-2512`）会迭代，允许用户改模型。

### 14.4 BiBi 源码参考

- `asr/ZhipuFileAsrEngine.kt:34`：endpoint 常量。
- `asr/ZhipuFileAsrEngine.kt:64-95`：multipart（`model`、`stream=false`、`file`、`prompt`、`temperature`）。
- `store/Prefs.kt:2530`：默认模型 / temperature 常量。
- `store/PrefsAsrVendorFields.kt:131-133`：Zhipu 只有 API key 字段。

---

## 15. Cohere（ID: `cohere`）

**置信度：高。** 官方 v2 Audio API reference 明确 `language` 必填、格式/大小限制、模型变体。

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://api.cohere.com/v2/audio/transcriptions` |
| 方法 | `multipart/form-data` |
| 鉴权 | `Authorization: Bearer <COHERE_API_KEY>` |
| 模型 | 必填：`cohere-transcribe-03-2026`（通用）/ `cohere-transcribe-arabic-07-2026`（阿拉伯语） |
| 音频 | `file`：flac/mp3/mpeg/mpga/ogg/wav；≤25 MB |
| **必填参数** | `model`、`language`（ISO-639-1）、`file` |
| 可选参数 | `temperature`（0–1，默认 0） |
| 语言（通用模型） | 14 种：`en, fr, de, it, es, pt, el, nl, pl, vi, zh, ja, ko, ar` |
| 语言（阿拉伯模型） | `ar` + `en`（BiBi 策略：仅这两种语言时切换到阿拉伯模型） |
| 响应 | `{ "text": "..." }` |
| 错误 | 非 2xx + `{ message, id }`（Cohere 错误体；400/401/403/404/422/429/5xx 语义标准） |
| 配置字段 | `apiKey`, `baseURL`, `model`, `language`（必填，无 auto） |
| 环境变量 | `COHERE_API_KEY` |
| BiBi 默认 | `Prefs.kt:2551-2560`：endpoint、默认 `cohere-transcribe-03-2026`、默认语言 `zh`、阿拉伯模型常量；`CohereFileAsrEngine.kt:35-103`；`CohereAsrModelPolicy.kt` |

### 15.1 请求

```js
/** language 必填（ISO-639-1）：Cohere 没有自动识别，'auto' 必须落到默认语言。 */
async function transcribeCohere({ audio, language, config, signal, readKey }) {
  const base = (config.baseURL || 'https://api.cohere.com').replace(/\/+$/, '');
  const lang = language === 'auto' ? (config.defaultLanguage || 'zh') : language;
  const model = pickCohereModel(lang, config.model);   // ar/en 时可用阿拉伯模型
  const form = new FormData();
  form.set('model', model);
  form.set('language', lang);
  form.set('file', new File([audio], 'audio.wav', { type: 'audio/wav' }));
  const res = await fetch(`${base}/v2/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readKey()}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`cohere ${res.status}: ${body?.message || body?.error?.message || 'request failed'}`);
  const text = String(body?.text ?? '').trim();
  if (!text) throw new Error('cohere: empty transcript');
  return text;
}
```

### 15.2 语言能力（`info.languages` 建议）

```js
// 通用模型（默认）：
['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ar', 'el', 'nl', 'pl', 'vi']
```

**不要加 `auto`**：`language` 是必填字段，没有自动识别。给用户的方案：
- 供应商语言列表不含 `auto`，服务层 `resolve()` 会自然拒绝 `auto`；
- 若希望"默认中文"，设置页默认语言设为 `zh`，并把 `info.languages[0]` 设为 `zh`。

阿拉伯模型（`cohere-transcribe-arabic-07-2026`）只覆盖 `ar`/`en`；如果配置里固定了该模型，
语言列表应收窄为 `['ar','en']`，并在用户选 `zh` 时给出清晰错误或切回通用模型
（BiBi 的 `CohereAsrModelPolicy` 就是做这件事）。

### 15.3 坑

- **没有 auto**：这是 14 家里唯一强制 `language` 的供应商。官方服务层用
  `info.languages.includes(language)` 校验，因此列表里不能写 `auto`，否则用户能选但请求必失败。
- 不支持 `yue`（粤语）；用户选粤语时只能选 `zh`（识别为普通话/书面语）。
- 25 MB 上限；wav 直接可用，无需转 OGG。
- 阿拉伯模型是独立 model id，不是参数；根据 `language` 选模型。
- Cohere 的 key 与 trial/production 环境相关；401 时提示用户检查 key 权限。
- 响应只有 `text`，没有时间戳/语言；v0.1 够用。

### 15.4 BiBi 源码参考

- `asr/CohereFileAsrEngine.kt:35`：endpoint 常量。
- `asr/CohereFileAsrEngine.kt:78-103`：multipart（`model`、`language`、`file`）。
- `asr/CohereAsrModelPolicy.kt:1-80`：14 语言列表与 `ar/en → 阿拉伯模型` 策略。
- `store/Prefs.kt:2551-2560`：endpoint / 默认模型 / 默认语言 / 阿拉伯模型常量。
- `ui/settings/compose/screens/AsrOnlineVendorConfigs.kt`：Cohere 语言选项（14 个）。

---

## 16. 统一语言码 → 供应商参数映射总表

统一码（v0.1 建议至少 `auto, zh, yue, en, ja, ko`）到各家参数的映射。**空 = 该供应商无语言参数
（忽略选择）**；"不支持" = 不要列进该供应商 `info.languages`。

| 统一码 | OpenAI | Volc | ElevenLabs | OpenRouter | DashScope hints | DeepSeek | Gemini BCP-47 | MiMo | Tencent engine | Soniox | StepAudio | Zhipu | Cohere |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `auto` | 省略 | 省略 audio.language | 省略 | 省略 | 省略 | — | 省略 languageCodes | `auto` | 默认引擎 | 省略 hints | 省略 | — | **不支持**（用默认语言） |
| `zh` | `zh` | `zh-CN` | `zh` | `zh` | `zh` | — | `cmn-Hans-CN` | `zh` | `16k_zh` | `zh` | `zh` | — | `zh` |
| `yue` | `yue`（3 位码，官方示例） | `yue-CN` | `yue` | `yue` | —（靠 keep_dialect） | — | `yue-Hant-HK` | 自动 | `16k_yue` / `16k_zh-PY` | `zh`（无 yue） | 不支持 | — | 不支持 |
| `en` | `en` | `en-US` | `en` | `en` | `en` | — | `en-US` | `en` | `16k_en` | `en` | `en` | — | `en` |
| `ja` | `ja` | `ja-JP` | `ja` | `ja` | `ja` | — | `ja-JP` | 自动 | `16k_ja` | `ja` | 不支持 | — | `ja` |
| `ko` | `ko` | `ko-KR` | `ko` | `ko` | `ko` | — | `ko-KR` | 自动 | `16k_ko` | `ko` | 不支持 | — | `ko` |
| `de` | `de` | `de-DE` | `de` | `de` | `de` | — | `de-DE` | 自动 | `16k_de` | `de` | 不支持 | — | `de` |
| `fr` | `fr` | `fr-FR` | `fr` | `fr` | `fr` | — | `fr-FR` | 自动 | `16k_fr` | `fr` | 不支持 | — | `fr` |
| `es` | `es` | `es-MX` | `es` | `es` | `es` | — | `es-419` | 自动 | `16k_es` | `es` | 不支持 | — | `es` |
| `pt` | `pt` | `pt-BR` | `pt` | `pt` | `pt` | — | `pt-BR` | 自动 | `16k_pt` | `pt` | 不支持 | — | `pt` |
| `it` | `it` | `it-IT` | `it` | `it` | `it` | — | `it-IT` | 自动 | 不支持 | `it` | 不支持 | — | `it` |
| `ru` | `ru` | `ru-RU` | `ru` | `ru` | `ru` | — | `ru-RU` | 自动 | 不支持 | `ru` | 不支持 | — | — |
| `ar` | `ar` | `ar-SA` | `ar` | `ar` | `ar` | — | `ar-EG` | 自动 | `16k_ar` | `ar` | 不支持 | — | `ar`（阿拉伯模型） |
| `hi` | `hi` | —（未列） | `hi` | `hi` | —（百炼 3.1 未列） | — | `hi-IN` | 自动 | `16k_hi` | `hi` | 不支持 | — | 不支持 |
| `id` | `id` | `id-ID` | `id` | `id` | —（百炼 3.1 未列） | — | `id-ID` | 自动 | `16k_id` | `id` | 不支持 | — | 不支持 |
| `th` | `th` | `th-TH` | `th` | `th` | — | — | `th-TH` | 自动 | `16k_th` | `th` | 不支持 | — | 不支持 |
| `vi` | `vi` | `vi-VN` | `vi` | `vi` | — | — | `vi-VN` | 自动 | `16k_vi` | `vi` | 不支持 | — | `vi` |
| `tr` | `tr` | `tr-TR` | `tr` | `tr` | — | — | `tr-TR` | 自动 | `16k_tr` | `tr` | 不支持 | — | 不支持 |
| `ms` | `ms` | `ms-MY` | `ms` | `ms` | — | — | `ms-MY` | 自动 | `16k_ms` | `ms` | 不支持 | — | 不支持 |
| `fil` | `fil` / `tl` | `fil-PH` | `fil` | `fil` | — | — | `fil-PH` | 自动 | `16k_fil` | `tl` | 不支持 | — | 不支持 |

说明：
- OpenAI `gpt-transcribe` 接受 ISO-639-1（`en`/`zh`）、部分 ISO-639-3（`eng`/`spa`/`yue`/`cmn`）与
  中文 locale（`zh-cn`/`zh-tw`/`zh-hk`）；老模型只接受 ISO-639-1。
- DashScope 的 `language_hints` 官方枚举是 `zh,en,ja,de,ko,ru,fr,pt,ar,it,es`（≤4 个），
  空白单元格表示不在官方 hints 枚举内，但模型本身可能识别（不要传 hints 让它自动识别即可）。
- Tencent 用 `engine_type` 而不是语言参数；`auto` 映射到配置的默认引擎。
- Cohere 语言列表不含 `auto`；通用模型只支持 14 种（`el/nl/pl/vi` 在内，`ru/it` 等见上表）。
- Soniox 用 ISO-639-1 两位码；`yue` 归入 `zh`。
- 各家未列出的统一码：适配器不应列进 `info.languages`。v0.1 的 UI 语言下拉随供应商切换。

---

## 17. 配置字段与默认值汇总

| ID | 默认 baseURL | 默认 model | 额外配置字段 | 语言列表是否有 auto | 请求模式 |
| --- | --- | --- | --- | --- | --- |
| `siliconflow` | `https://api.siliconflow.cn/v1` | `FunAudioLLM/SenseVoiceSmall` | — | 是（接口无参数） | multipart |
| `volc` | `https://openspeech.bytedance.com` | `bigmodel`（模型名固定） | `resourceId`（默认 `volc.bigasr.auc_turbo`）, `uid?` | 是 | JSON+base64 |
| `elevenlabs` | `https://api.elevenlabs.io` | `scribe_v3` | `tagAudioEvents?`, `numSpeakers?` | 是 | multipart |
| `openai` | `https://api.openai.com/v1` | `gpt-transcribe` | `prompt?`, `useCompletions?` | 是 | multipart（可选 chat/completions） |
| `openrouter` | `https://openrouter.ai/api` | `qwen/qwen3-asr-1.7b` | —（model 由用户填） | 是 | JSON+base64 |
| `dashscope` | `https://dashscope.aliyuncs.com`（或新工作空间域名） | `qwen-audio-3.1-asr-flash` | `languageHints?`, `keepDialect?`, `disfluencyRemoval?` | 是 | JSON+dataURI |
| `deepseek` | `https://api.deepseek.com` | 无模型参数 | — | 是（接口无参数） | multipart |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.5-transcribe` | `mode?`（smart/verbatim，默认 smart）, `customVocabulary?` | 是 | JSON+inline base64（Interactions） |
| `mimo` | `https://api.xiaomimimo.com/v1` | `mimo-v2.5-asr` | `endpointPreset?`（paygo/token-plan） | 是（`auto` 为显式值） | JSON+dataURI |
| `tencent` | `https://asr.cloud.tencent.com` | 引擎 `16k_zh` | `appId`, `secretId`, `secretKey`, `engineType` | 是（映射到默认引擎） | raw WAV + HMAC 签名 |
| `soniox` | `https://api.soniox.com` | `stt-async-v6` | `strictHints?`, `diarization?` | 是 | 异步 4 步 |
| `stepaudio` | `https://api.stepfun.com/v1` | `stepaudio-2.5-asr` | `mode`（sync/sse）, `hotwords?` | 是 | multipart（或 SSE） |
| `zhipu` | `https://open.bigmodel.cn` | `glm-asr-2512` | `prompt?`, `hotwords?` | 是（接口无参数） | multipart |
| `cohere` | `https://api.cohere.com` | `cohere-transcribe-03-2026` | `language`（必填）, `defaultLanguage?` | **否** | multipart |

通用约定：

- 所有供应商的 `baseURL` 都可配（OpenAI/Gemini/DashScope 在国内需要代理时尤其重要）。
- 除 DeepSeek / Zhipu / Cohere / Soniox 的默认语言字段外，其余供应商的 `language` 只影响请求参数，
  不影响默认值持久化策略。
- 每个供应商单独一个 adapter 模块（`packages/cloud/lib/providers/<id>.js`），共享的只有：
  `wavFile()`、`httpJson()` 超时包装、`takeText()` 字段读取与错误映射。**不要**做一个带
  `if (vendor === ...)` 巨型请求构造器——各厂商的请求形状/鉴权/错误语义差异太大，按"独立变化的原因"分文件。

---

## 18. 未验证项与验证方法

| # | 未验证内容 | 影响 | 验证方法 |
| --- | --- | --- | --- |
| 1 | Volc 标准版是否接受 `audio.data` base64（官方字段表写 `audio.url` 必填；flash 版文档明确二选一） | 低（v0.1 用 flash，但 flash 的 `audio.data` 自身要在真实 key 上验一次） | 用百 KB WAV 调 flash 看 `X-Api-Status-Code`；若需标准版再调 `/submit` 观察 |
| 2 | Gemini `generateContent` + `generationConfig.audioTranscriptionConfig` 对 `gemini-3.5-transcribe` 是否同样有效（官方转写文档只用 Interactions；v0.1 不实现） | 低（不阻塞 v0.1） | 用同一 WAV 分别调 `:generateContent` 与 `/interactions`，比较文本/错误 |
| 3 | OpenRouter 把 `qwen/qwen3-asr-1.7b` 路由到不同上游 provider 时，`language`/WAV 的行为是否一致 | 低（v0.1 短中文音频） | 同一 WAV 用 `provider.order` 固定两个上游各调一次，比对文本与错误 |
| 4 | DashScope 旧域名 `dashscope.aliyuncs.com` 是否仍完整支持 3.1 模型 | 中（影响默认 baseURL） | 用测试 key 分别请求 legacy 与工作空间域名，比对 `output.text`；若 legacy 不可用则默认改新域名并要求填 WorkspaceId |
| 5 | StepAudio 同步接口是否支持 `stepaudio-3-asr-max` | 中（影响模型选择语义） | 用同步接口分别传 2.5 与 3-max，看是否 400；若只支持 2.5，设置页把 3-max 限定在 SSE 模式 |
| 6 | ElevenLabs `scribe_v3` 完整语言码表 + `yue` 是否接受 | 低 | 官方 speech-to-text 文档语言表 + 用 `language_code=yue` 实测 |
| 7 | MiMo 音频时长上限（官方只写 base64 ≤10 MB） | 低 | 用 2/3/5 min WAV（base64 递增）测 413/400 边界 |
| 8 | Zhipu `temperature`（BiBi 发送，官方 OpenAPI 无此字段） | 低（v0.1 不发 temperature） | 用 z.ai OpenAPI 页确认；对比发/不发 temperature 的响应是否一致 |
| 9 | Soniox 单文件字节上限（官方 limits 页只写 10 GB 存储 / 300 min 时长 / 1,000 文件，未写单文件字节上限） | 低（120 s 录音远低于限制） | 上传接近 100 MB 的 WAV 观察 413/400；或查 console limits 页 |
| 10 | Tencent 大模型引擎的开通/计费状态对调用结果的影响（code 4xxx） | 中（默认 `16k_zh` 已避开） | 控制台确认服务开通；用测试 key 调 `16k_zh_en` 看 code |

> 「未验证」不等于「不可用」：多数是官方文档没写全或只有第三方资料。实现时按上表逐项用 1 个
> 真实请求验证，并把结论回填到本文件（更新对应节 + 删除该行）。

---

## 19. v0.1 实施建议

### 19.1 先做哪几家（按实现成本/收益）

1. **一天内可完成**（单次请求、multipart/JSON、字段少）：DeepSeek、Zhipu、OpenAI、ElevenLabs、
   Cohere、SiliconFlow、StepAudio（同步）。
2. **需要一点额外逻辑**：OpenRouter（模型 slug 处理）、MiMo（Only wav/mp3、data URI）、
   DashScope（SSE disable、dataURI、参数白名单）、Gemini（响应路径、BCP-47 映射）、
   Volc（响应头状态码、新旧鉴权）、Tencent（HMAC 签名）。
3. **最后做**：Soniox（4 步异步 + 清理）。

每家的验收标准（可直接作为 mock 测试用例）：
- 正确构造请求（method/URL/headers/body 字段，含 baseURL 拼接）；
- 解析成功响应得到文本；**空结果返回 `''` 而不是抛错**（契约允许空串）；
- 解析典型错误（401/413/429/业务码）→ 抛错且消息可读；
- 超时/取消（AbortSignal）能退出；
- 语言映射：`auto` 省略参数，具体码按 §16 映射；不在列表的语言不会进入 transcribe。

### 19.2 适配器统一形状（建议）

```js
// packages/cloud/lib/providers/openai.js
/** @typedef {{ apiKey: string, baseURL: string, model: string, prompt?: string }} OpenAiConfig */
/**
 * @param {{ audio: Uint8Array, language: string, config: OpenAiConfig,
 *           readKey: () => string, signal: AbortSignal }} input
 * @returns {Promise<string>}
 */
export async function transcribeOpenAi({ audio, language, config, readKey, signal }) { /* ... */ }
```

```js
// packages/cloud/lib/index.js（每个供应商一处）
{
  info: {
    id: 'bvi-cloud-openai',
    name: 'OpenAI',
    location: 'cloud',
    languages: OPENAI_LANGUAGES,   // 来自 descriptor，含/不含 auto 按 §17
  },
  async transcribe({ audio, language }, signal) {
    const started = performance.now();
    const config = readConfig('openai');
    const text = await transcribeOpenAi({ audio, language, config, readKey: () => readEnvOrConfigKey('OPENAI_API_KEY'), signal });
    return { text, audioSeconds: wavSeconds(audio), inferenceSeconds: (performance.now() - started) / 1000 };
  },
}
```

- `wavSeconds(bytes)` 放 `core`（已有 WAV 工具）：`(bytes.length - 44) / (16000 * 2)`。
- 空识别结果返回 `{ text: '' }`（契约允许），不要抛错；「没听清」提示由 UI 层做。
- 每个 adapter 自带体积/时长前置检查（Zhipu 30 s、DeepSeek 120 s/8 MiB、DashScope 5 min、
  OpenRouter base64 估算、MiMo 10 MB base64）；超限抛可读错误，错误消息用中文 locale。
- 统一网络错误分类（可复用官方 speech-to-text 的失败分类思路）：401/403 凭据、413 体积、
  429 限流、5xx 服务、超时/网络。lite 版本：`Error(message)` 即可，服务层负责展示。
- 重试：仅对 429/5xx 重试 1 次（指数退避 500 ms），并换新请求 ID（Volc/Tencent 尤其）。
  401/400/413 不重试。

### 19.3 v0.1 需要产品决策的 3 个点

1. **Cohere 没有 `auto`**：UI 上"自动"语言选项在 Cohere 下不能出现。两个方案：
   (a) 切换供应商时把语言重置为该供应商列表首项（Cohere = `zh`）；
   (b) 保留 `auto` 但在 Cohere adapter 内映射为默认 `zh` 并在结果里提示。
   推荐 (a)，与服务层 `info.languages` 校验语义一致。
2. **Tencent 没有真 auto**：`auto` 映射到 `16k_zh_en`（大模型、计费不同）还是 `16k_zh`（默认、稳）？
   推荐默认 `16k_zh`（与 BiBi 一致），设置页允许改引擎。
3. **Zhipu 30 s 上限**：是否在设置页显式标注"单次最长 30 秒"？推荐标注 + 适配器前置拦截；
   不自动切分（v0.1 非目标）。

### 19.4 测试（CI，mock HTTP）

- 每个 adapter 1 个测试文件：本地 `node:http` 起 mock server，断言请求行/头/体字段；
  返回固定 JSON 断言文本解析；返回错误断言异常消息。
- 签名类（Tencent）用固定 timestamp/query 做确定性断言（不依赖当前时间）。
- 语言映射表单独测试（§16）：`auto` 不产生语言字段、`zh` 产生预期值、未支持语言被列表挡住。
- 不在本地跑（AGENTS.md 规定 CI-first）；测试写完 push 让 CI 跑。

---

## 20. 源码与文档索引

### 20.1 BiBi-Keyboard 源码（相对 `/workspace/projects/github/ref/BiBi-Keyboard`）

| 文件 | 内容 |
| --- | --- |
| `app/src/main/java/com/brycewg/asrkb/asr/AsrVendor.kt` | 供应商枚举（含 `deepseek`/`mimo`/`tencent` 等 id） |
| `app/src/main/java/com/brycewg/asrkb/asr/AsrVendorRegistry.kt` | 供应商注册/能力表 |
| `app/src/main/java/com/brycewg/asrkb/asr/BaseFileAsrEngine.kt:776-809` | `pcmToWav` / `pcmToWavUploadAudio`（44 字节头、16 kHz） |
| `app/src/main/java/com/brycewg/asrkb/asr/UploadAudioEncoding.kt` | 上传容器/MIME/文件名（WAV/M4A/AAC/OGG-Opus） |
| `app/src/main/java/com/brycewg/asrkb/asr/SiliconFlowFileAsrEngine.kt` | SiliconFlow（transcriptions + Omni chat） |
| `app/src/main/java/com/brycewg/asrkb/asr/VolcFileAsrEngine.kt` / `VolcStandardFileAsrEngine.kt` / `VolcAuthHeaders.kt` / `VolcAsrModelCatalog.kt` | Volc flash / 标准版 / 鉴权头 / 模型目录 |
| `app/src/main/java/com/brycewg/asrkb/asr/ElevenLabsFileAsrEngine.kt` | ElevenLabs scribe |
| `app/src/main/java/com/brycewg/asrkb/asr/OpenAiFileAsrEngine.kt` | OpenAI transcriptions + chat 兼容 |
| `app/src/main/java/com/brycewg/asrkb/asr/OpenRouterFileAsrEngine.kt` | OpenRouter STT |
| `app/src/main/java/com/brycewg/asrkb/asr/DashscopeFileAsrEngine.kt` | DashScope 三分支（生成 API / qwen3 / Omni） |
| `app/src/main/java/com/brycewg/asrkb/asr/DeepSeekFileAsrEngine.kt` | DeepSeek `/v1/tools/asr` |
| `app/src/main/java/com/brycewg/asrkb/asr/GeminiFileAsrEngine.kt` | Gemini generateContent + transcribe/interactions |
| `app/src/main/java/com/brycewg/asrkb/asr/MiMoFileAsrEngine.kt` | MiMo chat/completions ASR |
| `app/src/main/java/com/brycewg/asrkb/asr/TencentFileAsrEngine.kt` / `TencentStreamAsrEngine.kt` / `TencentAsrModelCatalog.kt` | 腾讯 flash / 流式 / 引擎目录 |
| `app/src/main/java/com/brycewg/asrkb/asr/SonioxFileAsrEngine.kt` | Soniox 异步 4 步 |
| `app/src/main/java/com/brycewg/asrkb/asr/StepAudioFileAsrEngine.kt` | StepAudio SSE |
| `app/src/main/java/com/brycewg/asrkb/asr/ZhipuFileAsrEngine.kt` | 智谱 GLM ASR |
| `app/src/main/java/com/brycewg/asrkb/asr/CohereFileAsrEngine.kt` / `CohereAsrModelPolicy.kt` | Cohere 转写 + 阿拉伯模型策略 |
| `app/src/main/java/com/brycewg/asrkb/store/Prefs.kt:2462-2620` | 全部云端默认端点/模型/常量 |
| `app/src/main/java/com/brycewg/asrkb/store/PrefsAsrVendorFields.kt` | 各供应商配置字段与默认值 |
| `app/src/main/java/com/brycewg/asrkb/store/PrefsOptionLists.kt` | SiliconFlow 等模型选项 |
| `app/src/main/java/com/brycewg/asrkb/store/DashScopePrefsCompat.kt:31-40` | DashScope 新域名 |
| `app/src/main/java/com/brycewg/asrkb/ui/settings/compose/screens/AsrOnlineVendorConfigs.kt` / `AsrVolcengineConfig.kt` | 各供应商语言选项列表 |

### 20.2 官方文档（2026-12 抓取/核对）

- DSH 契约：`dsh-experimental-api-speech-to-text` / `dsh-experimental-speech-to-text` 包内
  `speechProvider` 类型与 registry（本机 `node_modules/@deepseek-ai/` 已安装版本）
- SiliconFlow：<https://docs.siliconflow.cn/cn/docs/api/audio-transcriptions-post>
- Volc flash：<https://www.volcengine.com/docs/6561/1354869>（录音文件识别极速版）；标准版见邻页
- ElevenLabs：<https://elevenlabs.io/docs/api-reference/speech-to-text/convert>（OpenAPI 亦可用
  `/v1/speech-to-text` 描述）
- OpenAI：<https://developers.openai.com/api/docs/guides/speech-to-text>；
  <https://platform.openai.com/docs/api-reference/audio/createTranscription>
- OpenRouter：<https://openrouter.ai/docs/guides/audio-transcriptions>；模型目录
  <https://openrouter.ai/api/v1/models>（筛选 output modality 含 transcription）
- DashScope：<https://docs.bailian.console.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide>、
  <https://help.aliyun.com/zh/model-studio/qwen-audio-3-1-asr-flash>、<https://help.aliyun.com/zh/model-studio/fun-asr-flash>
- DeepSeek：<https://api-docs.deepseek.com/zh-cn/api/asr>
- Gemini：<https://ai.google.dev/gemini-api/docs/transcribe>、<https://ai.google.dev/gemini-api/docs/file-input-methods>
- MiMo：<https://platform.xiaomimimo.com/docs/api/audio/chat>（以 `llms.txt` 索引为准）
- Tencent：<https://cloud.tencent.com/document/product/1093/52097>（录音文件识别极速版）
- Soniox：<https://docs.soniox.com/stt/async/async-transcription>；
  <https://docs.soniox.com/api-reference/stt/transcriptions/create_transcription>；
  <https://docs.soniox.com/api-reference/stt/transcriptions/get_transcription_transcript>；
  <https://docs.soniox.com/stt/async/limits-and-quotas>；<https://docs.soniox.com/stt/concepts/supported-languages>
- StepAudio：<https://platform.stepfun.com/docs/zh/api-reference/audio/transcriptions>（同步）、
  <https://platform.stepfun.com/docs/zh/api-reference/audio/asr-sse>（SSE）、
  <https://platform.stepfun.com/docs/zh/api-reference/audio/asr>（异步文件）
- Zhipu：<https://docs.z.ai/api-reference/audio/create-audio-transcription>（OpenAPI）；国内站
  <https://docs.bigmodel.cn> 同构
- Cohere：<https://docs.cohere.com/reference/create-audio-transcription>；
  <https://docs.cohere.com/docs/transcribe>（模型/语言表）

