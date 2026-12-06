# 本地模型（7 家族 / 11 个模型变体 + 2 个可选标点变体）实现规格：sherpa-onnx-node 1.13.8

> 本文是 `packages/local`（`@ds-hu/dsh-bvi-local`）的实现依据：7 个本地 ASR 家族的 catalog 数据、
> 逐文件下载/校验规格、**可直接照抄的 sherpa-onnx-node 1.13.8 配置字面量**、VAD/分段策略、
> 语言能力、后处理规则、风险与「未验证」项。
>
> - 编写时间：2026-12-06（数据抓取日）。
> - 运行时：`sherpa-onnx-node@1.13.8`（npm 包自带原生库；`sherpa_onnx.version=1.13.8`，
>   gitDate `Thu Sep 10 13:52:45 2026`，内置 ONNX Runtime `1.28.2`，已用 `node -e` 探测确认）。
> - 参考实现：[BiBi-Keyboard](https://github.com/BryceWG/BiBi-Keyboard) commit
>   `d149cb57759fc0b5d795ba6cdd55bce35d3ea10d`（2026-12-05，Android/Kotlin，`sherpa-onnx` JNI 同源 API）。
> - 事实来源优先级：**sherpa-onnx v1.13.8 源码 > HuggingFace 仓库元数据（`?blobs=true`）/官方文档
>   （2026-12-06 抓取）> BiBi 源码**。凡 BiBi 源码与官方行为不一致处，以官方 C++/文档为准并显式标注。
>
> 置信度约定：**高**＝来源直读、且两处独立证据一致；**中**＝单一强来源或推断（文件大小/哈希间接印证）；
> **低**＝推断或社区经验。所有「未验证」项给出最小验证方法（见 §12）。

## 0. 结论速览

### 0.1 已确认事实

1. **7 个家族全部可由 `sherpa-onnx-node@1.13.8` 承载**：6 个 `OfflineRecognizer`（sensevoice、
   funasr_nano、qwen3_asr、parakeet、giga_am、firered_asr）+ 1 个 `OnlineRecognizer`（x_asr 流式）。
2. `sherpa-onnx-node` 的 JS 层与原生层**缺少完整的 JSDoc 描述**（`types.js` 没有 `funasrNano`/`qwen3Asr`
   字段），必须以 v1.13.8 的 **C++ addon 源码**为准；本文所有配置字段已用
   `harmony-os/SherpaOnnxHar/sherpa_onnx/src/main/cpp/addon-non-streaming-asr.cc`（v1.13.8）逐字段核对。
3. **7 家族 11 个模型变体的逐文件 sha256 + 字节数已全部固定**（来源：BiBi `LocalModelIntegrity.kt`，
   并用 HF 固定 revision 的 `lfs.sha256` 逐文件复核）。其中 9 个变体有**官方/仓库 per-file 源**；
   2 个变体（`mlt-int8`、`qwen3-1.7b-int8`）只有 BiBi 的 GitHub release zip 归档。附录 A 的标点变体
   （`punct-int8` 仅 zip / `punct-fp32` 有 HF per-file）另算，不属于 7 家族。
4. **Qwen3-1.7B 在 1.13.8 下可用**：BiBi 的 zip 内容与 sherpa-onnx 官方 1.13.8 的 Qwen3 实现匹配；
   官方 1.7B 模型在 1.13.8 之前有「非居中 STFT」问题，PR #3873（2026-08-31 合并，v1.13.8 收录）已修复，
   1.13.8 无需任何额外开关（源码级确认，推理未本地验证）。
5. `OfflineRecognizer.setConfig()` 在 v1.13.8 的实现只是 `config_ = config`（`offline-recognizer-impl.cc:935-937`），
   **不重载模型**，官方 SenseVoice 模板因此可以在每次请求时切换 `language`；本地 worker 可放心复用同一 recognizer。
6. `OfflineStream.setOption(key, value)` 在 1.13.8 原生层存在（`sherpa-onnx-node/non-streaming-asr.js:44`），
   Qwen3-ASR 用它做 per-stream 的 `language` / `hotwords` / `max_total_len`，**不需要**改模型配置。
7. VAD（Silero）与标点（CT-Transformer）都只是**可选能力**：BiBi 中只有 FireRed 引擎接入了标点模型，
   其余家族不自动加标点（`SherpaPunctuationManager.kt:13-20` 注释明确「当前仅提供能力封装」）。

### 0.2 家族 × 变体总表

| provider id | 家族 | 变体 | 文件数 | 下载字节 | 运行时 | 默认 |
|---|---|---|---|---|---|---|
| `bvi-local-sensevoice` | SenseVoice | `small-int8` | 2 | 239,549,735 | **offline** | ✅ |
| `bvi-local-sensevoice` | SenseVoice | `small-full` | 2 | 937,933,072 | offline |  |
| `bvi-local-funasr-nano` | FunASR Nano | `nano-int8` | 6 | 1,009,605,061 | **offline** | ✅ |
| `bvi-local-funasr-nano` | FunASR Nano | `mlt-int8` | 6 | 1,009,603,788 | offline |  |
| `bvi-local-qwen3-asr` | Qwen3-ASR | `qwen3-0.6b-int8` | 6 | 987,015,347 | **offline** | ✅ |
| `bvi-local-qwen3-asr` | Qwen3-ASR | `qwen3-1.7b-int8` | 6 | 2,403,854,863 | offline |  |
| `bvi-local-parakeet` | Parakeet TDT | `0.6b-v2-int8` | 4 | 661,288,526 | offline |  |
| `bvi-local-parakeet` | Parakeet TDT | `0.6b-v3-int8` | 4 | 670,576,784 | **offline** | ✅ |
| `bvi-local-giga-am` | GigaAM v3 | `giga-v3` | 4 | 231,897,202 | **offline** | ✅ |
| `bvi-local-firered-asr` | FireRedASR2 | `ctc-int8` | 2 | 775,940,592 | **offline** | ✅ |
| `bvi-local-x-asr` | X-ASR | `x-asr-480ms` | 4 | 614,596,718 | **online** | ✅ |

> 说明：`runtime` 指该家族用 `OfflineRecognizer`（offline）还是 `OnlineRecognizer`（online）。
> 「文件数/下载字节」是变体目录内**模型文件**合计（不含共享 VAD、不含解压临时空间）。
> `bvi-local-sensevoice` 等 provider id 遵循 `docs/ARCHITECTURE.md` §3.4 的 `bvi-local-<family>` 约定。

### 0.3 最可能踩的配置坑（按可能性排序）

| # | 坑 | 后果 | 正确做法 |
|---|---|---|---|
| 1 | **FunASR Nano / Qwen3-ASR 的 `tokens` 传了非空值**，或 `tokenizer` 传成文件路径 | 启动校验失败或 tokenizer 初始化崩溃 | `tokens: ''`；`funasrNano.tokenizer`/`qwen3Asr.tokenizer` 必须是**目录**（含 `vocab.json`+`merges.txt`，Qwen3 还要 `tokenizer_config.json`）；见 `offline-model-config.cc:98-108` 的 tokens 免检条件 |
| 2 | **X-ASR 收尾没补静音**：直接 `inputFinished()` | 最后一两个字被吞 | 按 BiBi 协议：先 drain，再喂 `2 × 480ms` 静音（960 ms），再 `inputFinished()`，再 drain；见 §8.3 |
| 3 | **Parakeet 用错 `modelType`**（空着或 `transducer`） | 走 zipformer 分支，加载/解码报错 | `modelType: 'nemo_transducer'` + `encoder/decoder/joiner` 三元组；见 §5.2 |
| 4 | **Parakeet 混用 BiBi zip 文件与 HF 新文件** | sha256 校验失败，或文件不配套 | BiBi zip 与 HF `2026-11-07` 重新导出的文件**不同**（编码器差 98 KB）；二选一，本仓库建议默认 HF 固定 revision，见 §5.1 |
| 5 | **Qwen3 / FunASR 不做 24 s 分段，直接把 120 s 音频丢进去** | 输出被 `maxTotalLen/max_new_tokens` 截断，长音频丢失尾部 | 按 §4.6/§3.5：VAD 静音切块，块长 15–24 s，逐块识别后按规则拼接 |
| 6 | **SenseVoice 的 `language` 传 `'zh-CN'`/`'Chinese'`** | 识别语言被当作未知/报错 | 只接受 `auto|zh|en|ja|ko|yue`；见 §2.3 |
| 7 | **FunASR 的 `language` 传 ISO 码** | prompt 变成「语音转写成zh：」，效果未知 | 必须传中文词（`中文/英文/日文/粤语/...`），C++ 直接拼进 user prompt；见 §3.3 |
| 8 | **FireRed 期望自带标点** | 输出无标点、无大小写 | BiBi 也依赖可选标点模型；v0.1 建议默认关闭，见 §7.4 与附录 A |
| 9 | **把 `numThreads` 设得比机器核数大** | 延迟抖动/内存上升 | 默认 2–4；BiBi 默认 sensevoice 2、funasr 4、qwen 3、parakeet 3、giga 3、firered 2、x-asr 2（`store/Prefs.kt:1803-1964`） |
| 10 | **把模型加载放在 Host 主进程** | 事件循环阻塞数十秒 | 必须放 worker 子进程（§1.8）；BiBi 也是独立线程/进程模型 |

### 0.4 各模型置信度汇总

| 家族 | 配置正确性 | 文件/哈希 | 下载源 | 运行时行为（推理质量/RTF/内存） |
|---|---|---|---|---|
| SenseVoice | 高 | 高 | 高（HF 官方仓库 + BiBi 一致） | 未验证（需 CI smoke） |
| FunASR Nano | 高 | 高（nano）；高（mlt，归档） | 高（nano 官方；mlt 仅归档） | 未验证 |
| Qwen3-ASR | 高 | 高（0.6B）；中-高（1.7B，仅归档且无官方 HF） | 高（0.6B）；中（1.7B 仅 BiBi zip） | 未验证（1.7B 兼容性=源码级确认） |
| Parakeet | 高 | 中（BiBi zip 与 HF 当前内容不同） | 中（两源并存，需二选一） | 未验证 |
| GigaAM | 高 | 高 | 高 | 未验证 |
| FireRed | 高 | 高 | 高 | 未验证 |
| X-ASR | 高 | 高 | 高（HF 原始仓库 chunk-480ms） | 未验证（流式收尾逻辑=BiBi 源码级确认） |

---

## 1. 公共运行时事实（所有家族共享）

### 1.1 版本与 API 面

```text
sherpa-onnx-node@1.13.8
  version            = '1.13.8'
  onnxruntimeVersion = '1.28.2'
  gitDate            = 'Thu Sep 10 13:52:45 2026'
原生库：sherpa-onnx-linux-x64/sherpa-onnx.node + libsherpa-onnx-c-api.so
```

JS 层可用的类/方法（`node -e` 实测，未加载模型）：

```js
// non-streaming-asr.js
class OfflineStream      { constructor(); acceptWaveform({samples: Float32Array, sampleRate}); setOption(key, value) }
class OfflineRecognizer  { constructor(config); createStream([hotwords]); setConfig(config);
                           decode(stream); decodeAsync(stream); getResult(stream) }

// streaming-asr.js
class OnlineStream       { acceptWaveform({samples, sampleRate}); inputFinished(); ... }
class OnlineRecognizer   { constructor(config); createStream(); isReady(stream);
                           decode(stream); decodeStreams(streams); isEndpoint(stream); reset(stream); getResult(stream) }

// vad.js / punctuation.js / wave-reader.js
class Vad                { constructor(config, bufferSeconds); acceptWaveform({samples, sampleRate});
                           isEmpty(); isDetected(); front(); pop(); clear(); reset(); flush() }
class OfflinePunctuation { constructor(config); addPunct(text) }
readWave(filename)
```

> 注意：`createAsync()` 是工厂辅助（`OfflineRecognizer.createAsync(config)`），与构造等价的异步版本；
> 官方模板在 worker 里用同步构造即可（阻塞的是 worker 进程，不阻塞 Host）。

### 1.2 三种 recognizer 的配置对象（v1.13.8 权威字段）

`sherpa-onnx-node` 的配置对象与 C++ `SherpaOnnxOfflineRecognizerConfig` /
`SherpaOnnxOnlineRecognizerConfig` 同名 camelCase 映射。**离线通用形状**：

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    // 每个家族二选一填写：senseVoice / funasrNano / qwen3Asr / transducer / fireRedAsrCtc ...
    tokens: '<path>',        // FunASR/Qwen3 例外：必须 ''
    numThreads: 2,
    provider: 'cpu',        // 'cpu' | 'cuda' | 'coreml' | 'directml'（本仓库只用 cpu）
    debug: 0,               // 1 = 原生层打印详细日志，排障时打开
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
}
```

C++ addon 字段映射证据（v1.13.8）：
- `addon-non-streaming-asr.cc:15` `GetOfflineTransducerModelConfig`、`:114` FireRed、`:129` FunASR Nano、
  `:157` Qwen3-ASR、`:333` SenseVoice、`:351` `GetOfflineModelConfig`（`:361-377` 组装各子配置）。
- `offline-model-config.cc:98-108`：**只有**当 `funasr_nano.encoder_adaptor` 与
  `qwen3_asr.conv_frontend` 都为空时才要求 `tokens` 文件存在——这就是 FunASR/Qwen3 必须传 `tokens: ''` 的原因。
- 必填校验：`offline-model-config.cc` 中 `SenseVoice.Validate()` 要求 `model` 非空且 `language` 合法
  （`auto|zh|en|ja|ko|yue`，见 `offline-sense-voice-model-config.cc`）；`FireRedAsrCtc.Validate()`
  要求 `model` 存在；`NemoTransducer` 要求 encoder/decoder/joiner 均存在；FunASR/Qwen3 要求对应
  5/4 个路径非空且 tokenizer 目录包含必需文件。

**在线（流式）通用形状**（X-ASR 用）：

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: '...', decoder: '...', joiner: '...' },
    tokens: '<tokens.txt>',
    numThreads: 2,
    provider: 'cpu',
    modelType: 'zipformer2',   // X-ASR 的 encoder metadata 是 zipformer2；显式写死更稳
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
  enableEndpoint: false,       // v0.1 不做 VAD/端点切句，整句解码
  rule1MinTrailingSilence: 2.4,
  rule2MinTrailingSilence: 1.2,
  rule3MinUtteranceLength: 20,
}
```

