/**
 * Cloud ASR catalog — metadata for the 14 vendors registered by `@ds-hu/dsh-bvi-cloud`.
 *
 * This module is **data only**. The request/response code lives in
 * `@ds-hu/dsh-bvi-cloud/lib/adapters/<vendor>.js`, because `@ds-hu/dsh-bvi-core` is a
 * shared library: it must not depend on a row package (that would invert the dependency
 * direction) and a published core tarball cannot resolve sibling workspace paths.
 * `packages/cloud/lib/catalog.js` joins each record below with its adapter to build the
 * runtime descriptor consumed by `createCloudProvider`.
 *
 * Facts (default endpoints/models, language sets, environment variable names, docs links)
 * follow `docs/research/cloud-providers.md`, the authoritative interface reference. A
 * record carries everything the settings page needs: identity, docs, env fallbacks and the
 * form field descriptors. `info` is the exact official-seam payload (`name` is a single
 * string, so the zh display name is used).
 */

/** Labels reused by several vendor forms; the settings page renders the localized one. */
const API_KEY = { zh: 'API Key', en: 'API key' }
const BASE_URL = { zh: '服务地址', en: 'Base URL' }
const MODEL = { zh: '模型', en: 'Model' }
const PROMPT = { zh: '提示词（可选）', en: 'Prompt (optional)' }
const STREAM_MODEL = { zh: '流式模型', en: 'Streaming model' }
const ENABLED = { zh: '开启', en: 'On' }
const DISABLED = { zh: '关闭', en: 'Off' }

/** `auto` is prepended to every language list of a vendor with automatic detection. */
function withAuto(codes) {
  return ['auto', ...codes]
}

/**
 * The 30 languages the multilingual transcription vendors advertise. The official
 * `gpt-transcribe`, scribe and `gemini-3.5-transcribe` pages do not publish a full table;
 * this is the conservative shared set from docs/research/cloud-providers.md §16.
 */
const MULTILINGUAL = [
  'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms',
  'th', 'vi', 'tr', 'nl', 'pl', 'uk', 'cs', 'sv', 'da', 'fi', 'no', 'el', 'he', 'ro', 'hu',
]

/**
 * @typedef {object} CloudCatalogField
 * @property {string} key settings key inside `config.providers[id]`
 * @property {'secret' | 'url' | 'text' | 'select'} type form control type
 * @property {boolean} [required] factory rejects the request when no source provides it
 * @property {string} [default] documented default, also used when config/env are absent
 * @property {string} [env] read-only environment fallback name
 * @property {{ zh: string, en: string }} label localized form label
 * @property {{ value: string, label: string | { zh: string, en: string } }[]} [options] select options
 */

/**
 * @typedef {object} CloudCatalogEntry
 * @property {string} id stable provider id, `bvi-cloud-<vendor>`
 * @property {string} vendor adapter file name under `packages/cloud/lib/adapters/`
 * @property {{ zh: string, en: string }} name localized display name
 * @property {'cloud'} location official seam location
 * @property {string[]} languages unified codes this vendor can express
 * @property {string} docs vendor API documentation
 * @property {string[]} env environment variables the settings page can advertise
 * @property {CloudCatalogField[]} fields settings form descriptors
 * @property {string} [defaultLanguage] fallback when the unified code is `auto` but the API needs a concrete one
 * @property {{ id: string, name: string, location: 'cloud', languages: string[] }} info official seam info payload
 */

/**
 * Build one catalog record; keeps `id`, `location` and `info` derived from one source so a
 * record cannot drift from its seam payload.
 *
 * @param {{ vendor: string, name: { zh: string, en: string }, languages: string[], docs: string,
 *           env: string[], fields: CloudCatalogField[], defaultLanguage?: string, streaming?: boolean }} input
 * @returns {CloudCatalogEntry}
 */