参考：`online-recognizer.h:94-113`（v1.13.8：`enable_endpoint` 默认 true、`decoding_method` 默认
`greedy_search`、`max_active_paths` 默认 4、`blank_penalty` 默认 0）。

### 1.3 音频输入：WAV → Float32

服务层传给我们的是**规范化 WAV**（16 kHz、单声道、PCM16、44 字节头；`packages/core/lib/wav.js`
负责解析/规范化）。worker 内转换与官方模板一致：

```js
// 官方模板 dsh-experimental-speech-to-text-sensevoice/src/inference.ts 的写法（已验证可用）
function wavToSamples(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = (bytes.byteLength - 44) >> 1
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) samples[i] = view.getInt16(44 + i * 2, true) / 32768
  return samples
}
```

要求：`sampleRate` 必须与 WAV 头一致（16 kHz）；不接受双声道/8 kHz（服务层已规范化）。
不要用 `readWave()`（它会自己读文件，路径在 worker 里不必要）。

### 1.4 Silero VAD（可选，按家族启用）

BiBi / 官方模板都使用 Silero VAD ONNX。配置字面量（官方模板已验证）：

```js
const vadConfig = {
  sileroVad: {
    model: '<dataRoot>/_shared/silero_vad.onnx',
    threshold: 0.5,
    minSilenceDuration: 0.5,     // 秒，两段语音间最短静音
    minSpeechDuration: 0.25,     // 秒，最短语音段
    maxSpeechDuration: 30,       // 秒，单段语音上限（官方模板 segmentSeconds=30）
    windowSize: 512,             // 必须与模型训练时一致（16 kHz 下 512 样本）
  },
  sampleRate: 16000,
  numThreads: 1,
  provider: 'cpu',
  debug: 0,
}
const vad = new Vad(vadConfig, /* bufferSeconds */ segmentSeconds + minSilenceSeconds + 1)
```

VAD 资产（**已验证**，2026-12-06 下载复算哈希）：

| 项 | 值 |
|---|---|
| URL | `https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx` |
| 镜像 | `https://hf-mirror.com/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx`（实测 200） |
| 字节 | 1,807,522 |
| sha256 | `a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28` |

VAD 用法（官方模板 `inference.ts`，也是本地推荐）：

```js
vad.acceptWaveform({ samples, sampleRate: 16000 })
vad.flush()
while (!vad.isEmpty()) {
  const seg = vad.front()          // { start: 样本数, samples: Float32Array }
  vad.pop()
  const text = await recognize(seg.samples)   // 每段单独 decode
}
```

风险：`front().start` 在「冷启动」时可能把段首吞掉一点，官方模板的做法是把
`vadOnsetPaddingSeconds`（默认 0.3 s）的音频补回段首；我们沿用该策略即可。

### 1.5 分段与拼接策略（LLM 类模型必须）

BiBi 对**非流式**模型用「整段」为主，只有超过上限才切；对 **FunASR/Qwen3/GigaAM** 用 VAD 静音切块。
常量（`NonStreamingProgressiveChunking.kt`）：

```kotlin
NON_STREAMING_MIN_CHUNK_MS = 15_000
NON_STREAMING_MAX_CHUNK_MS = 24_000
ONLINE_NON_STREAMING_MIN_CHUNK_MS = 45_000
ONLINE_NON_STREAMING_MAX_CHUNK_MS = 60_000
```

- **只在总时长 > MAX 时才切块**，目标块长 15–24 s；切点优先落在 VAD 静音处，否则硬切。
- 拼接：`joinNonStreamingChunkTexts`——相邻块之间**仅当**两侧字符是 ASCII/Cyrillic 字母或数字，
  或前块以 `,.!?;:` 结尾时才补一个空格；中文等 CJK 字符之间不补空格
  （`NonStreamingProgressiveChunking.kt`）。
- 本仓库 v0.1 简化：`chunkMs = 15_000–24_000`，用 VAD 段自然切；每个变体在 worker 内只保留
  **一个** recognizer 实例，块间串行 decode（内存最省）。

### 1.6 文本后处理与 ITN

| 家族 | 服务端必须做 | 可选 |
|---|---|---|
| SenseVoice | 无（`useInverseTextNormalization=1` 时自带 ITN+标点；`language` 由配置控制） | 关闭 ITN 时需自己做基础清理（去首尾空白） |
| FunASR Nano | 无（C++ 内部 ITN/homophone 已处理）；去掉首尾空白 | 自定义 `systemPrompt`/`userPrompt`（BiBi 固定 `语音转写：`） |
| Qwen3-ASR | 清理 `<asr_text>` 前后的 scaffold、`<|im_start|>`/`<|im_end|>` 等特殊 token（C++ 已 strip 大部分，仍需兜底） | 中文规则 ITN（BiBi 的 `ChineseItn`，v0.1 建议不做） |
| Qwen3-ASR | 清理后 `trim()` | 语言提示（`setOption('language', ...)`）、hotwords |
| Parakeet | `trim()`（模型自带标点/大小写） | 无 |
| GigaAM | `trim()`（模型自带标点） | 无 |
| FireRed | 清理 `<sil>`、多余空格、`trim()` | 中文规则 ITN、CT-Transformer 标点（附录 A） |
| X-ASR | CJK 间距规范化（`formatXAsrText`：中文之间不留空格，中英之间单空格），`trim()` | 中文规则 ITN |

**中文规则 ITN（`ChineseItn.kt` 系列，约 6 个文件 + 词表资源）不建议 v0.1 移植**：体积/维护成本高，
且 SenseVoice/FunASR 已内置 ITN；Qwen3/FireRed/X-ASR 先输出模型原文即可，文档中标记为已知限制。

### 1.7 下载与校验（所有变体统一）

```text
来源优先级：per-file 固定 revision HF URL（主）+ hf-mirror.com（镜像）
            → 无 per-file 源的变体：BiBi release zip（主，sha256 校验）
            → 官方 asr-models tar.bz2 仅人工排障（Node 无 bzip2）
校验：字节数 + sha256 双重校验；下载到 `<file>.part` → 校验通过 → 原子 rename
解压：zip 用 node:zlib（deflateRaw/inflateRawSync 流式）自实现；解压到临时目录 → 逐文件校验 → rename
失败：sha 不符 = 硬失败（不改文件、提示重试/换源）；大小不符 = 当作下载中断重试一次
```

**复用已有模型目录（v0.4）**：provider 的 `prepare({ modelDir })` 允许把一个绝对目录当作变体来源：

```text
目录存在且是目录
逐个 variant.files：<目录>/<relativePath> 存在、字节数相等、sha256 相等
需要 VAD 的系列：共享 Silero VAD 仍校验/下载到 <dataRoot>/_shared/
失败：发布官方 failed 状态（缺少文件 / 大小 / 摘要 / 权限），不静默回退下载
成功：worker 直接用该目录启动；不复制、不写入、不删除用户文件
切换变体清空 modelDir；modelDir: null 回退托管下载（文件缺失时重新下载）
```

HF per-file URL 形态（内容寻址，固定 revision 后**不可变**）：

```text
https://huggingface.co/<repo>/resolve/<40位commit>/<path>
https://hf-mirror.com/<repo>/resolve/<40位commit>/<path>      # mirrorURL = url.replace(HF, MIRROR)
```

### 1.8 worker 进程隔离（必须）

模型加载（秒级到数十秒）与推理（CPU 密集、无异步 API）**绝不能在 Host 主进程做**。
沿用官方 experimental 模板的结构（`dsh-experimental-speech-to-text-sensevoice/src/`）：

```text
Host（provider.ts）                        Worker（worker.js）
  spawn/fork 子进程 ──────────────────────▶ 1. 读 argv[2] JSON（变体/模型路径/线程数/语言）
  等 stdout 第一行 {"port":N}              2. require('sherpa-onnx-node')，构造 recognizer（阻塞）
  HTTP POST /transcribe (loopback)          3. HTTP listen 127.0.0.1:0，打印 {"port":N}
    Authorization: Bearer <token>           4. 每请求：WAV→Float32→(VAD/分段)→decode→JSON 返回
  超时/空闲关进程                            5. 进程退出即释放全部内存
```

要点（全部来自官方模板源码，均已读）：
- token：`crypto.randomBytes(32).toString('hex')`，通过环境变量传给子进程后 **从 env 删除**；
  服务端用 `timingSafeEqual` 比较 `Bearer <token>`。
- 请求体限制：`content-length` 必须在 `[46, maxAudioBytes]`（合法 WAV 最小值 46，官方模板 `maxAudioBytes=4MiB`）。
- 错误：非法输入 HTTP 400 `{code:'invalid-input'}`；其它 500；worker 未就绪前失败只写 stderr 并 exit 1，
  Host 把 stderr 收进 preparation 错误里。
- 退出：Host 发 SIGTERM 后 `graceMs`（1 s）内 SIGKILL；`idleTimeoutMs`（默认 5 min）回收；
  崩溃后下一次 prepare/transcribe 重启。我们的版本把「预热 + 保活」做成设置项（对齐 BiBi 的 preload/keepAlive）。

---

## 2. SenseVoice（`bvi-local-sensevoice`）

### 2.1 变体与文件

- 变体：`small-int8`（默认，239.5 MB）、`small-full`（fp32，937.9 MB）。
- 来源：HF `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` @
  `2365baeacb507f821a0c8120fcee3d484dba7a07`，逐文件 sha256 与 BiBi 完全一致（**高**）。
- 官方 tar.bz2（备用对照）：见附录 B.3。

**`small-int8` 文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `model.int8.onnx` | 239,233,841 | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` | https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx |
| `tokens.txt` | 315,894 | `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc` | https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 239,549,735 字节（239.5 MB）。

**`small-full` 文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `model.onnx` | 937,617,178 | `977016bd9c79f9eb343430b5cc305e07ab64d5212dff41b0dcfa1694bee9a8cb` | https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.onnx |
| `tokens.txt` | 315,894 | `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc` | https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 937,933,072 字节（937.9 MB）。

### 2.2 配置字面量（照抄）

```js
// runtime.configure(paths) 返回 OfflineRecognizer 配置
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    senseVoice: {
      model: paths['model.int8.onnx'],          // small-full 用 paths['model.onnx']
      language: 'auto',                        // auto | zh | en | ja | ko | yue
      useInverseTextNormalization: 1,          // 1 = 逆文本正则化（数字/日期等），且模型自带标点
    },
    tokens: paths['tokens.txt'],
    numThreads: 2,
    provider: 'cpu',
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
}
```

`runtime.kind: 'offline'`。`paths` 是「相对变体目录的文件名 → 绝对路径」的映射，由 provider 生成，
**configure 必须是纯函数**（CI 可离线断言 JSON 形状，不加载原生库）。

### 2.3 语言与 ITN 语义

- `language` 合法值只有：`auto`、`zh`、`en`、`ja`、`ko`、`yue`（C++ `SenseVoice` 校验，非法值会
  在 `Validate()` 处报错）。BiBi 的语言下拉即这 6 项（`AsrLocalVendorConfigs.kt`）。
- `useInverseTextNormalization=1`：输出数字/日期/货币等规范化文本，并**带标点**（官方文档
  「This model supports punctuations if you set use_itn to 1」）。设为 0 则输出更「原始」、无标点。
- 语言在 C++ 是**模型配置**字段，不是 stream option；切语言用 `recognizer.setConfig(...)`
  （v1.13.8 只替换 config 指针，不重载模型，见 §0.1）。官方模板正是这样每次请求切语言。

### 2.4 推理策略

- **整段识别**（BiBi `SenseVoiceFileAsrEngine.kt:582-631`，无 VAD 的基础路径）。
- 官方模板走 VAD 分段（30 s 段）后逐段识别再拼接；我们 v0.1 采用：
  时长 ≤ 24 s：整段；> 24 s：VAD 静音切成 15–24 s 块（§1.5）。
- 长音频风险：SenseVoice 本身支持长输入（A100 上 13.8 s 音频 RTF≈0.1，官方文档示例），
  但内存随帧数增长；24 s 上限是保守折中（BiBi 的 progressive chunk 同量级）。

### 2.5 风险 / 未验证

- 未验证：真实 RTF、冷启动耗时、int8 与 fp32 精度差异（本地不允许跑推理；验证方法见 §12）。
- 已知：BiBi 文案「约 160MB」是**压缩包**大小，真实磁盘 239.5 MB（int8）/937.9 MB（fp32），UI 必须用真实字节数。
- `provider: 'cpu'` 之外的 provider 名称在 1.13.8 原生库是否可用未验证（本仓库只用 cpu，不影响）。

**置信度：高**（配置/文件/URL 均双源一致；运行时指标未验证）。

---

## 3. FunASR Nano（`bvi-local-funasr-nano`）

### 3.1 变体与文件

- 变体：`nano-int8`（默认，1.0096 GB，官方 HF）、`mlt-int8`（1.0096 GB，31 语言，仅 BiBi zip）。
- `nano-int8` 来源：HF `csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30` @
  `6f16bd378457e13f36ccf3910df9017f96c346fb`，与 BiBi 完全一致（**高**）。
- `mlt-int8` 来源：BiBi release zip（`2e162c11…`，见附录 B.2），归档内含 nano 命名的根目录
  （BiBi 用 MLT 权重替换后重打包），解压按相对路径映射（**高**，已解析 zip 中央目录核对文件名与大小）。
- tokenizer：两个变体共用 Qwen3-0.6B tokenizer 三件套（`tokenizer.json` + `merges.txt` + `vocab.json`）。
  MLT zip 内三件套的未压缩字节数与 CRC32 与 HF 上这三个文件**完全一致**（CRC32 实测：
  `42998796` / `8a9480f3` / `a9680d30`），故 sha256 可直接沿用（**高**）。

**`nano-int8` 文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `encoder_adaptor.int8.onnx` | 237,792,748 | `f36dea2e30fbc33b5db1d7a7265cc976c5e5586c77b042d5adb1ad27c72db422` | https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/encoder_adaptor.int8.onnx |
| `llm.int8.onnx` | 600,356,593 | `dfbf9aa3be41bccc257587f151e15c63fbe1b549f2b517f5ccd5bdce3bf4322a` | https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/llm.int8.onnx |
| `embedding.int8.onnx` | 155,584,380 | `95e61cd0c9c3b9543339a4cf973c95c116815e745ccc1e0285cbd81f76d18644` | https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/embedding.int8.onnx |
| `Qwen3-0.6B/tokenizer.json` | 11,422,654 | `aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4` | https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/tokenizer.json |
| `Qwen3-0.6B/merges.txt` | 1,671,853 | `8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5` | https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/merges.txt |
| `Qwen3-0.6B/vocab.json` | 2,776,833 | `ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910` | https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/vocab.json |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 1,009,605,061 字节（1009.6 MB）。

**`mlt-int8` 文件清单**

> 本变体无逐文件官方源，使用 §10.2 的 GitHub release 归档（`sherpa-onnx-funasr-mlt-nano-int8-2026-03-21.zip`，757,411,929 字节，sha256 `2e162c110b3fbf74cd68c015b5fe7e094b1161a43bc90ae1ded34792e42eff41`）。解压后按下列清单逐文件校验（文件名/字节数/sha256 必须完全一致）。

| 文件（变体目录内相对路径） | 字节 | sha256 | 归档内路径（解压后映射） |
|---|---|---|---|
| `encoder_adaptor.int8.onnx` | 237,792,749 | `0ccd6c75ffe07d724921fd0787389479c3ae8d84e60f55508f43d87c0f02bc85` | 归档根目录下 `encoder_adaptor.int8.onnx` |
| `llm.int8.onnx` | 600,356,593 | `2e54f5d0e7a7147df785a8318d8680a582678f95fb3dfbb5b9aa2d4e55e6ff6c` | 归档根目录下 `llm.int8.onnx` |
| `embedding.int8.onnx` | 155,583,106 | `2eb6f47e9119b0e92cb38caea8d41505d446c7ee829a44f91619498a6ec7594b` | 归档根目录下 `embedding.int8.onnx` |
| `Qwen3-0.6B/tokenizer.json` | 11,422,654 | `aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4` | 归档根目录下 `Qwen3-0.6B/tokenizer.json` |
| `Qwen3-0.6B/merges.txt` | 1,671,853 | `8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5` | 归档根目录下 `Qwen3-0.6B/merges.txt` |
| `Qwen3-0.6B/vocab.json` | 2,776,833 | `ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910` | 归档根目录下 `Qwen3-0.6B/vocab.json` |

> 合计 1,009,603,788 字节（1009.6 MB）；归档 757,411,929 字节（757.4 MB）。

### 3.2 配置字面量（照抄）

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    funasrNano: {
      encoderAdaptor: paths['encoder_adaptor.int8.onnx'],
      llm:            paths['llm.int8.onnx'],
      embedding:      paths['embedding.int8.onnx'],
      tokenizer:      paths['Qwen3-0.6B'],      // ← 目录，不是文件
      // 以下可省略（C++ 默认值已在括号内）；BiBi 只显式传 userPrompt
      systemPrompt: 'You are a helpful assistant.',
      userPrompt: '语音转写：',
      maxNewTokens: 512,
      temperature: 1e-6,
      topP: 0.8,
      seed: 42,
      itn: true,
      // language / hotwords 见 §3.3
    },
    tokens: '',                                  // ← 必须空串（tokenizer 从目录加载）
    numThreads: 4,
    provider: 'cpu',
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
}
```

字段与默认值来源：`addon-non-streaming-asr.cc:129-156`（`system_prompt`…`hotwords` 全字段映射）、
`offline-funasr-nano-model-config.cc`（默认值：system `"You are a helpful assistant."`、
user `"语音转写："`、`max_new_tokens=512`、`temperature=1e-6`、`top_p=0.8`、`seed=42`、`itn=true`）。

### 3.3 `language` 的精确语义（关键坑）

C++ `BuildUserPrompt`（`offline-recognizer-funasr-nano-impl.cc`）规则（**高**，源码直读）：

1. 若给了 `hotwords` → prompt 用 `"语音转写成以下文本，不要添加标点："` 风格 + 热词约束；
2. 若给了 `language`（BiBi 传中文词）→ prompt = `语音转写成<language>：`；
3. 若 `itn=false` → 追加 `，不进行文本规整`；
4. 否则只用 `userPrompt`（默认 `语音转写：`）。
5. `itn=true`（默认）时，结果还会经 `ApplyInverseTextNormalization` + `ApplyHomophoneReplacer`（同音字替换）。

因此 **language 必须传 BiBi 的中文词**（传 ISO 码会拼出「语音转写成zh：」，效果未验证）：

| 服务语言码 | BiBi/我们传给 `funasrNano.language` |
|---|---|
| `auto` | `''`（空串 = 不指定，走 userPrompt） |
| `zh` | `中文` |
| `en` | `英文` |
| `ja` | `日文` |
| mlt 额外：`yue` | `粤语` |
| `ko` `vi` `id` `th` `ms` `fil` `ar` `hi` | `韩文` `越南语` `印尼语` `泰语` `马来语` `菲律宾语` `阿拉伯语` `印地语` |
| `bg` `hr` `cs` `da` `nl` `et` `fi` `el` `hu` `ga` `lv` `lt` `mt` `pl` `pt` `ro` `sk` `sl` `sv` | `保加利亚语` `克罗地亚语` `捷克语` `丹麦语` `荷兰语` `爱沙尼亚语` `芬兰语` `希腊语` `匈牙利语` `爱尔兰语` `拉脱维亚语` `立陶宛语` `马耳他语` `波兰语` `葡萄牙语` `罗马尼亚语` `斯洛伐克语` `斯洛文尼亚语` `瑞典语` |

> `nano-int8` 只支持 `中文/英文/日文`（BiBi 的通用语言集合）；`mlt-int8` 支持上面 31 语言。
> `auto` 统一传空串，两个变体都可用。

### 3.4 tokenizer 目录要求（C++ Validate）

`funasrNano.tokenizer` 指向的目录**必须**包含：`vocab.json`、`merges.txt`（校验存在），
模型解码还需要 `tokenizer.json`（BiBi 三个都装）。缺任何一个 → 启动失败。

### 3.5 推理策略与长音频

- VAD 静音切块，块长 15–24 s，逐块识别后 `joinNonStreamingChunkTexts` 拼接（§1.5）。
- 单块内 `maxNewTokens=512` 已足够（24 s 中文 ≈ 120–200 token）；不要为了长音频把它调到 2048，
  长上下文会显著增加显存/内存并可能触发复读。
- 热词（`hotwords`）：C++ 支持，但会覆盖 prompt 风格；v0.1 不暴露。

### 3.6 风险 / 未验证

- `mlt-int8` 只有 BiBi zip 源（无官方 HF 仓库）；社区仓库 `lorneluo/…-2512` 文件**不同**（勿混用）。
- MLT 语言 prompt 的效果（「语音转写成粤语：」vs 空 prompt）未验证；建议默认 `auto`（空串），
  仅当用户显式选语言时传中文词。
- `systemPrompt/userPrompt` 会随语言/itn 分支被覆盖，不要假设三处同时生效。
- 未验证：内存（估 3–4 GB）、RTF、24 s 分段边界准确性。

**置信度：高**（nano 全链路双源一致；mlt 归档内容/布局已确认，运行时未验证）。

---

## 4. Qwen3-ASR（`bvi-local-qwen3-asr`）

### 4.1 变体与文件

- 变体：`qwen3-0.6b-int8`（默认，987.0 MB，官方 HF）、`qwen3-1.7b-int8`（2.404 GB，仅 BiBi zip）。
- 0.6B 来源：HF `csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25` @
  `68818b2313fe77bd06f6a7c5068ff3ef59d02b8a`，与 BiBi 完全一致（**高**）。
- 1.7B 来源：BiBi release zip（`785d5fbe…`）。官方 sherpa-onnx 只有 ModelScope fp32 版；1.7B int8
  是 BiBi 自制转换。社区有 `thieunv-asilla/…` 与 `chinayin/…`（文件/布局不同，**不要用**）。
- 两个变体共用 tokenizer 三件套 `merges.txt` / `vocab.json` / `tokenizer_config.json`
  （1.7B zip 内三件套的字节数与 CRC32 与 HF/Qwen 标准 tokenizer 完全一致，实测 `42998796`/`8a9480f3`/`1dcd864d`，
  故 sha256 可沿用，**高**）。

**`qwen3-0.6b-int8` 文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `conv_frontend.onnx` | 44,148,281 | `d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e` | https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/conv_frontend.onnx |
| `encoder.int8.onnx` | 182,491,662 | `60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9` | https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/encoder.int8.onnx |
| `decoder.int8.onnx` | 755,914,231 | `4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771` | https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/decoder.int8.onnx |
| `tokenizer/merges.txt` | 1,671,853 | `8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5` | https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/merges.txt |
| `tokenizer/vocab.json` | 2,776,833 | `ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910` | https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/vocab.json |
| `tokenizer/tokenizer_config.json` | 12,487 | `4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c` | https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/tokenizer_config.json |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 987,015,347 字节（987.0 MB）。

**`qwen3-1.7b-int8` 文件清单**

> 本变体无逐文件官方源，使用 §10.2 的 GitHub release 归档（`sherpa-onnx-qwen3-asr-1.7B-int8-2026-08-04.zip`，2,065,065,691 字节，sha256 `785d5fbed4c1aeb4d68b9ba6fc43564f4887aef21acb7b5482e23d37dbb3af1a`）。解压后按下列清单逐文件校验（文件名/字节数/sha256 必须完全一致）。

| 文件（变体目录内相对路径） | 字节 | sha256 | 归档内路径（解压后映射） |
|---|---|---|---|
| `conv_frontend.onnx` | 48,080,441 | `3cb27a9fe94d95c938e476f2012b21aba2ec0bfceef33b0e58acd208946bafdd` | 归档根目录下 `conv_frontend.onnx` |
| `encoder.int8.onnx` | 314,222,162 | `a5deedae034ece715de8ed204378d8c77f889af3a60c2566581135e84cced7cd` | 归档根目录下 `encoder.int8.onnx` |
| `decoder.int8.onnx` | 2,037,091,087 | `41eafdf582b124c5fb050a59ca3331a6ec62db0d5ce35d456e9f999f7e6ad042` | 归档根目录下 `decoder.int8.onnx` |
| `tokenizer/merges.txt` | 1,671,853 | `8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5` | 归档根目录下 `tokenizer/merges.txt` |
| `tokenizer/vocab.json` | 2,776,833 | `ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910` | 归档根目录下 `tokenizer/vocab.json` |
| `tokenizer/tokenizer_config.json` | 12,487 | `4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c` | 归档根目录下 `tokenizer/tokenizer_config.json` |

> 合计 2,403,854,863 字节（2403.9 MB）；归档 2,065,065,691 字节（2065.1 MB）。