function defineCloudProvider({ vendor, name, languages, docs, env, fields, defaultLanguage, streaming }) {
  const id = `bvi-cloud-${vendor}`
  const info = { id, name: name.zh, location: 'cloud', languages }
  /** @type {CloudCatalogEntry} */
  const entry = { id, vendor, name, location: 'cloud', languages, docs, env, fields, info }
  if (defaultLanguage !== undefined) entry.defaultLanguage = defaultLanguage
  // Our own extension: `true` when the vendor ships a realtime websocket engine and the live
  // relay may use it. The official seams ignore unknown keys; the service uses it to mark the
  // provider `streaming` in `/state` and the input overlay turns on live text only for those.
  if (streaming === true) entry.streaming = true
  return entry
}

/**
 * All 14 cloud providers, in the order of docs/research/cloud-providers.md.
 * @type {readonly CloudCatalogEntry[]}
 */
export const CLOUD_CATALOG = [
  defineCloudProvider({
    vendor: 'siliconflow',
    name: { zh: 'SiliconFlow 语音识别', en: 'SiliconFlow speech recognition' },
    languages: ['auto', 'zh', 'en', 'yue', 'ja', 'ko'],
    docs: 'https://docs.siliconflow.cn/cn/api-reference/audio/create-audio-transcriptions',
    env: ['SILICONFLOW_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'SILICONFLOW_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://api.siliconflow.cn/v1', label: BASE_URL },
      { key: 'model', type: 'text', default: 'FunAudioLLM/SenseVoiceSmall', label: MODEL },
    ],
  }),

  defineCloudProvider({
    vendor: 'volc',
    name: { zh: '火山引擎语音识别', en: 'Volcengine speech recognition' },
    languages: withAuto([
      'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'id', 'ms', 'th', 'ar', 'fil',
      'it', 'ru', 'tr', 'vi',
    ]),
    docs: 'https://www.volcengine.com/docs/6561/1354869',
    env: ['VOLCENGINE_API_KEY', 'VOLCENGINE_APP_KEY', 'VOLCENGINE_ACCESS_KEY'],
    fields: [
      // Two console generations coexist: the new API key, or the legacy App Key/Access Key
      // pair. The adapter requires one of the two schemes, so `apiKey` cannot be marked
      // required without locking out legacy users.
      { key: 'apiKey', type: 'secret', env: 'VOLCENGINE_API_KEY', label: { zh: 'API Key（新控制台）', en: 'API key (new console)' } },
      { key: 'appKey', type: 'secret', env: 'VOLCENGINE_APP_KEY', label: { zh: 'App Key（旧控制台）', en: 'App Key (legacy console)' } },
      { key: 'accessKey', type: 'secret', env: 'VOLCENGINE_ACCESS_KEY', label: { zh: 'Access Key（旧控制台）', en: 'Access Key (legacy console)' } },
      { key: 'baseURL', type: 'url', default: 'https://openspeech.bytedance.com', label: BASE_URL },
      // Fixed by the vendor: the resource version is selected through this id, not a model.
      { key: 'resourceId', type: 'text', default: 'volc.bigasr.auc_turbo', label: { zh: '资源 ID', en: 'Resource ID' } },
      { key: 'uid', type: 'text', default: 'bvi', label: { zh: '用户标识', en: 'User ID' } },
      // Realtime (two-way) websocket resource; the batch field above keeps the flash resource.
      { key: 'streamResourceId', type: 'text', default: 'volc.seedasr.sauc.duration', label: { zh: '流式资源 ID', en: 'Streaming resource ID' } },
    ],
    streaming: true,
  }),

  defineCloudProvider({
    vendor: 'elevenlabs',
    name: { zh: 'ElevenLabs 语音识别', en: 'ElevenLabs speech recognition' },
    languages: withAuto(MULTILINGUAL),
    docs: 'https://elevenlabs.io/docs/api-reference/speech-to-text/convert',
    env: ['ELEVENLABS_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'ELEVENLABS_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://api.elevenlabs.io', label: BASE_URL },
      { key: 'model', type: 'text', default: 'scribe_v3', label: MODEL },
      { key: 'tagAudioEvents', type: 'select', default: 'false', label: { zh: '标注音频事件', en: 'Tag audio events' }, options: [{ value: 'false', label: DISABLED }, { value: 'true', label: ENABLED }] },
      { key: 'numSpeakers', type: 'text', default: '1', label: { zh: '说话人数', en: 'Speakers' } },
      // Realtime model (Scribe Live family); the batch `model` above stays independent.
      { key: 'streamModel', type: 'text', default: 'scribe_v3_live', label: STREAM_MODEL },
    ],
    streaming: true,
  }),

  defineCloudProvider({
    // This is the OpenAI **and** OpenAI-compatible entry (v0.2): `baseURL` and `model` stay
    // editable and the key is optional, so a self-hosted gateway that speaks
    // `POST /v1/audio/transcriptions` (for example X-ASR served locally) needs no account.
    vendor: 'openai',
    name: { zh: 'OpenAI / OpenAI 兼容服务', en: 'OpenAI / OpenAI-compatible' },
    languages: withAuto(MULTILINGUAL),
    docs: 'https://platform.openai.com/docs/api-reference/audio/createTranscription',
    env: ['OPENAI_API_KEY'],
    fields: [
      // Optional: an empty key keeps the Authorization header off the wire (the gateway
      // answers 401 if it actually needs one); OpenAI itself still requires OPENAI_API_KEY.
      {
        key: 'apiKey',
        type: 'secret',
        env: 'OPENAI_API_KEY',
        label: { zh: 'API Key（自部署服务可留空）', en: 'API key (blank for self-hosted)' },
      },
      { key: 'baseURL', type: 'url', default: 'https://api.openai.com/v1', label: BASE_URL },
      // `gpt-4o-*-transcribe` is deprecated upstream (shutdown 2027-02-26), so the newer
      // family name is the default instead of copying the reference app.
      { key: 'model', type: 'text', default: 'gpt-transcribe', label: MODEL },
      { key: 'prompt', type: 'text', label: PROMPT },
      // Realtime transcription model used by the live websocket path. The official Realtime
      // endpoint only accepts the realtime transcription family, so it stays separate from the
      // batch model above (a compatible gateway may ignore it).
      { key: 'streamModel', type: 'text', default: 'gpt-4o-mini-transcribe', label: STREAM_MODEL },
    ],
    streaming: true,
  }),

  defineCloudProvider({
    vendor: 'openrouter',
    name: { zh: 'OpenRouter 语音识别', en: 'OpenRouter speech recognition' },
    languages: withAuto(['zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar']),
    docs: 'https://openrouter.ai/docs/guides/audio-transcriptions',
    env: ['OPENROUTER_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'OPENROUTER_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://openrouter.ai/api', label: BASE_URL },
      // Model slugs are vendor-prefixed and change with the catalog, so they stay editable.
      { key: 'model', type: 'text', default: 'qwen/qwen3-asr-1.7b', label: MODEL },
    ],
  }),

  defineCloudProvider({
    vendor: 'dashscope',
    name: { zh: '阿里云百炼语音识别', en: 'Alibaba DashScope speech recognition' },
    languages: withAuto([
      'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id',
      'th', 'vi', 'tr', 'ms', 'fil', 'nl', 'pl', 'uk', 'cs', 'da', 'fi', 'no', 'sv', 'el',
      'he', 'ro', 'hu',
    ]),
    docs: 'https://help.aliyun.com/zh/model-studio/qwen-audio-3-1-asr-flash',
    env: ['DASHSCOPE_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'DASHSCOPE_API_KEY', label: API_KEY },
      // Region matters: keys from Beijing and Singapore are not interchangeable.
      { key: 'baseURL', type: 'url', default: 'https://dashscope.aliyuncs.com', label: BASE_URL },
      { key: 'model', type: 'text', default: 'qwen-audio-3.1-asr-flash', label: MODEL },
      // Both flags only exist on the 3.1 models; other models may reject them.
      { key: 'keepDialect', type: 'select', default: 'false', label: { zh: '保留方言用词', en: 'Keep dialect words' }, options: [{ value: 'false', label: DISABLED }, { value: 'true', label: ENABLED }] },
      { key: 'disfluencyRemoval', type: 'select', default: 'false', label: { zh: '去除口语赘词', en: 'Remove disfluencies' }, options: [{ value: 'false', label: DISABLED }, { value: 'true', label: ENABLED }] },
      // Realtime websocket model; the batch model above cannot be used on the live channel.
      { key: 'streamModel', type: 'text', default: 'qwen3-asr-flash-realtime', label: STREAM_MODEL },
    ],
    streaming: true,
  }),

  defineCloudProvider({
    vendor: 'deepseek',
    name: { zh: 'DeepSeek 语音识别', en: 'DeepSeek speech recognition' },
    languages: withAuto([
      'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id',
      'vi', 'th', 'tr', 'ms', 'fil', 'pl', 'hu',
    ]),
    docs: 'https://api-docs.deepseek.com/zh-cn/api/asr',
    env: ['DEEPSEEK_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'DEEPSEEK_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://api.deepseek.com', label: BASE_URL },
      // No model field: the endpoint has no model parameter and uses ASR + LLM key alike.
    ],
  }),

  defineCloudProvider({
    vendor: 'gemini',
    name: { zh: 'Google Gemini 语音识别', en: 'Google Gemini speech recognition' },
    languages: withAuto(MULTILINGUAL),
    docs: 'https://ai.google.dev/gemini-api/docs/transcribe',
    env: ['GEMINI_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'GEMINI_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://generativelanguage.googleapis.com/v1beta', label: BASE_URL },
      { key: 'model', type: 'text', default: 'gemini-3.5-transcribe', label: MODEL },
      { key: 'mode', type: 'select', default: 'SMART', label: { zh: '转写模式', en: 'Transcription mode' }, options: [{ value: 'SMART', label: { zh: '智能（推荐）', en: 'Smart (recommended)' } }, { value: 'VERBATIM', label: { zh: '逐字', en: 'Verbatim' } }] },
    ],
  }),

  defineCloudProvider({
    vendor: 'mimo',
    name: { zh: '小米 MiMo 语音识别', en: 'Xiaomi MiMo speech recognition' },
    // `asr_options.language` accepts exactly auto/zh/en; the model auto-detects dialects.
    languages: ['auto', 'zh', 'en'],
    docs: 'https://platform.xiaomimimo.com/docs/api/audio/chat',
    env: ['MIMO_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'MIMO_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://api.xiaomimimo.com/v1', label: BASE_URL },
      { key: 'model', type: 'text', default: 'mimo-v2.5-asr', label: MODEL },
    ],
  }),

  defineCloudProvider({
    vendor: 'tencent',
    name: { zh: '腾讯云语音识别', en: 'Tencent Cloud speech recognition' },
    // Tencent expresses the language through `engine_type`; `auto` maps to the configured
    // engine (16k_zh by default). Only engines listed here are advertised.
    languages: ['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'th', 'id', 'vi', 'ms', 'fil', 'pt', 'tr', 'ar', 'es', 'hi', 'fr', 'de'],
    docs: 'https://cloud.tencent.com/document/product/1093/52097',
    env: ['TENCENT_ASR_APP_ID', 'TENCENT_ASR_SECRET_ID', 'TENCENT_ASR_SECRET_KEY'],
    fields: [
      { key: 'appId', type: 'secret', required: true, env: 'TENCENT_ASR_APP_ID', label: { zh: 'AppID', en: 'AppID' } },
      { key: 'secretId', type: 'secret', required: true, env: 'TENCENT_ASR_SECRET_ID', label: { zh: 'SecretId', en: 'SecretId' } },
      { key: 'secretKey', type: 'secret', required: true, env: 'TENCENT_ASR_SECRET_KEY', label: { zh: 'SecretKey', en: 'SecretKey' } },
      { key: 'baseURL', type: 'url', default: 'https://asr.cloud.tencent.com', label: BASE_URL },
      { key: 'engineType', type: 'text', default: '16k_zh', label: { zh: '默认引擎', en: 'Default engine' } },
    ],
    // The realtime websocket channel reuses `engineType` (16k_* engine ids) as its model.
    streaming: true,
  }),

  defineCloudProvider({
    vendor: 'soniox',
    name: { zh: 'Soniox 语音识别', en: 'Soniox speech recognition' },
    // No `yue` (Cantonese is covered by `zh`) and Filipino uses `tl`, not `fil` (§12.3).
    languages: withAuto([
      'zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'hi', 'id', 'ms',
      'th', 'vi', 'tr', 'tl', 'nl', 'pl', 'uk', 'cs', 'sv', 'da', 'fi', 'no', 'el', 'he',
      'ro', 'hu', 'fa', 'bn', 'hr', 'bg', 'sk', 'sr', 'ca', 'eu', 'gl', 'af', 'sq', 'az',
      'be', 'bs', 'et', 'is', 'kk', 'kn', 'lv', 'lt', 'mk', 'ml', 'mr', 'pa', 'sl', 'su',
      'sw', 'ta', 'te', 'ur', 'uz', 'cy',
    ]),
    docs: 'https://soniox.com/docs/specs/async-transcription',
    env: ['SONIOX_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'SONIOX_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://api.soniox.com', label: BASE_URL },
      { key: 'model', type: 'text', default: 'stt-async-v6', label: MODEL },
      { key: 'strictHints', type: 'select', default: 'false', label: { zh: '严格语言提示', en: 'Strict language hints' }, options: [{ value: 'false', label: DISABLED }, { value: 'true', label: ENABLED }] },
      // The async `model` above is batch-only; the realtime channel uses its own stt-rt family.
      { key: 'streamModel', type: 'text', default: 'stt-rt-v6', label: STREAM_MODEL },
    ],
    streaming: true,
  }),

  defineCloudProvider({
    vendor: 'stepaudio',
    name: { zh: '阶跃星辰语音识别', en: 'StepAudio speech recognition' },
    // Synchronous endpoint only: it has no language field and the models are zh/en focused.
    languages: ['auto', 'zh', 'en'],
    docs: 'https://platform.stepfun.com/docs/zh/api-reference/audio/transcriptions',
    env: ['STEPFUN_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'STEPFUN_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://api.stepfun.com/v1', label: BASE_URL },
      { key: 'model', type: 'text', default: 'stepaudio-2.5-asr', label: MODEL },
    ],
  }),

  defineCloudProvider({
    vendor: 'zhipu',
    name: { zh: '智谱 GLM 语音识别', en: 'Zhipu GLM speech recognition' },
    // No published full language table: only zh dialects + the languages the vendor names.
    languages: ['auto', 'zh', 'yue', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'ar'],
    docs: 'https://docs.bigmodel.cn/api-reference/模型-api/语音识别',
    env: ['ZHIPU_API_KEY'],
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'ZHIPU_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://open.bigmodel.cn', label: BASE_URL },
      { key: 'model', type: 'text', default: 'glm-asr-2512', label: MODEL },
      { key: 'prompt', type: 'text', label: PROMPT },
    ],
  }),

  defineCloudProvider({
    vendor: 'cohere',
    name: { zh: 'Cohere 语音识别', en: 'Cohere speech recognition' },
    // Cohere has no automatic detection: `auto` must NOT be advertised, and the default
    // language (first entry) is zh so a Chinese user gets a usable selection after switching.
    languages: ['zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'ar', 'el', 'nl', 'pl', 'vi'],
    docs: 'https://docs.cohere.com/reference/transcribe-audio',
    env: ['COHERE_API_KEY'],
    defaultLanguage: 'zh',
    fields: [
      { key: 'apiKey', type: 'secret', required: true, env: 'COHERE_API_KEY', label: API_KEY },
      { key: 'baseURL', type: 'url', default: 'https://api.cohere.com', label: BASE_URL },
      { key: 'model', type: 'text', default: 'cohere-transcribe-03-2026', label: MODEL },
      { key: 'defaultLanguage', type: 'text', default: 'zh', label: { zh: '默认语言', en: 'Default language' } },
    ],
  }),
]