### 4.2 配置字面量（照抄）

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    qwen3Asr: {
      convFrontend: paths['conv_frontend.onnx'],
      encoder:      paths['encoder.int8.onnx'],
      decoder:      paths['decoder.int8.onnx'],
      tokenizer:    paths['tokenizer'],        // ← 目录，不是文件
      maxTotalLen: 512,                        // BiBi 显式值（C++ 默认 512）
      maxNewTokens: 512,                       // BiBi 显式值（C++ 默认 128！）
      // temperature: 1e-6 / topP: 0.8 / seed: 42 用默认即可
    },
    tokens: '',                                // ← 必须空串
    numThreads: 3,
    provider: 'cpu',
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
}
```

### 4.3 per-stream 选项（`OfflineStream.setOption`）

```js
const stream = recognizer.createStream()
stream.setOption('language', 'zh')        // 可选：强制语言，C++ 拼 "language zh" 提示
stream.setOption('hotwords', '热词1,热词2') // 可选
stream.setOption('max_total_len', '1024') // 可选：长音频放大（默认 512）
stream.acceptWaveform({ samples, sampleRate: 16000 })
await recognizer.decodeAsync(stream)
const { text } = recognizer.getResult(stream)
```

- `language` 的取值在 Qwen3-ASR 官方模型卡中是**英文语言名**（`Chinese`、`English`、`Cantonese`、
  `Japanese`…），C++ 只是拼进 prompt；BiBi **不设置** language（保持自动检测）。v0.1 也建议不设，
  若要强制语言，用模型卡里的英文名（`zh→Chinese`，`en→English`，`yue→Cantonese`，…）。
- `max_total_len` 放大只用于 > 30 s 且输出被截断的场景；`max_new_tokens` 不建议超过 512（显存/复读）。

### 4.4 1.7B 兼容性（源码级确认，**未跑推理**）

- Qwen3 的「非居中 STFT」问题由 PR #3873（2026-08-31 合并）修复，进入 v1.13.8（2026-09-10 发布，
  本机 gitDate 完全一致）。1.13.8 **无需**再传任何开关。
- 1.7B 的 `decoder.int8.onnx` 是 **2.04 GB 单文件**（无 external data 分片），HF 单文件上传上限内，
  Node 下载流/zip 解压都按 32 位 zip64 字段解析即可（zip 内该文件未压缩 2,037,091,087 B < 4 GiB，标准 zip）。
- 未验证：1.7B 在 CPU 上的内存（估 5.5–7 GB）与 RTF；1.7B 对中文方言/歌词的处理优于 0.6B（官方模型卡）。

### 4.5 输出清理

C++ 已经把 `<asr_text>` 前的 scaffold（`language …`）按 token id 剥离，但为防模型退化/版本差异，
服务端仍应兜底：

```js
function sanitizeQwen3(text) {
  return text
    .replace(/<\|im_start\|>|<\|im_end\|>/g, '')
    .replace(/^\s*language\s+[^<]*<asr_text>/i, '') // 正常已剥离，兜底
    .replace(/<asr_text>/g, '')
    .trim()
}
```

### 4.6 推理策略

- VAD 静音切块 15–24 s；块间串行；拼接规则同 §1.5。
- 长音频风险最高：`maxTotalLen=512` 在 24 s 中文已接近上限，**必须切块**，不要直接喂 120 s。
- 复读/退化 guard 在 C++ 内（v1.13.8 已含），服务端仍建议：结果为空或长度 > 输入 10 倍时视为失败重试一次。

### 4.7 风险 / 未验证

- 1.7B 只有 BiBi zip 源（**中-高**）：文件哈希固定，但与官方转换脚本无关联；若加载失败，回退 0.6B。
- 社区 1.7B 仓库 decoder 哈希与 BiBi 不同（`c43c853f…`/external-data 布局）——**禁止混用**。
- 未验证：0.6B/1.7B 真实内存、RTF、language 提示有效性、hotwords 效果。

**置信度：0.6B 高；1.7B 中-高**（配置/文件确定，运行时未验证）。

---

## 5. Parakeet TDT（`bvi-local-parakeet`）

### 5.1 变体与**数据源分歧（重要）**

- 变体：`0.6b-v2-int8`（英语，661.3 MB）、`0.6b-v3-int8`（欧洲多语，670.6 MB，默认）。
- **BiBi zip 内容 ≠ HF 当前内容**：HF 仓库在 **2026-11-07** 被重新导出（两个仓库同日更新），
  encoder 均比 BiBi zip 大 98,013 字节，decoder/joiner/tokens 也不同；BiBi 的 zip 是旧版文件，
  旧版在 HF 历史里已不可得（最早 commit 即已是新文件）。逐项差异：

| 文件 | BiBi zip（sha256） | HF `2026-11-07`（sha256） | 字节差 |
|---|---|---|---|
| v2 encoder.int8.onnx | 652,184,296 / `a32b12d17bbbc309d0686fbbcc2987b5e9b8333a7da83fa6b089f0a2acd651ab` | 652,282,309 / `92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b` | +98,013 |
| v2 decoder.int8.onnx | 7,257,753 / `b6bb64963457237b900e496ee9994b59294526439fbcc1fecf705b31a15c6b4e` | 7,257,753 / `4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41` | 0 |
| v2 joiner.int8.onnx | 1,739,080 / `7946164367946e7f9f29a122407c3252b680dbae9a51343eb2488d057c3c43d2` | 1,739,080 / `77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428` | 0 |
| v2 tokens.txt | 9,384 / `ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d` | 9,384 / `ec182b70…`（**相同**） | 0 |
| v3 encoder.int8.onnx | 652,184,281 / `acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247` | 652,282,294 / `1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479` | +98,013 |
| v3 decoder.int8.onnx | 11,845,275 / `179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e` | 11,845,274 / `0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5` | −1 |
| v3 joiner.int8.onnx | 6,355,277 / `3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3` | 6,355,277 / `cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98` | 0 |
| v3 tokens.txt | 93,939 / `d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d` | 93,939 / `d5854467…`（**相同**） | 0 |

决策（建议）：**默认用 HF 固定 revision per-file**（与 BiBi zip 相比是官方 2026-11-07 新导出；
三类文件（encoder/decoder/joiner）来自同一导出批次，配套一致；tokens 与 BiBi 完全相同）。
BiBi zip 仅作为「一致性回退」：若 HF 版本在 1.13.8 上加载/解码异常，切换到 zip 源（sha256 表见附录 B.2）。
**禁止**跨源混用（会出现 encoder/decoder 不配套或 sha 校验失败）。

**`0.6b-v2-int8` 文件清单（HF 源）**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `tokens.txt` | 9,384 | `ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/tokens.txt |
| `encoder.int8.onnx` | 652,282,309 | `92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/encoder.int8.onnx |
| `decoder.int8.onnx` | 7,257,753 | `4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/decoder.int8.onnx |
| `joiner.int8.onnx` | 1,739,080 | `77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/joiner.int8.onnx |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 661,288,526 字节（661.3 MB）。

**`0.6b-v3-int8` 文件清单（HF 源）**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `tokens.txt` | 93,939 | `d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/tokens.txt |
| `encoder.int8.onnx` | 652,282,294 | `1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx |
| `decoder.int8.onnx` | 11,845,274 | `0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/decoder.int8.onnx |
| `joiner.int8.onnx` | 6,355,277 | `cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/joiner.int8.onnx |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 670,576,784 字节（670.6 MB）。

### 5.2 配置字面量（照抄）

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: {
      encoder: paths['encoder.int8.onnx'],
      decoder: paths['decoder.int8.onnx'],
      joiner:  paths['joiner.int8.onnx'],
    },
    tokens: paths['tokens.txt'],
    numThreads: 3,
    provider: 'cpu',
    modelType: 'nemo_transducer',   // ← 必须；否则按 transducer 默认分支加载
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
}
```

依据：`addon-non-streaming-asr.cc:15-…`（transducer 三元组）；`modelType` 由
`offline-model-config.cc`/`offline-transducer-model.cc` 读取，`nemo_transducer` 走 NeMo 反序列化分支。
错误 `modelType` 时 C++ 会打印 `Invalid model_type: … Trying to load the model to get its type` 并回退到
ONNX metadata（X-ASR 一节同理），但 Parakeet 的 metadata 不保证带 `nemo_transducer`，**显式写死**。

### 5.3 语言

- `0.6b-v2-int8`：英语（模型自带标点/大小写）。
- `0.6b-v3-int8`：欧洲 25 语言（bg/hr/cs/da/nl/en/et/fi/fr/de/el/hu/it/lv/lt/mt/pl/pt/ro/sk/sl/es/sv/ru/uk），
  自动语种识别；BiBi 不提供语言下拉。
- 建议 catalog：family `languages: ['auto']`，provider 忽略用户选择的 language（比假选项更诚实）；
  worker 不向模型传语言（NeMo transducer 无语言配置字段）。

### 5.4 推理策略

- **整段识别，不分块**（BiBi `ParakeetFileAsrEngine.kt:419-477`，无 chunk 逻辑）。
- 120 s 上限内一次 decode；内存/延迟随长度增长（实测未做）。
- 可选优化（v0.1 不做）：> 30 s 时按 VAD 静音切块再拼接。

### 5.5 风险 / 未验证

- 未验证：HF 2026-11-07 新导出与 `sherpa-onnx-node@1.13.8`（内置 ORT 1.28.2）的兼容性——这是本家族
  最大风险点（新导出的 opset/算子可能超出 1.28.2，未实际加载）。验证方法见 §12 的 smoke 流程。
- 未验证：整段 120 s 输入的内存峰值。
- `tokens.txt` 两源相同，可放心。

**置信度：配置高；文件中（双源分歧，二选一策略明确）；运行时未验证。**

---

## 6. GigaAM v3 俄语（`bvi-local-giga-am`）

### 6.1 变体与文件

- 变体：`giga-v3`（231.9 MB，默认且唯一）。
- 来源：HF `csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16` @
  `a6039be7cee829a9044a69ac0ebaf1c191217c97`，与 BiBi 完全一致（**高**）。
- 模型名里的 `punct` 表示**模型自带标点**（NeMo transducer + punctuation），无需外部标点模型。

**`giga-v3` 文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `tokens.txt` | 13,354 | `39abae20e692998290c574e606f11a9edef2902a1995463fcff63d1490cf22b7` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/tokens.txt |
| `encoder.int8.onnx` | 224,570,820 | `369f35a71bf288d3b8e0391fabd8dba5f2314088d440bca474056b7b4b6e66bf` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/encoder.int8.onnx |
| `decoder.onnx` | 4,600,132 | `38fc7475443ea2a26f63211ca350f73ac50fff824ab7a3876ee2bd610c53bbc4` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/decoder.onnx |
| `joiner.onnx` | 2,712,896 | `602ff7017a93311aad34df1437c8d7f49911353c13d6eae7a6ee7b041339465c` | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/joiner.onnx |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 231,897,202 字节（231.9 MB）。

### 6.2 配置字面量（照抄）

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: {
      encoder: paths['encoder.int8.onnx'],
      decoder: paths['decoder.onnx'],   // 注意：decoder/joiner 是 fp32 文件
      joiner:  paths['joiner.onnx'],
    },
    tokens: paths['tokens.txt'],
    numThreads: 3,
    provider: 'cpu',
    modelType: 'nemo_transducer',
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
}
```

### 6.3 语言与推理策略

- 语言：俄语（`auto` 等价于俄语；catalog 建议 `['auto','ru']`，provider 忽略具体值）。
- VAD 静音切块 15–24 s（BiBi `GigaAmFileAsrEngine.kt:66-120` 用 VAD 段）；块间拼接规则 §1.5。
- 模型自带标点，无需附录 A。

### 6.4 风险 / 未验证

- 未验证：内存（估 1.0–1.4 GB）、RTF、俄语标点质量。
- 非俄语输入会输出乱码/空串，provider 应在 UI 上明确「仅俄语」。

**置信度：高（配置/文件/源）；运行时未验证。**

---

## 7. FireRedASR2 CTC 中英（`bvi-local-firered-asr`）

### 7.1 变体与文件

- 变体：`ctc-int8`（775.9 MB，默认且唯一）。
- 来源：HF `csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25` @
  `423be1acfdc5d8aaa5a485fb6263fe4ea8570b06`，与 BiBi 完全一致（**高**）。
- 模型本身**不带标点**；BiBi 是唯一把可选标点模型接进引擎的家族（`FireRedAsrFileAsrEngine.kt:217-250`）。

**`ctc-int8` 文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `tokens.txt` | 79,172 | `1bc613de2112d257e61a349c3e72d1b1a9cf19c33d3ca954197ad2171e5ea07b` | https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/tokens.txt |
| `model.int8.onnx` | 775,861,420 | `ca3dbabd82170110cc0b343c2890866d449984bc9cd92b9a18371ff80a81bb99` | https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/model.int8.onnx |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 775,940,592 字节（775.9 MB）。

### 7.2 配置字面量（照抄）

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    fireRedAsrCtc: { model: paths['model.int8.onnx'] },
    tokens: paths['tokens.txt'],
    numThreads: 2,
    provider: 'cpu',
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
}
```

### 7.3 输出清理与 ITN

```js
function sanitizeFireRed(text) {
  return text
    .replace(/<sil>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}
```

- ITN：BiBi 默认 `useItn`（`Prefs.kt` fr 相关项默认 false，UI 可开）走规则版 `ChineseItn.normalize`。
  v0.1 建议**不做规则 ITN**（体积大、维护成本高），只做清理；在文档/UI 标记为限制。
- 标点：只有用户开启「标点」且标点模型已安装时才调用 `OfflinePunctuation.addPunct(text)`
  （将一段文本整体补标点；配置见附录 A）。

### 7.4 推理策略

- 整段识别（BiBi 的 progressive chunking 是可选优化）；v0.1：≤24 s 整段，>24 s VAD 切块拼接（§1.5）。
- 无标点时输出是连续小写/无标点中文，UI 展示需容忍。
- 与 SenseVoice 的重叠：同为中英短语音，性能/精度未对比（未验证）。

### 7.5 风险 / 未验证

- 未验证：内存（估 1.8–2.4 GB）、RTF、`<sil>` 之外的特殊 token（如 `[laughter]`）是否会出现。
- 标点模型为可选依赖，未安装时不要自动启用。

**置信度：高（配置/文件/源）；运行时未验证。**

---

## 8. X-ASR 480ms 流式中英（`bvi-local-x-asr`）

### 8.1 变体与文件

- 变体：`x-asr-480ms`（614.6 MB，默认且唯一；**fp32** 文件）。
- 来源：HF `GilgameshWind/X-ASR-zh-en` @ `689ff18c584d29910da37b6fe904db0c1489c9d1`，
  文件在 `deployment/models/chunk-480ms-model/` 下；sha256 与 BiBi zip 完全一致（**高**）。
- 官方 `asr-models` 另有 int8 版（134 MB，tokens 不同、无需 fp32 encoder），但我们**不采用**：
  tokens 不同 → 哈希/行为与 BiBi 不一致，且官方 tarball 是 bz2（Node 无解码器）。
  如需省体积，可作为后续变体（未验证）。

**`x-asr-480ms` 文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `tokens.txt` | 58,806 | `b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c` | https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/tokens.txt |
| `encoder-480ms.onnx` | 592,968,361 | `0c3454033d249081df124ddcd7adaf3deca07d0b999b26f2ee5d2475d37abc74` | https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/encoder-480ms.onnx |
| `decoder-480ms.onnx` | 11,309,084 | `3658368d274a5d5fd39a7ac20c46bed0ad9cfea1f0feddef30d5d89797c1f499` | https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/decoder-480ms.onnx |
| `joiner-480ms.onnx` | 10,260,467 | `03781c98165a2385024c9cecdd2b6b13310d81db23a62c7da420782c2915cf81` | https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/joiner-480ms.onnx |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 614,596,718 字节（614.6 MB）。

### 8.2 配置字面量（照抄）

```js
{
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: {
      encoder: paths['encoder-480ms.onnx'],
      decoder: paths['decoder-480ms.onnx'],
      joiner:  paths['joiner-480ms.onnx'],
    },
    tokens: paths['tokens.txt'],
    numThreads: 2,
    provider: 'cpu',
    modelType: 'zipformer2',     // X-ASR encoder metadata 为 zipformer2；显式写死
    debug: 0,
  },
  decodingMethod: 'greedy_search',
  maxActivePaths: 4,
  enableEndpoint: false,         // 我们自己做收尾
  rule1MinTrailingSilence: 2.4,
  rule2MinTrailingSilence: 1.2,
  rule3MinUtteranceLength: 20,
}
```

`runtime.kind: 'online'`。字段依据：`online-recognizer.h:94-113`；
transducer 三元组 + `tokens` 与离线同名（`online-model-config.cc`）。
`modelType` 为空时 C++ 会打印 `Invalid model_type: '' ...` 并从 ONNX metadata 读取；
X-ASR 的 encoder 带 `zipformer2` metadata，但显式写死可避免多一次加载尝试。

### 8.3 喂流协议（BiBi `XAsrStreamSession.kt` / `XAsrStreamAsrEngine.kt:506,682`）

```text
帧长：FRAME_MS = 200ms（3200 samples @16kHz）
LIVE_DECODE_MAX_LOOPS = 8      // 每次 acceptWaveform 后最多 decode 8 次，防止卡死
MAX_PREBUFFER_BYTES = 384*1024 // 预缓冲上限
```

- 会话开始：`stream = recognizer.createStream()`。
- 每 200 ms：`stream.acceptWaveform({samples: frame, sampleRate: 16000})`，
  `while (recognizer.isReady(stream) && n++ < 8) recognizer.decode(stream)`。
- 实时 partial：`recognizer.getResult(stream)`（v0.1 不做 partial，见下）。
- 收尾（**关键，必须照做**）：

```js
// 1) drain 现场数据
let loops = 0
while (recognizer.isReady(stream) && loops++ < 512) recognizer.decode(stream)

// 2) 补尾静音：TAIL_PAD_CHUNKS = 2 × MODEL_CHUNK_MS=480ms 的 0 样本
const padSamples = Math.round(0.480 * 16000)        // 7680
for (let i = 0; i < 2; i++) {
  stream.acceptWaveform({ samples: new Float32Array(padSamples), sampleRate: 16000 })
  loops = 0
  while (recognizer.isReady(stream) && loops++ < 512) recognizer.decode(stream)
}

// 3) 结束输入 + 最终 drain
stream.inputFinished()
loops = 0
while (recognizer.isReady(stream) && loops++ < 512) recognizer.decode(stream)

const text = sanitizeXAsr(recognizer.getResult(stream).text)
```

- `inputFinished()` 是 **OnlineStream** 的方法（`streaming-asr.js:53`），不是 recognizer。
- 不补静音直接 `inputFinished()` 会丢最后一两个字（BiBi 的 2×480 ms 补尾就是为此）。

### 8.4 输出清理

```js
function sanitizeXAsr(text) {
  // 中文之间不留空格；中英/数字之间保留一个空格；去掉首尾空白
  return text
    .replace(/\s+/g, ' ')
    .replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1')
    .trim()
}
```

BiBi 的 `formatXAsrText` 还处理标点附近空格；规则版 ITN 可选（v0.1 不做）。

### 8.5 推理策略说明

- 我们不做实时 partial（ARCHITECTURE.md v0.1 非目标），但仍按 200 ms 帧喂流：**流式解码在整段结束时
  一次性拿到全文**，内存/延迟与长度线性。
- 120 s 上限内总帧数 600，每帧 decode 循环上限 8/512 是防死循环的保险。
- 不需要 VAD；`enableEndpoint:false` 避免中途误切。

### 8.6 风险 / 未验证

- 未验证：fp32 encoder 的 CPU 内存峰值（估 1.6–2.2 GB）与 120 s 音频的延迟（估 5–20 s）。
- 未验证：`modelType:'zipformer2'` 显式值与 metadata 是否完全一致（源码显示可为空走 metadata，
  两方案都可行；写死 + 冒烟测试是最稳的组合）。
- int8 官方变体未接入（tokens 不同，见 §8.1）。

**置信度：高（配置/文件/源/收尾协议）；运行时未验证。**

---

## 9. 附录 A：标点模型（可选，仅 FireRed 接入）

BiBi 的结论（`SherpaPunctuationManager.kt:13-20`）：标点能力只做封装，**不在任意 ASR 引擎自动接入**；
唯一显式接入的是 FireRed（`FireRedAsrFileAsrEngine.kt:217-250`，识别完调用 `addPunct`）。
v0.1 建议：标点作为全局可选设置，默认关闭；仅 FireRed 生效；其余家族保持模型原生输出。

### 9.1 两个可选源

| 源 | 文件 | 字节 | sha256 | 说明 |
|---|---|---|---|---|
| BiBi zip（int8，推荐） | `sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8.zip` | 62,029,226 | `3b5e433908e8a9837ceb6a86d3f8d2454d4ea149531d2c92c90a2b92a87f427d` | 归档；解压出 `model.int8.onnx` + `tokens.json` |
| HF（fp32，per-file） | `csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12` @ `432aeba669265e7aeb06b9359753419683b38597` | 294,372,519 + 4,207,480 | `e93593a6…` / `c960ab87…` | 无 int8 官方 HF 仓库 |

**`punct-int8`（BiBi zip 源）文件清单**

> 本变体无逐文件官方源，使用 §10.2 的 GitHub release 归档（`sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8.zip`，62,029,226 字节，sha256 `3b5e433908e8a9837ceb6a86d3f8d2454d4ea149531d2c92c90a2b92a87f427d`）。解压后按下列清单逐文件校验（文件名/字节数/sha256 必须完全一致）。

| 文件（变体目录内相对路径） | 字节 | sha256 | 归档内路径（解压后映射） |
|---|---|---|---|
| `model.int8.onnx` | 75,519,198 | `65a3fb9f5ad7bfb96bf69e0dc4481df97f6ee60513c1d94ce981ba6effd524b1` | 归档根目录下 `model.int8.onnx` |
| `tokens.json` | 4,207,480 | `c960ab87bccea4aa15cf49a59f71973c2c330b46668048cd8da253749ec71ee3` | 归档根目录下 `tokens.json` |

> 合计 79,726,678 字节（79.7 MB）；归档 62,029,226 字节（62.0 MB）。

**`punct-fp32`（HF 源）文件清单**

| 文件（变体目录内相对路径） | 字节 | sha256 | 精确 URL（固定 revision） |
|---|---|---|---|
| `model.onnx` | 294,372,519 | `e93593a6dbd69a07f8734ef269dbe861a379755f8d1c8354719432116f2c44bd` | https://huggingface.co/csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12/resolve/432aeba669265e7aeb06b9359753419683b38597/model.onnx |
| `tokens.json` | 4,207,480 | `c960ab87bccea4aa15cf49a59f71973c2c330b46668048cd8da253749ec71ee3` | https://huggingface.co/csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12/resolve/432aeba669265e7aeb06b9359753419683b38597/tokens.json |

> 镜像规则：把 URL 前缀 `https://huggingface.co/` 换成 `https://hf-mirror.com/` 即得 `mirrorURL`（2026-12-06 在 `hf-mirror.com` 实测 HEAD/GET 全部 200）。合计 298,579,999 字节（298.6 MB）。

### 9.2 配置字面量

```js
const punctuation = new OfflinePunctuation({
  model: {
    ctTransformer: paths['model.int8.onnx'],
    numThreads: 1,        // C++ 默认 1；BiBi 也固定 1
    provider: 'cpu',
    debug: 0,
  },
})
const punctuated = punctuation.addPunct(text)   // 整段文本 → 带标点文本
```

依据：`offline-punctuation-model-config.h:12-30`（字段 `ct_transformer`/`num_threads`/`debug`/`provider`）、
`addon-offline-punctuation.cc:22,71`。

### 9.3 未验证

- `tokens.json` 是否**必需**：C++ `OfflinePunctuationModelConfig` 只有 `ct_transformer` 一个路径字段，
  源码未见读取 `tokens.json`；BiBi 仍下载并校验它。v0.1 建议随归档一起安装（不读也不碍事），标记「未验证」。
- 中文标点效果、与 FireRed 原文的拼接质量未验证。
- 官方 GitHub `punctuation-models` release 的 int8 tar.bz2（64,717,756 B，sha256
  `c0d5aa5f8eeb686032345e180bedf39319dc2e0556781c6264bcadba8328a6e1`）只能人工排障用（bz2）。

---

## 10. 附录 B：下载源矩阵与归档

### 10.1 HuggingFace 固定 revision（主源）

| HuggingFace 仓库 | 固定 revision | 仓库更新日 | 使用它的变体 | 与 BiBi 文件是否一致 |
|---|---|---|---|---|
| `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` | 2365baeacb507f821a0c8120fcee3d484dba7a07 | 2024-07-18 | sensevoice small-int8 / small-full | 逐文件 sha256 与 BiBi 完全一致 |
| `csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30` | 6f16bd378457e13f36ccf3910df9017f96c346fb | 2026-01-13 | funasr nano-int8 | 逐文件 sha256 与 BiBi 完全一致 |
| `csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25` | 68818b2313fe77bd06f6a7c5068ff3ef59d02b8a | 2026-04-07 | qwen3 qwen3-0.6b-int8 | 逐文件 sha256 与 BiBi 完全一致 |
| `csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25` | 423be1acfdc5d8aaa5a485fb6263fe4ea8570b06 | 2026-02-26 | firered ctc-int8 | 逐文件 sha256 与 BiBi 完全一致 |
| `csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16` | a6039be7cee829a9044a69ac0ebaf1c191217c97 | 2025-12-16 | giga giga-v3 | 逐文件 sha256 与 BiBi 完全一致 |
| `GilgameshWind/X-ASR-zh-en` | 689ff18c584d29910da37b6fe904db0c1489c9d1 | 2026-07-29 | xasr x-asr-480ms | 文件在 `deployment/models/chunk-480ms-model/` 下；sha256 与 BiBi 一致 |
| `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` | 84b478d541cdbf0c296a7ab5f1e20a6f8f998114 | 2026-11-07 | parakeet 0.6b-v2-int8 | ⚠ 与 BiBi zip 内容不同（见 §5） |
| `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` | ed5d745623472f97cfc2e6c2916ee248798fc5a8 | 2026-11-07 | parakeet 0.6b-v3-int8 | ⚠ 与 BiBi zip 内容不同（见 §5） |
| `csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12` | 432aeba669265e7aeb06b9359753419683b38597 | 2024-04-12 | punct-fp32（仅 fp32） | int8 无官方 HF 仓库 |

> revision 全部为 40 位 commit：`/resolve/<revision>/<path>` 是内容寻址的稳定 URL（不受 main 分支更新影响）。仓库更新日来自 HF 元数据 `lastModified`（2026-12-06 抓取）。

### 10.2 BiBi `models` release 归档（3 个变体的唯一源 + 其它变体的回退源）

| 变体 | 归档文件名 | 字节 | sha256（GitHub asset digest） | 上传时间 |
|---|---|---|---|---|
| sensevoice small-int8 | `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.zip` | 160,309,491 | `1076e5a7db512f5c40c3103da4e6c9a14bd04be535c65a603fddccafc8e48cdc` | 2025-11-13 |
| sensevoice small-full | `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.zip` | 867,665,971 | `477827461defcea4902eeed25f28675276c3c3abb99f89e9017992081191f5ec` | 2025-12-18 |
| funasr nano-int8 | `sherpa-onnx-funasr-nano-int8-2025-12-30.zip` | 724,794,595 | `dd26081286b0f39b65c9daafe5166e4d2080e57bba07b99c01e0040a25edd8a0` | 2026-01-18 |
| funasr mlt-int8 | `sherpa-onnx-funasr-mlt-nano-int8-2026-03-21.zip` | 757,411,929 | `2e162c110b3fbf74cd68c015b5fe7e094b1161a43bc90ae1ded34792e42eff41` | 2026-03-22 |
| qwen3-0.6b-int8 | `sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.zip` | 844,771,183 | `2700d6d4054a89b71c71345c06e3591e79a8b73dabddcdda8467146617542997` | 2026-04-25 |
| qwen3-1.7b-int8 | `sherpa-onnx-qwen3-asr-1.7B-int8-2026-08-04.zip` | 2,065,065,691 | `785d5fbed4c1aeb4d68b9ba6fc43564f4887aef21acb7b5482e23d37dbb3af1a` | 2026-08-04 |
| parakeet 0.6b-v2-int8 | `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.zip` | 473,097,123 | `6987f2dddedcdb3be56ebc967b75f95765237a1d3dfdd987062a3c5f22b8eb47` | 2026-04-25 |
| parakeet 0.6b-v3-int8 | `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip` | 478,125,555 | `0c71fb7cc436610117361e5e34c7a6eb7294eb01c6e8713351e8c72c6f4a527f` | 2026-04-25 |
| gigaam giga-v3 | `sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16.zip` | 165,941,253 | `2f580ccb67b265d2b1b76b334ca3a5117ad8f854a5751cab62b79bfa5fb956ed` | 2026-10-29 |
| firered ctc-int8 | `sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25.zip` | 520,017,472 | `03575edd69c116f0e0fbdf114988248e7bf0d104f256312a7b3948f9c4ed3706` | 2026-03-07 |
| x-asr x-asr-480ms | `sherpa-onnx-streaming-x-asr-480ms-zh-en.zip` | 554,376,422 | `56b5be59a57aa7893b98040690c87238f026cb1c9cd58db98547be9ecd43ee87` | 2026-06-04 |
| punct punct-int8 | `sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8.zip` | 62,029,226 | `3b5e433908e8a9837ceb6a86d3f8d2454d4ea149531d2c92c90a2b92a87f427d` | 2025-12-18 |

> 基础 URL：`https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/`（tag `models`；GitHub release 资产**可被替换**，因此下载后必须用上面的 sha256 校验，失败即中止）。2026-12-06 逐个 HEAD 均返回 200。

**三个「仅归档」变体的归档布局（已解析 zip 中央目录，逐项核对文件名/未压缩大小）**：

#### MLT 变体（funasr mlt-int8）

- 下载 URL：`https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-funasr-mlt-nano-int8-2026-03-21.zip`
- 字节：757,411,929；sha256：`2e162c110b3fbf74cd68c015b5fe7e094b1161a43bc90ae1ded34792e42eff41`
- 归档内根目录：`sherpa-onnx-funasr-nano-int8-2025-12-30/`

| 归档内文件 | 未压缩字节 | 映射到变体目录 |
|---|---|---|
| `sherpa-onnx-funasr-nano-int8-2025-12-30/embedding.int8.onnx` | 155,583,106 | `embedding.int8.onnx` |
| `sherpa-onnx-funasr-nano-int8-2025-12-30/encoder_adaptor.int8.onnx` | 237,792,749 | `encoder_adaptor.int8.onnx` |
| `sherpa-onnx-funasr-nano-int8-2025-12-30/llm.int8.onnx` | 600,356,593 | `llm.int8.onnx` |
| `sherpa-onnx-funasr-nano-int8-2025-12-30/Qwen3-0.6B/merges.txt` | 1,671,853 | `Qwen3-0.6B/merges.txt` |
| `sherpa-onnx-funasr-nano-int8-2025-12-30/Qwen3-0.6B/tokenizer.json` | 11,422,654 | `Qwen3-0.6B/tokenizer.json` |
| `sherpa-onnx-funasr-nano-int8-2025-12-30/Qwen3-0.6B/vocab.json` | 2,776,833 | `Qwen3-0.6B/vocab.json` |
| `sherpa-onnx-funasr-nano-int8-2025-12-30/README.md` | 553 | 忽略 |

> 注意：归档内根目录名沿用了 **nano** 的名字（BiBi 用 MLT 权重替换 nano 目录后重新打包），**不要**用目录名判断变体；按文件相对路径映射即可。

#### 1.7B 变体（qwen3 qwen3-1.7b-int8）

- 下载 URL：`https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-qwen3-asr-1.7B-int8-2026-08-04.zip`
- 字节：2,065,065,691；sha256：`785d5fbed4c1aeb4d68b9ba6fc43564f4887aef21acb7b5482e23d37dbb3af1a`
- 归档内根目录：`sherpa-onnx-qwen3-asr-1.7B-int8/`

| 归档内文件 | 未压缩字节 | 映射到变体目录 |
|---|---|---|
| `sherpa-onnx-qwen3-asr-1.7B-int8/conv_frontend.onnx` | 48,080,441 | `conv_frontend.onnx` |
| `sherpa-onnx-qwen3-asr-1.7B-int8/encoder.int8.onnx` | 314,222,162 | `encoder.int8.onnx` |
| `sherpa-onnx-qwen3-asr-1.7B-int8/decoder.int8.onnx` | 2,037,091,087 | `decoder.int8.onnx` |
| `sherpa-onnx-qwen3-asr-1.7B-int8/tokenizer/merges.txt` | 1,671,853 | `tokenizer/merges.txt` |
| `sherpa-onnx-qwen3-asr-1.7B-int8/tokenizer/tokenizer_config.json` | 12,487 | `tokenizer/tokenizer_config.json` |
| `sherpa-onnx-qwen3-asr-1.7B-int8/tokenizer/vocab.json` | 2,776,833 | `tokenizer/vocab.json` |
| `sherpa-onnx-qwen3-asr-1.7B-int8/test_wavs/*.wav` | 0（目录项） | 忽略 |
| `__MACOSX/*、*.DS_Store` | 0（目录项） | 忽略 |

> 归档里含 `__MACOSX/` 与 `.DS_Store` 垃圾项（macOS 打包），提取时只接受白名单文件。

#### 标点（punct punct-int8）

- 下载 URL：`https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8.zip`
- 字节：62,029,226；sha256：`3b5e433908e8a9837ceb6a86d3f8d2454d4ea149531d2c92c90a2b92a87f427d`
- 归档内根目录：`sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/`

| 归档内文件 | 未压缩字节 | 映射到变体目录 |
|---|---|---|
| `sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/model.int8.onnx` | 75,519,198 | `model.int8.onnx` |
| `sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/tokens.json` | 4,207,480 | `tokens.json` |
| `sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/config.yaml` | 810 | 忽略 |
| `sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/README.md` | 1,487 | 忽略 |

实现要点：
- 归档解压必须**流式**（zip 内单个成员可达 2 GB）；Node 用 `zlib.inflateRaw` 逐块写 `.part`，
  完成后 `rename`；不要整包进内存。
- 统一 `stripPrefix: true`：去掉第一层目录（无论它叫什么），按**相对路径**映射白名单文件；
  `__MACOSX/`、`.DS_Store`、`README.md`、`config.yaml`、`test_wavs/` 一律忽略。
- 白名单 + sha256 双重校验：zip 中央目录的 CRC32 已在本文核对过 tokenizer/tokens（见 §3.1/§4.1），
  但 CRC32 不能替代 sha256；解压后逐文件 sha256 不符 → 硬失败。

### 10.3 官方 `asr-models` tar.bz2（仅人工排障，不进程序）

| 变体 | 官方 tar.bz2 文件名 | 字节 | sha256 |
|---|---|---|---|
| sensevoice small-int8 | `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2` | 163,002,883 | `7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e` |
| funasr nano-int8 | `sherpa-onnx-funasr-nano-int8-2025-12-30.tar.bz2` | 841,730,611 | `eb43d7ccc2e86b243f6a03b7df361033dda66db9523d1a92bf6aca2b50c9476b` |
| qwen3-0.6b-int8 | `sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2` | 878,702,423 | `393f8a14e2f5fb96746aaab342997a40641001fbd5bf9592a080a8329178ee96` |
| parakeet 0.6b-v2-int8 | `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2` | 482,440,461 | `6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714` |
| parakeet 0.6b-v3-int8 | `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2` | 487,211,443 | `1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9` |
| gigaam giga-v3 | `sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16.tar.bz2` | 170,197,019 | `f9620a0099019c6afcee26525ef9ed3297fa50dd5691c1902af0c948fc1a470b` |
| firered ctc-int8 | `sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25.tar.bz2` | 520,516,278 | `1da8b737ecc5e29f36759a4460c754863e7c919a4ba325aea187331fbfc83274` |
| xasr x-asr-480ms（fp32） | `sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-2026-06-05.tar.bz2` | 580,327,938 | `ea779d1e52f30312a35e799629049fb5380bf6078b8886c6653250dea7fe09dd` |
| xasr x-asr-480ms（int8，tokens 不同） | `sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-int8-2026-06-05.tar.bz2` | 134,369,642 | `14919f03b74d9001fc8f2689c2ab1ea42c436db269e8c809144492f41612bfff` |

> 基础 URL：`https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/`。Node 没有内置 bzip2 解码器，**不建议**作为程序内主源；只在文档/人工排障时作为内容对照（同一组文件的不同分发格式）。

### 10.4 共享 VAD 资产

见 §1.4（1,807,522 B / `a35ebf52…`）。建议目录：`<dataRoot>/_shared/silero_vad.onnx`，
下载/校验逻辑与模型文件共用。

### 10.5 磁盘 / 内存 / 耗时估算（`setupEstimate` 建议值）

| 家族 | 全部变体下载合计 | 推荐磁盘（含 500 MB 余量） | 内存估算（默认变体） | 首次使用耗时估算（下载+解压+装载） |
|---|---|---|---|---|
| sensevoice | 1177.5 MB | 1.6 GB | 0.9–1.3 GB | 0.9–5.2 min |
| funasr | 2019.2 MB | 2.4 GB | 3.0–4.0 GB | 1.4–7.9 min |
| qwen3 | 3390.9 MB | 3.7 GB | 3.0–4.0 GB | 2.1–12.3 min |
| parakeet | 1331.9 MB | 1.8 GB | 1.5–2.0 GB | 1.0–5.7 min |
| giga | 231.9 MB | 0.7 GB | 1.0–1.4 GB | 0.4–2.2 min |
| firered | 775.9 MB | 1.2 GB | 1.8–2.4 GB | 0.7–4.0 min |
| xasr | 614.6 MB | 1.1 GB | 1.6–2.2 GB | 0.6–3.5 min |
| 标点（附录 A） | 378.3 MB | 0.9 GB | 0.3–0.5 GB | 0.5–2.7 min |

计算口径（**估算，未验证**）：
- 磁盘 = 家族全部变体文件字节和 + 500 MB（zip 解压临时 + 下载 `.part` 余量）。
- 内存 = 权重 + ORT arena + 推理激活的粗估；BiBi 的厂商建议值（如 funasr「约 690 MB · 建议 8GB+」）
  只作下限参考，**不可直接当 expectedMemoryBytes**（它写的是压缩包大小）。
- 耗时 = 下载（30 MB/s 最好 / 5 MB/s 最差）+ 解压 + 首次装载；实际值需 smoke 实测。
- `minimumMinutes/maximumMinutes` 建议在 UI 文案里写成「约 X–Y 分钟（取决于网速）」。

---

## 11. 附录 C：推荐实现结构（`packages/local`）

### 11.1 模块划分（按变化原因，不按执行顺序）

```text
packages/local/lib/
  catalog/local.js        # 纯数据 + configure(paths) 纯函数；不 require 原生库
  provision/download.js   # HF/tar 通用下载：源回退、HEAD 探测、.part、sha256、原子 rename、进度
  provision/archive.js    # zip 流式解压（node:zlib），白名单 + 逐文件校验
  provision/install.js    # 变体安装状态机：unprepared→downloading→checking→verifying→ready/failed
  worker/entry.js         # 子进程入口：读 argv JSON，构造 recognizer，loopback HTTP
  worker/adapters.js      # 每家族：configure + decode（含 VAD/分段/文本清理）
  worker/runtime.js       # 进程管理：spawn、就绪、超时、空闲回收、崩溃重启、并发=1 队列
  provider.js             # 官方 provider 对象：info/preparation/transcribe；7 个家族共用工厂
  index.js                # apply(ctx)：ctx.effect 注册 7 个 provider，dispose 时 kill worker
```

- `catalog/local.js` 数据**可直接由附录 F 的 JSON 生成**（`export const LOCAL_MODELS = [...]`）。
  注意 `docs/CONTRACTS.md` 里 `core` 的 `export { LOCAL_MODELS }` 与「catalog/local.js 由 packages/local 拥有」
  两处存在轻微冲突：实现时保持**单一来源**（建议数据留 `packages/local`，core 那行 re-export 删除或改为
  从 local 注入），不要两边各存一份。
- `runtime.configure(paths)` 必须纯函数：worker 启动时调用一次生成配置；**禁止**在 configure 里读文件/下载。
- worker 里**一个家族一个 worker**（一个 recognizer），变体切换 = 关旧 worker 起新 worker；
  `preparation.prepare()` 在 worker 就绪后才进入 `ready`。

### 11.2 provider 对象（对齐官方 seam）

```js
const provider = {
  info: {
    id: model.id,                       // 'bvi-local-sensevoice'
    name: model.name.zh,                // 官方 seam 的 name 是字符串（zh 显示名）
    location: 'host-local',
    languages: model.languages,
    setupEstimate: model.setupEstimate,
    downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
  },
  preparation: {
    snapshot() { /* { phase, variant, progress, bytes, error? }；phase 用官方词表 */ },
    subscribe(listener) { /* 返回 unsubscribe */ },
    async prepare({ variant, signal } = {}) { /* 安装+校验+起 worker；幂等 */ },
    cancel() { /* 中止下载/装载 */ },
  },
  async transcribe({ audio, language }, signal) {
    // audio = 规范 WAV Uint8Array；language = 服务层语言码
    return await workerClient.transcribe({ wav: audio, language, signal })
    // 返回 { text, audioSeconds, inferenceSeconds }
  },
}
ctx.speechToText.register(provider)
```

`preparation` 的 phase 词表以 `docs/ARCHITECTURE.md` §3.4 为准：
`unprepared | downloading | checking | loading | ready | standby | failed`（v0.1 不用 `standby`，用 `ready` + idle 回收）。

### 11.3 worker 协议

```js
// Host → Worker（HTTP，127.0.0.1，Bearer token）
POST /transcribe?language=auto
content-type: application/octet-stream
body: 规范 WAV 字节（16 kHz/mono/PCM16/44 字节头）
// 200 → { "text": "...", "audioSeconds": 3.2, "inferenceSeconds": 0.9 }
// 400 { "code": "invalid-input", "error": "..." } / 413 / 500

// 启动握手（stdout 单行）
{"port": 34567}
```

- 并发：worker 内 `Queue` 串行（一次只 decode 一个），Host 侧 `maxPending=4`。
- 超时：`prepareTimeoutMs`（默认 1 h，下载大模型）、`inferenceTimeoutMs`（默认 120 s）。
- 空闲：`idleTimeoutMs`（默认 5 min，可设 0 = 保活；对齐 BiBi 的 `keepAliveMinutes=-1`）。
- 语言映射在 worker 内按家族做（FunASR → 中文词、Qwen→英文名或不传、SenseVoice→校验码）。

### 11.4 测试策略（不依赖原生库）

- **纯单元测试（CI 可跑）**：`catalog/local.js` 数据形状（每个变体文件 bytes/sha256 合法、URL 固定 revision、
  `runtime.kind` 正确、setupEstimate 字段齐全）；`configure(paths)` 输出与本文 §2.2–§8.2 字面量逐字段相等；
  download 的源选择/回退/`.part` 命名/校验失败行为（用本地 `node:http` 假服务器 + 小文件）；
  zip 解压（用构造的小 zip fixture，含 `__MACOSX` 垃圾项 + 前缀目录）；文本清理函数。
- **CI smoke（workflow_dispatch，人工触发，不进默认 CI）**：下载最小的 SenseVoice int8（239 MB），
  worker 装载 + 一段 3 s 测试音频，断言文本非空；其余 6 家族各跑一次（全量约 9.9 GB，按需矩阵）。
  这是本文所有「未验证」项的验收手段（§12）。
- 本仓库规则：不做本地 build/test/e2e，全部走 GitHub Actions。

### 11.5 实施顺序建议（依赖关系）

1. `catalog/local.js` 数据 + 纯函数 configure（无原生依赖）→ 可单测。
2. download/archive/install（假服务器测试）+ 真实一次 HF HEAD 探测日志。
3. worker/entry + 单家族（SenseVoice）→ 本地**人工**冒烟（开发机，非 CI）或直接 CI smoke。
4. 其余 6 家族 adapter（按 §2–§8 配置字面量逐个接入）。
5. provider/index 接入 `ctx.speechToText`，与 service 的 `/state` + `local[].install` 对接。
6. 标点（附录 A）最后做，默认关闭。

---

## 12. 附录 D：风险与「未验证」清单（含最小验证方法）

| # | 项目 | 状态 | 风险 | 最小验证方法 |
|---|---|---|---|---|
| 1 | Parakeet HF `2026-11-07` 新导出在 ORT 1.28.2 上可用 | **未验证** | 新 opset/算子不兼容 → 加载报错 | CI smoke：下载 v3 HF 版 → `node worker` 装载 + 1 段 5 s 英文 → 断言文本非空；失败则切 BiBi zip 源 |
| 2 | Qwen3-1.7B 在 1.13.8 下可推理 | **未验证**（源码级确认） | 加载失败/输出退化 | smoke：1.7B 中文 5 s 音频，断言非空且无重复；对比 0.6B 输出 |
| 3 | 全部 7 家的真实 RTF / 冷启动 / 内存峰值 | **未验证** | 体验差/内存超限 | smoke 里记录 `performance.now()` 与 `process.memoryUsage().rss`（worker 内上报） |
| 4 | FunASR language 中文 prompt 的实际收益 | **未验证** | 选语言反而变差 | A/B：同一段中文，`language:''` vs `'中文'`，比较 CER/肉眼 |
| 5 | MLT 31 语言 prompt 效果 | **未验证** | 小语种乱码 | 每种语言一条测试音频（可用官方 `test_wavs`） |
| 6 | Qwen3 `setOption('language', ...)` 英文名有效性 | **未验证** | 强制语言无效/报错 | smoke：`zh→'Chinese'`，比较输出；无效则保持不传 |
| 7 | 标点 `tokens.json` 是否必需 | **未验证** | 缺文件报错或白装 | 删掉 `tokens.json` 单独加载 `OfflinePunctuation` 看是否成功 |
| 8 | X-ASR `modelType:'zipformer2'` 与 metadata 一致性 | **未验证** | 加载分支异常 | 分别用显式值与空值各跑一次 smoke，比较结果 |
| 9 | X-ASR 120 s 长音频延迟/内存 | **未验证** | 超时 | smoke：120 s 静音+语音混音，记录耗时与 RSS |
| 10 | SenseVoice/FunASR/Qwen3 24 s 分段边界质量 | **未验证** | 切词 | smoke：30 s 连续中文，比较整段（若可行）与分段拼接 |
| 11 | FireRed 无标点输出的 UX 接受度 | 已知限制 | 用户觉得差 | 产品决策：v0.1 文档明示或默认开标点（有标点模型时） |
| 12 | 规则版 ChineseItn 不移植 | 已知限制 | 数字/日期格式不理想 | 后续单独 issue；v0.1 文档标注 |
| 13 | BiBi release 资产可被替换 | 已知风险 | 下载内容变化 | 每次下载 sha256 校验，失败即停（fail-closed），提示换源/重试 |
| 14 | 官方 HF 直连 TLS 在本机被阻断 | 环境事实 | 开发期无法直连 HF | 使用 `https://hf-mirror.com`（2026-12-06 实测可用）；程序内多源回退 |
| 15 | `tokens:''` 被误改成 tokens.txt 路径 | 已知坑 | Validate 失败 | 单测断言 configure 输出 `tokens === ''`（FunASR/Qwen3） |
| 16 | 1.7B decoder 2.04 GB 单文件下载/解压 | 已知风险 | 磁盘/内存临时峰值 | 预留 500 MB+ 余量；流式解压；失败重试 |
| 17 | 标点模型与 FireRed ITN 的顺序 | 未验证 | 标点位置错 | 先 ITN 后标点（BiBi 顺序），smoke 对比 |

---

## 13. 附录 E：关键源码位置索引

### 13.1 BiBi-Keyboard（commit `d149cb5`）

| 事实 | 位置 |
|---|---|
| 7 家族逐文件 bytes/sha256 | `app/src/main/java/com/brycewg/asrkb/asr/LocalModelIntegrity.kt:115`(SenseVoice)、`:133`(FunASR)、`:171`(Qwen3)、`:240`(Parakeet)、`:251`(GigaAM)、`:258`(FireRed)、`:263`(X-ASR)、`:270`(标点) |
| 变体 id + zip URL | `app/src/main/java/com/brycewg/asrkb/ui/settings/compose/screens/AsrLocalModelSpecs.kt:60-350`（SenseVoice `:78-80`、FunASR `:123-125`、Qwen3 `:167-169`、Parakeet `:206-208`、GigaAM `:241`、FireRed `:275`、X-ASR `:309`、标点 `:343`） |
| 安装/校验/目录布局 | `app/src/main/java/com/brycewg/asrkb/ui/settings/asr/ModelDownloadService.kt`（1641 行） |
| SenseVoice 配置 | `app/src/main/java/com/brycewg/asrkb/asr/SenseVoiceFileAsrEngine.kt:586-631`（`buildSenseVoiceConfig`/`buildRecognizerConfig`） |
| FunASR 配置/prompt | `FunAsrNanoFileAsrEngine.kt:384-469`；默认 `userPrompt` 见 `:622` 附近 |
| Qwen3 配置 | `Qwen3AsrFileAsrEngine.kt:385-455`（含 `maxTotalLen/maxNewTokens`） |
| Parakeet 配置 | `ParakeetFileAsrEngine.kt:419-477` |
| FireRed 配置/ITN/标点 | `FireRedAsrFileAsrEngine.kt:605-679`（配置）、`:217-250`（ITN+标点收尾）、`:498-505`（sanitize） |
| GigaAM VAD 分段 | `GigaAmFileAsrEngine.kt:66-120` |
| X-ASR 在线配置 | `XAsrStreamAsrEngine.kt:856-940`（`buildRecognizerConfig`）、`:506`/`:682`（`inputFinished`） |
| X-ASR 会话收尾协议 | `XAsrStreamSession.kt`（补尾 2×480 ms、`inputFinished`、drain 上限 512） |
| 分段常量与拼接 | `NonStreamingProgressiveChunking.kt`、`LocalOfflinePcmChunking.kt` |
| 标点封装（不自动接入） | `SherpaPunctuationManager.kt:13-20`（注释）、`:26-32`（文件）、`:448` 行总量 |
| 默认线程/保活/变体 | `store/Prefs.kt:1803-1964`（各 `*NumThreads`/`*ModelVariant`/`*KeepAliveMinutes`） |
| 语言下拉 | `ui/settings/asr/AsrLocalVendorConfigs.kt`（SenseVoice 6 项、FunASR 通用/MLT 语言列表） |

### 13.2 sherpa-onnx v1.13.8（C++，决定行为的部分）

| 事实 | 位置 |
|---|---|
| 离线配置字段映射（transducer/FireRed/FunASR/Qwen3/SenseVoice） | `sherpa-onnx/csrc/` 对应的 `addon-non-streaming-asr.cc:15,114,129,157,333,351`（仓库 `harmony-os/SherpaOnnxHar/sherpa_onnx/src/main/cpp/`） |
| `tokens` 免检条件（FunASR/Qwen3） | `sherpa-onnx/csrc/offline-model-config.cc:98-108` |
| FunASR prompt 构造 / ITN | `offline-recognizer-funasr-nano-impl.cc`（`BuildUserPrompt`、`ApplyInverseTextNormalization`） |
| Qwen3 prompt/语言/结果 scaffold 剥离 | `offline-recognizer-qwen3-asr-impl.cc` |
| `setConfig` 仅替换配置 | `offline-recognizer.cc:183-185` + `offline-recognizer-impl.cc:935-937` |
| 在线配置默认值 | `sherpa-onnx/csrc/online-recognizer.h:94-113` |
| 标点配置字段 | `offline-punctuation-model-config.h:12-30` |
| 在线流 API（`inputFinished` 等） | `sherpa-onnx-node/streaming-asr.js:36-60,108-169`；原生 addon 导出见 `addon-streaming-asr.cc`（`InitStreamingAsr`） |
| JS 包装（setOption/decodeAsync） | `sherpa-onnx-node/non-streaming-asr.js:23-160` |

> 本机安装路径：`/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/sherpa-onnx-node/`
> （含 `sherpa-onnx-linux-x64/` 原生库）。上述 C++ 源码以 v1.13.8 tag 为准。

### 13.3 官方文档与下载页（2026-12-06 全部实测 HTTP 200）

| 家族 | 文档 |
|---|---|
| SenseVoice | https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html |
| FunASR Nano | https://k2-fsa.github.io/sherpa/onnx/funasr-nano/pretrained.html |
| Qwen3-ASR | https://k2-fsa.github.io/sherpa/onnx/qwen3-asr/pretrained.html |
| Parakeet TDT | https://k2-fsa.github.io/sherpa/onnx/nemo/parakeet-tdt-0.6b-v3.html |
| GigaAM | https://k2-fsa.github.io/sherpa/onnx/nemo/giga-am.html |
| FireRedASR | https://k2-fsa.github.io/sherpa/onnx/FireRedAsr/pretrained.html |
| X-ASR | https://k2-fsa.github.io/sherpa/onnx/x-asr/index.html |
| 标点 | https://k2-fsa.github.io/sherpa/onnx/punctuation/pretrained_models.html |

### 13.4 复验脚本（只读，不改仓库）

```bash
# HF 固定 revision 元数据（逐文件 sha256，LFS 项在 lfs.sha256）
env -u HTTP_PROXY -u HTTPS_PROXY curl -sSL --noproxy '*' \
  "https://hf-mirror.com/api/models/<repo>?blobs=true" | node -e \
  "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);
   for(const f of j.siblings) console.log(f.rfilename, f.size, (f.lfs&&f.lfs.sha256)||'-')})"

# 单文件下载核验
curl -sSL --noproxy '*' -o /tmp/f "<hf-mirror URL>" && sha256sum /tmp/f

# GitHub release 资产元数据（含 sha256 digest）
curl -sSL "https://api.github.com/repos/BryceWG/BiBi-Keyboard/releases/tags/models"
```

---

## 14. 附录 F：`LOCAL_MODELS` 机器可读数据（JSON）

> 下面 JSON 即 `packages/local/lib/catalog/local.js` 的数据来源：`runtime.configure` 纯函数按 §2.2–§8.2
> 的配置字面量实现即可；`variants[].files` 的 `name` 是变体目录内相对路径（含子目录，
> 如 `Qwen3-0.6B/tokens.json`、`tokenizer/merges.txt`）。`archive` 字段表示该变体必须走 zip 归档安装。
> 生成日期 2026-12-06；`mirrorURL` 已逐文件给出。

```json
[
  {
    "id": "bvi-local-sensevoice",
    "family": "sensevoice",
    "name": {
      "zh": "SenseVoice 本地识别",
      "en": "SenseVoice (local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en",
      "ja",
      "ko",
      "yue"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html",
    "defaultVariant": "small-int8",
    "runtime": {
      "kind": "offline",
      "threads": 2,
      "vad": "none"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1700000000,
      "expectedMemoryBytes": 1200000000,
      "minimumMinutes": 0.3,
      "maximumMinutes": 1.8
    },
    "variants": [
      {
        "id": "small-int8",
        "label": {
          "zh": "Small int8（约 240 MB，轻量）",
          "en": "Small int8 (~240 MB, lightweight)"
        },
        "bytes": 239549735,
        "files": [
          {
            "name": "model.int8.onnx",
            "bytes": 239233841,
            "sha256": "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx"
          },
          {
            "name": "tokens.txt",
            "bytes": 315894,
            "sha256": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt"
          }
        ],
        "default": true
      },
      {
        "id": "small-full",
        "label": {
          "zh": "Small fp32（约 938 MB，高精度）",
          "en": "Small fp32 (~938 MB, higher precision)"
        },
        "bytes": 937933072,
        "files": [
          {
            "name": "model.onnx",
            "bytes": 937617178,
            "sha256": "977016bd9c79f9eb343430b5cc305e07ab64d5212dff41b0dcfa1694bee9a8cb",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.onnx"
          },
          {
            "name": "tokens.txt",
            "bytes": 315894,
            "sha256": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt"
          }
        ]
      }
    ]
  },
  {
    "id": "bvi-local-funasr-nano",
    "family": "funasr-nano",
    "name": {
      "zh": "FunASR Nano 本地识别",
      "en": "FunASR Nano (local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en",
      "ja",
      "yue",
      "ko",
      "vi",
      "id",
      "th",
      "ms",
      "fil",
      "ar",
      "hi",
      "bg",
      "hr",
      "cs",
      "da",
      "nl",
      "et",
      "fi",
      "el",
      "hu",
      "ga",
      "lv",
      "lt",
      "mt",
      "pl",
      "pt",
      "ro",
      "sk",
      "sl",
      "sv"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/funasr-nano/pretrained.html",
    "defaultVariant": "nano-int8",
    "runtime": {
      "kind": "offline",
      "threads": 4,
      "vad": "silero"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 2600000000,
      "expectedMemoryBytes": 4000000000,
      "minimumMinutes": 0.7,
      "maximumMinutes": 4.2
    },
    "variants": [
      {
        "id": "nano-int8",
        "label": {
          "zh": "Nano int8（中/英/日，约 1.0 GB）",
          "en": "Nano int8 (zh/en/ja, ~1.0 GB)"
        },
        "bytes": 1009605061,
        "files": [
          {
            "name": "encoder_adaptor.int8.onnx",
            "bytes": 237792748,
            "sha256": "f36dea2e30fbc33b5db1d7a7265cc976c5e5586c77b042d5adb1ad27c72db422",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/encoder_adaptor.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/encoder_adaptor.int8.onnx"
          },
          {
            "name": "llm.int8.onnx",
            "bytes": 600356593,
            "sha256": "dfbf9aa3be41bccc257587f151e15c63fbe1b549f2b517f5ccd5bdce3bf4322a",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/llm.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/llm.int8.onnx"
          },
          {
            "name": "embedding.int8.onnx",
            "bytes": 155584380,
            "sha256": "95e61cd0c9c3b9543339a4cf973c95c116815e745ccc1e0285cbd81f76d18644",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/embedding.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/embedding.int8.onnx"
          },
          {
            "name": "Qwen3-0.6B/tokenizer.json",
            "bytes": 11422654,
            "sha256": "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/tokenizer.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/tokenizer.json"
          },
          {
            "name": "Qwen3-0.6B/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/merges.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/merges.txt"
          },
          {
            "name": "Qwen3-0.6B/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/vocab.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/vocab.json"
          }
        ],
        "default": true
      },
      {
        "id": "mlt-int8",
        "label": {
          "zh": "Nano MLT int8（31 语言，约 1.0 GB）",
          "en": "Nano MLT int8 (31 languages, ~1.0 GB)"
        },
        "bytes": 1009603788,
        "files": [
          {
            "name": "encoder_adaptor.int8.onnx",
            "bytes": 237792749,
            "sha256": "0ccd6c75ffe07d724921fd0787389479c3ae8d84e60f55508f43d87c0f02bc85"
          },
          {
            "name": "llm.int8.onnx",
            "bytes": 600356593,
            "sha256": "2e54f5d0e7a7147df785a8318d8680a582678f95fb3dfbb5b9aa2d4e55e6ff6c"
          },
          {
            "name": "embedding.int8.onnx",
            "bytes": 155583106,
            "sha256": "2eb6f47e9119b0e92cb38caea8d41505d446c7ee829a44f91619498a6ec7594b"
          },
          {
            "name": "Qwen3-0.6B/tokenizer.json",
            "bytes": 11422654,
            "sha256": "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4"
          },
          {
            "name": "Qwen3-0.6B/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"
          },
          {
            "name": "Qwen3-0.6B/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"
          }
        ],
        "archive": {
          "url": "https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-funasr-mlt-nano-int8-2026-03-21.zip",
          "bytes": 757411929,
          "sha256": "2e162c110b3fbf74cd68c015b5fe7e094b1161a43bc90ae1ded34792e42eff41",
          "format": "zip",
          "stripPrefix": true
        }
      }
    ]
  },
  {
    "id": "bvi-local-qwen3-asr",
    "family": "qwen3-asr",
    "name": {
      "zh": "Qwen3-ASR 本地识别",
      "en": "Qwen3-ASR (local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en",
      "yue",
      "ar",
      "de",
      "fr",
      "es",
      "pt",
      "id",
      "it",
      "ko",
      "ru",
      "th",
      "vi",
      "ja",
      "tr",
      "hi",
      "ms",
      "nl",
      "sv",
      "da",
      "fi",
      "pl",
      "cs",
      "fil",
      "fa",
      "el",
      "hu",
      "mk",
      "ro"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/qwen3-asr/pretrained.html",
    "defaultVariant": "qwen3-0.6b-int8",
    "runtime": {
      "kind": "offline",
      "threads": 3,
      "vad": "silero"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 3900000000,
      "expectedMemoryBytes": 4000000000,
      "minimumMinutes": 0.7,
      "maximumMinutes": 4.1
    },
    "variants": [
      {
        "id": "qwen3-0.6b-int8",
        "label": {
          "zh": "Qwen3-ASR 0.6B int8（多语，约 987 MB）",
          "en": "Qwen3-ASR 0.6B int8 (multilingual, ~987 MB)"
        },
        "bytes": 987015347,
        "files": [
          {
            "name": "conv_frontend.onnx",
            "bytes": 44148281,
            "sha256": "d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/conv_frontend.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/conv_frontend.onnx"
          },
          {
            "name": "encoder.int8.onnx",
            "bytes": 182491662,
            "sha256": "60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/encoder.int8.onnx"
          },
          {
            "name": "decoder.int8.onnx",
            "bytes": 755914231,
            "sha256": "4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/decoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/decoder.int8.onnx"
          },
          {
            "name": "tokenizer/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/merges.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/merges.txt"
          },
          {
            "name": "tokenizer/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/vocab.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/vocab.json"
          },
          {
            "name": "tokenizer/tokenizer_config.json",
            "bytes": 12487,
            "sha256": "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/tokenizer_config.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/tokenizer_config.json"
          }
        ],
        "default": true
      },
      {
        "id": "qwen3-1.7b-int8",
        "label": {
          "zh": "Qwen3-ASR 1.7B int8（多语，约 2.4 GB）",
          "en": "Qwen3-ASR 1.7B int8 (multilingual, ~2.4 GB)"
        },
        "bytes": 2403854863,
        "files": [
          {
            "name": "conv_frontend.onnx",
            "bytes": 48080441,
            "sha256": "3cb27a9fe94d95c938e476f2012b21aba2ec0bfceef33b0e58acd208946bafdd"
          },
          {
            "name": "encoder.int8.onnx",
            "bytes": 314222162,
            "sha256": "a5deedae034ece715de8ed204378d8c77f889af3a60c2566581135e84cced7cd"
          },
          {
            "name": "decoder.int8.onnx",
            "bytes": 2037091087,
            "sha256": "41eafdf582b124c5fb050a59ca3331a6ec62db0d5ce35d456e9f999f7e6ad042"
          },
          {
            "name": "tokenizer/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"
          },
          {
            "name": "tokenizer/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"
          },
          {
            "name": "tokenizer/tokenizer_config.json",
            "bytes": 12487,
            "sha256": "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c"
          }
        ],
        "archive": {
          "url": "https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-qwen3-asr-1.7B-int8-2026-08-04.zip",
          "bytes": 2065065691,
          "sha256": "785d5fbed4c1aeb4d68b9ba6fc43564f4887aef21acb7b5482e23d37dbb3af1a",
          "format": "zip",
          "stripPrefix": true
        }
      }
    ]
  },
  {
    "id": "bvi-local-parakeet",
    "family": "parakeet",
    "name": {
      "zh": "Parakeet TDT 本地识别",
      "en": "Parakeet TDT (local)"
    },
    "location": "host-local",
    "languages": [
      "auto"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/nemo/parakeet-tdt-0.6b-v3.html",
    "defaultVariant": "0.6b-v3-int8",
    "runtime": {
      "kind": "offline",
      "threads": 3,
      "vad": "none"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1900000000,
      "expectedMemoryBytes": 2000000000,
      "minimumMinutes": 0.6,
      "maximumMinutes": 3.1
    },
    "variants": [
      {
        "id": "0.6b-v2-int8",
        "label": {
          "zh": "Parakeet TDT 0.6B v2 int8（英语）",
          "en": "Parakeet TDT 0.6B v2 int8 (English)"
        },
        "bytes": 661288526,
        "files": [
          {
            "name": "tokens.txt",
            "bytes": 9384,
            "sha256": "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/tokens.txt"
          },
          {
            "name": "encoder.int8.onnx",
            "bytes": 652282309,
            "sha256": "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/encoder.int8.onnx"
          },
          {
            "name": "decoder.int8.onnx",
            "bytes": 7257753,
            "sha256": "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/decoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/decoder.int8.onnx"
          },
          {
            "name": "joiner.int8.onnx",
            "bytes": 1739080,
            "sha256": "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/joiner.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/joiner.int8.onnx"
          }
        ]
      },
      {
        "id": "0.6b-v3-int8",
        "label": {
          "zh": "Parakeet TDT 0.6B v3 int8（欧洲多语）",
          "en": "Parakeet TDT 0.6B v3 int8 (European languages)"
        },
        "bytes": 670576784,
        "files": [
          {
            "name": "tokens.txt",
            "bytes": 93939,
            "sha256": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/tokens.txt"
          },
          {
            "name": "encoder.int8.onnx",
            "bytes": 652282294,
            "sha256": "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx"
          },
          {
            "name": "decoder.int8.onnx",
            "bytes": 11845274,
            "sha256": "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/decoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/decoder.int8.onnx"
          },
          {
            "name": "joiner.int8.onnx",
            "bytes": 6355277,
            "sha256": "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/joiner.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/joiner.int8.onnx"
          }
        ],
        "default": true
      }
    ]
  },
  {
    "id": "bvi-local-giga-am",
    "family": "giga-am",
    "name": {
      "zh": "GigaAM v3 俄语本地识别",
      "en": "GigaAM v3 (Russian, local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "ru"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/nemo/giga-am.html",
    "defaultVariant": "giga-v3",
    "runtime": {
      "kind": "offline",
      "threads": 3,
      "vad": "silero"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 800000000,
      "expectedMemoryBytes": 1400000000,
      "minimumMinutes": 0.3,
      "maximumMinutes": 1.7
    },
    "variants": [
      {
        "id": "giga-v3",
        "label": {
          "zh": "GigaAM v3 俄语（含标点）",
          "en": "GigaAM v3 Russian (punctuation)"
        },
        "bytes": 231897202,
        "files": [
          {
            "name": "tokens.txt",
            "bytes": 13354,
            "sha256": "39abae20e692998290c574e606f11a9edef2902a1995463fcff63d1490cf22b7",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/tokens.txt"
          },
          {
            "name": "encoder.int8.onnx",
            "bytes": 224570820,
            "sha256": "369f35a71bf288d3b8e0391fabd8dba5f2314088d440bca474056b7b4b6e66bf",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/encoder.int8.onnx"
          },
          {
            "name": "decoder.onnx",
            "bytes": 4600132,
            "sha256": "38fc7475443ea2a26f63211ca350f73ac50fff824ab7a3876ee2bd610c53bbc4",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/decoder.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/decoder.onnx"
          },
          {
            "name": "joiner.onnx",
            "bytes": 2712896,
            "sha256": "602ff7017a93311aad34df1437c8d7f49911353c13d6eae7a6ee7b041339465c",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/joiner.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/joiner.onnx"
          }
        ],
        "default": true
      }
    ]
  },
  {
    "id": "bvi-local-firered-asr",
    "family": "firered-asr",
    "name": {
      "zh": "FireRedASR2 中英本地识别",
      "en": "FireRedASR2 (zh+en, local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/FireRedAsr/pretrained.html",
    "defaultVariant": "ctc-int8",
    "runtime": {
      "kind": "offline",
      "threads": 2,
      "vad": "none"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1300000000,
      "expectedMemoryBytes": 2400000000,
      "minimumMinutes": 0.6,
      "maximumMinutes": 3.5
    },
    "variants": [
      {
        "id": "ctc-int8",
        "label": {
          "zh": "FireRedASR2 CTC 中英 int8",
          "en": "FireRedASR2 CTC zh+en int8"
        },
        "bytes": 775940592,
        "files": [
          {
            "name": "tokens.txt",
            "bytes": 79172,
            "sha256": "1bc613de2112d257e61a349c3e72d1b1a9cf19c33d3ca954197ad2171e5ea07b",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/tokens.txt"
          },
          {
            "name": "model.int8.onnx",
            "bytes": 775861420,
            "sha256": "ca3dbabd82170110cc0b343c2890866d449984bc9cd92b9a18371ff80a81bb99",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/model.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/model.int8.onnx"
          }
        ],
        "default": true
      }
    ]
  },
  {
    "id": "bvi-local-x-asr",
    "family": "x-asr",
    "name": {
      "zh": "X-ASR 中英流式本地识别",
      "en": "X-ASR streaming (zh+en, local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/x-asr/index.html",
    "defaultVariant": "x-asr-480ms",
    "runtime": {
      "kind": "online",
      "threads": 2,
      "vad": "none"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1200000000,
      "expectedMemoryBytes": 2200000000,
      "minimumMinutes": 0.5,
      "maximumMinutes": 3
    },
    "variants": [
      {
        "id": "x-asr-480ms",
        "label": {
          "zh": "X-ASR 480ms 中英流式（fp32）",
          "en": "X-ASR 480ms streaming zh+en (fp32)"
        },
        "bytes": 614596718,
        "files": [
          {
            "name": "tokens.txt",
            "bytes": 58806,
            "sha256": "b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/tokens.txt"
          },
          {
            "name": "encoder-480ms.onnx",
            "bytes": 592968361,
            "sha256": "0c3454033d249081df124ddcd7adaf3deca07d0b999b26f2ee5d2475d37abc74",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/encoder-480ms.onnx",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/encoder-480ms.onnx"
          },
          {
            "name": "decoder-480ms.onnx",
            "bytes": 11309084,
            "sha256": "3658368d274a5d5fd39a7ac20c46bed0ad9cfea1f0feddef30d5d89797c1f499",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/decoder-480ms.onnx",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/decoder-480ms.onnx"
          },
          {
            "name": "joiner-480ms.onnx",
            "bytes": 10260467,
            "sha256": "03781c98165a2385024c9cecdd2b6b13310d81db23a62c7da420782c2915cf81",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/joiner-480ms.onnx",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/joiner-480ms.onnx"
          }
        ],
        "default": true
      }
    ]
  }
]
```

---

## 15. 覆盖范围与缺口（实现队友注意）

**已覆盖（可直接照抄）**

- 7 家族 11 个变体的精确 `OfflineRecognizer`/`OnlineRecognizer` 配置字面量（字段名逐项对照
  sherpa-onnx v1.13.8 C++ addon 源码）。
- 每个变体的文件名/相对路径/字节数/sha256/固定 revision 的 per-file URL（+ hf-mirror URL），
  或 zip 归档 URL + 归档内布局 + 解压映射规则。
- 语言能力（含 FunASR 中文 prompt 映射表、Qwen3 语言名对照）、ITN/标点现状、VAD/分段/拼接策略、
  X-ASR 流式收尾协议、worker/loopback 结构与测试策略。
- 全部风险与「未验证」项及最小验证方法（§12）、关键源码位置（§13）。

**缺口 / TODO（不阻塞首次实现）**

1. **运行时数字全部未验证**（RTF、冷启动、内存峰值、1.7B/Parakeet 新导出兼容性）：
   本地不允许跑推理，必须由 CI smoke（§11.4）验收。文档中的内存/耗时是估算。
2. **1.7B 只在源码层面确认**，且只有 BiBi zip 源；建议首次实现先接 0.6B。
3. **Parakeet 数据源二选一**：默认 HF `2026-11-07` 固定 revision；若 smoke 失败切 BiBi zip
   （两者 sha256 都已在本文固定，切换只需改 catalog 数据，不改代码）。
4. **中文规则 ITN（ChineseItn）未移植**：v0.1 接受原始数字/日期格式；作为后续 issue。
5. **标点默认关闭**：只有 FireRed 可选接入；`tokens.json` 是否必需未验证。
6. **`setupEstimate` 为估算值**；`memory/耗时` 需 smoke 后回填。
7. **接口小冲突**：`docs/CONTRACTS.md` 中 core 的 `export { LOCAL_MODELS }` 与「`catalog/local.js`
   由 `packages/local` 拥有」并存；实现时保留单一来源（建议数据放 `packages/local`）。
8. **Qwen3 语言提示、hotwords、FunASR MLT 各语言 prompt 的实际效果**未验证（默认不启用，不影响 v0.1）。

## 16. 参考

- sherpa-onnx v1.13.8：<https://github.com/k2-fsa/sherpa-onnx/tree/v1.13.8>
- sherpa-onnx-node npm：<https://www.npmjs.com/package/sherpa-onnx-node>
- BiBi-Keyboard：<https://github.com/BryceWG/BiBi-Keyboard>
- sherpa-onnx 文档：<https://k2-fsa.github.io/sherpa/onnx/>
- 官方本地 SenseVoice 模板（worker/loopback/下载校验参考实现）：
  `@deepseek-ai/dsh-experimental-speech-to-text-sensevoice/src/{worker,process-server,inference,runtime,model-sources}.ts`
