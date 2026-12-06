/**
 * Per-family sherpa-onnx configuration and text policy for the local worker.
 *
 * The worker process owns one recognizer for one model family, so everything that differs between
 * families lives here: the exact `OfflineRecognizer` / `OnlineRecognizer` configuration literal
 * (copied field by field from `docs/research/local-models.md` §2.2–§8.2), the language mapping
 * (SenseVoice language codes, FunASR Chinese prompt words, Qwen3 English language names), the
 * per-stream options and the text cleanup rules. The worker's transport and decode loop stay
 * family-neutral.
 *
 * **This module never loads `sherpa-onnx-node`.** `configure` is a pure function of the resolved
 * absolute file paths and options, so the literals can be asserted by unit tests on a machine
 * without the native library.
 *
 * @module @ds-hu/dsh-bvi-local/worker/adapters
 */
import { dirname } from 'node:path'

/** Recordings longer than this are segmented before decoding (docs §1.5 / §2.4 / §7.4). */
export const LONG_AUDIO_SECONDS = 24

/** A request rejected before native inference; the worker maps it to HTTP 400. */
export class AdapterInputError extends Error {
  /**
   * @param {string} message - human-readable explanation.
   * @param {ErrorOptions} [options] - native error options.
   */
  constructor(message, options) {
    super(message, options)
    this.name = 'AdapterInputError'
    this.code = 'invalid-input'
  }
}

/** Language codes SenseVoice's C++ `Validate()` accepts (anything else is rejected by the model). */
export const SENSE_VOICE_LANGUAGES = Object.freeze(['auto', 'zh', 'en', 'ja', 'ko', 'yue'])

/**
 * FunASR Nano language prompt words (docs §3.3): the C++ layer splices the value into
 * `语音转写成<language>：`, so only these Chinese words are meaningful. `auto` maps to the empty
 * string, which leaves the default `userPrompt` untouched.
 */
export const FUNASR_LANGUAGE_PROMPTS = Object.freeze({
  auto: '',
  zh: '中文',
  en: '英文',
  ja: '日文',
  yue: '粤语',
  ko: '韩文',
  vi: '越南语',
  id: '印尼语',
  th: '泰语',
  ms: '马来语',
  fil: '菲律宾语',
  ar: '阿拉伯语',
  hi: '印地语',
  bg: '保加利亚语',
  hr: '克罗地亚语',
  cs: '捷克语',
  da: '丹麦语',
  nl: '荷兰语',
  et: '爱沙尼亚语',
  fi: '芬兰语',
  el: '希腊语',
  hu: '匈牙利语',
  ga: '爱尔兰语',
  lv: '拉脱维亚语',
  lt: '立陶宛语',
  mt: '马耳他语',
  pl: '波兰语',
  pt: '葡萄牙语',
  ro: '罗马尼亚语',
  sk: '斯洛伐克语',
  sl: '斯洛文尼亚语',
  sv: '瑞典语',
})

/**
 * Qwen3-ASR per-stream language hints use the English language names from the model card
 * (docs §4.3). Qwen3 only receives a hint when the user explicitly selects a language; `auto`
 * leaves language detection to the model.
 */
export const QWEN3_LANGUAGE_NAMES = Object.freeze({
  zh: 'Chinese',
  en: 'English',
  yue: 'Cantonese',
  ar: 'Arabic',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  pt: 'Portuguese',
  id: 'Indonesian',
  it: 'Italian',
  ko: 'Korean',
  ru: 'Russian',
  th: 'Thai',
  vi: 'Vietnamese',
  ja: 'Japanese',
  tr: 'Turkish',
  hi: 'Hindi',
  ms: 'Malay',
  nl: 'Dutch',
  sv: 'Swedish',
  da: 'Danish',
  fi: 'Finnish',
  pl: 'Polish',
  cs: 'Czech',
  fil: 'Filipino',
  fa: 'Persian',
  el: 'Greek',
  hu: 'Hungarian',
  mk: 'Macedonian',
  ro: 'Romanian',
})

/**
 * Find one of several documented file names in the resolved path map.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {string[]} candidates - documented relative paths, most specific first.
 * @param {string} family - family used in the error message.
 * @returns {string} absolute path of the first present candidate.
 * @throws {AdapterInputError} when the catalog variant does not contain any candidate.
 */
function requiredPath(paths, candidates, family) {
  for (const candidate of candidates) {
    if (typeof paths[candidate] === 'string') return paths[candidate]
  }
  throw new AdapterInputError(`${family}: the variant is missing ${candidates.join(' or ')}`)
}

/**
 * Resolve the directory that holds a tokenizer, given one of its files.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {string} suffix - suffix of a file inside the tokenizer directory (e.g. `/merges.txt`).
 * @param {string} family - family used in the error message.
 * @returns {string} absolute tokenizer directory.
 * @throws {AdapterInputError} when the variant has no file with this suffix.
 */
function tokenizerDirectory(paths, suffix, family) {
  for (const [relativePath, absolute] of Object.entries(paths)) {
    if (relativePath.endsWith(suffix)) return dirname(absolute)
  }
  throw new AdapterInputError(`${family}: the variant is missing its tokenizer files (${suffix})`)
}

/**
 * @param {string} language - requested language code.
 * @param {Record<string, string>} mapping - supported code table.
 * @param {string} family - family used in the error message.
 * @returns {string} the mapped value.
 * @throws {AdapterInputError} when the code is not supported by this family.
 */
function mappedLanguage(language, mapping, family) {
  if (!Object.hasOwn(mapping, language)) {
    throw new AdapterInputError(`${family}: unsupported language code: ${language}`)
  }
  return mapping[language]
}

/**
 * Validate a SenseVoice language code.
 * @param {string} language - requested language code.
 * @returns {string} the accepted code.
 * @throws {AdapterInputError} when the model cannot use this language.
 */
function senseVoiceLanguage(language) {
  if (!SENSE_VOICE_LANGUAGES.includes(language)) {
    throw new AdapterInputError(`sensevoice: unsupported language code: ${language}`)
  }
  return language
}

/**
 * SenseVoice config (docs §2.2). `language` is model-level in the C++ binding, so it is a
 * configuration field changed with `recognizer.setConfig()` per request.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {{ threads?: number, language?: string }} [options] - thread count and language code.
 * @returns {Record<string, any>} `OfflineRecognizer` configuration literal.
 */
function configureSenseVoice(paths, options = {}) {
  const language = senseVoiceLanguage(options.language ?? 'auto')
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: requiredPath(paths, ['model.int8.onnx', 'model.onnx'], 'sensevoice'),
        language,
        useInverseTextNormalization: 1,
      },
      tokens: requiredPath(paths, ['tokens.txt'], 'sensevoice'),
      numThreads: options.threads ?? 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  }
}

/**
 * FunASR Nano config (docs §3.2/§3.3): `tokens` must stay empty because the tokenizer is loaded
 * from the directory, and the language is expressed as a Chinese prompt word.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {{ threads?: number, language?: string }} [options] - thread count and language code.
 * @returns {Record<string, any>} `OfflineRecognizer` configuration literal.
 */
function configureFunasrNano(paths, options = {}) {
  const prompt = mappedLanguage(options.language ?? 'auto', FUNASR_LANGUAGE_PROMPTS, 'funasr-nano')
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      funasrNano: {
        encoderAdaptor: requiredPath(paths, ['encoder_adaptor.int8.onnx', 'encoder_adaptor.onnx'], 'funasr-nano'),
        llm: requiredPath(paths, ['llm.int8.onnx', 'llm.onnx'], 'funasr-nano'),
        embedding: requiredPath(paths, ['embedding.int8.onnx', 'embedding.onnx'], 'funasr-nano'),
        tokenizer: tokenizerDirectory(paths, '/tokenizer.json', 'funasr-nano'),
        systemPrompt: 'You are a helpful assistant.',
        userPrompt: '语音转写：',
        maxNewTokens: 512,
        temperature: 1e-6,
        topP: 0.8,
        seed: 42,
        itn: true,
        language: prompt,
      },
      tokens: '',
      numThreads: options.threads ?? 4,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  }
}

/**
 * Qwen3-ASR config (docs §4.2). Language hints are per-stream options, so the model configuration
 * is constant; `tokens` must stay empty and the tokenizer is a directory.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {{ threads?: number }} [options] - thread count.
 * @returns {Record<string, any>} `OfflineRecognizer` configuration literal.
 */
function configureQwen3Asr(paths, options = {}) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      qwen3Asr: {
        convFrontend: requiredPath(paths, ['conv_frontend.onnx'], 'qwen3-asr'),
        encoder: requiredPath(paths, ['encoder.int8.onnx', 'encoder.onnx'], 'qwen3-asr'),
        decoder: requiredPath(paths, ['decoder.int8.onnx', 'decoder.onnx'], 'qwen3-asr'),
        tokenizer: tokenizerDirectory(paths, '/merges.txt', 'qwen3-asr'),
        maxTotalLen: 512,
        maxNewTokens: 512,
      },
      tokens: '',
      numThreads: options.threads ?? 3,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  }
}

/**
 * Parakeet TDT config (docs §5.2): `modelType` is mandatory so the NeMo transducer branch is used
 * instead of the default zipformer/transducer deserialization.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {{ threads?: number }} [options] - thread count.
 * @returns {Record<string, any>} `OfflineRecognizer` configuration literal.
 */
function configureParakeet(paths, options = {}) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: requiredPath(paths, ['encoder.int8.onnx', 'encoder.onnx'], 'parakeet'),
        decoder: requiredPath(paths, ['decoder.int8.onnx', 'decoder.onnx'], 'parakeet'),
        joiner: requiredPath(paths, ['joiner.int8.onnx', 'joiner.onnx'], 'parakeet'),
      },
      tokens: requiredPath(paths, ['tokens.txt'], 'parakeet'),
      numThreads: options.threads ?? 3,
      provider: 'cpu',
      modelType: 'nemo_transducer',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  }
}

/**
 * GigaAM v3 config (docs §6.2): a NeMo transducer whose decoder/joiner files are fp32 while the
 * encoder is int8.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {{ threads?: number }} [options] - thread count.
 * @returns {Record<string, any>} `OfflineRecognizer` configuration literal.
 */
function configureGigaAm(paths, options = {}) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: requiredPath(paths, ['encoder.int8.onnx', 'encoder.onnx'], 'giga-am'),
        decoder: requiredPath(paths, ['decoder.onnx'], 'giga-am'),
        joiner: requiredPath(paths, ['joiner.onnx'], 'giga-am'),
      },
      tokens: requiredPath(paths, ['tokens.txt'], 'giga-am'),
      numThreads: options.threads ?? 3,
      provider: 'cpu',
      modelType: 'nemo_transducer',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  }
}

/**
 * FireRedASR2 CTC config (docs §7.2).
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {{ threads?: number }} [options] - thread count.
 * @returns {Record<string, any>} `OfflineRecognizer` configuration literal.
 */
function configureFireRedAsr(paths, options = {}) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      fireRedAsrCtc: {
        model: requiredPath(paths, ['model.int8.onnx', 'model.onnx'], 'firered-asr'),
      },
      tokens: requiredPath(paths, ['tokens.txt'], 'firered-asr'),
      numThreads: options.threads ?? 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  }
}

/**
 * X-ASR streaming config (docs §8.2). Endpointing stays disabled because the worker performs the
 * documented drain → 2×480 ms silence → inputFinished → drain shutdown itself.
 * @param {Record<string, string>} paths - variant-relative path -> absolute path.
 * @param {{ threads?: number }} [options] - thread count.
 * @returns {Record<string, any>} `OnlineRecognizer` configuration literal.
 */
function configureXAsr(paths, options = {}) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: requiredPath(paths, ['encoder-480ms.onnx'], 'x-asr'),
        decoder: requiredPath(paths, ['decoder-480ms.onnx'], 'x-asr'),
        joiner: requiredPath(paths, ['joiner-480ms.onnx'], 'x-asr'),
      },
      tokens: requiredPath(paths, ['tokens.txt'], 'x-asr'),
      numThreads: options.threads ?? 2,
      provider: 'cpu',
      modelType: 'zipformer2',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
    enableEndpoint: false,
    rule1MinTrailingSilence: 2.4,
    rule2MinTrailingSilence: 1.2,
    rule3MinUtteranceLength: 20,
  }
}

/**
 * Remove the Qwen3 scaffold and special tokens the C++ layer normally strips (docs §4.5).
 * @param {string} text - raw recognizer output.
 * @returns {string} cleaned text.
 */
export function sanitizeQwen3(text) {
  return text
    .replace(/<\|im_start\|>|<\|im_end\|>/g, '')
    .replace(/^\s*language\s+[^<]*<asr_text>/i, '')
    .replace(/<asr_text>/g, '')
    .trim()
}

/**
 * Clean FireRedASR2 output: drop silence markers and collapse whitespace (docs §7.3).
 * @param {string} text - raw recognizer output.
 * @returns {string} cleaned text.
 */
export function sanitizeFireRed(text) {
  return text
    .replace(/<sil>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Normalize X-ASR output spacing: no spaces between CJK characters, one space elsewhere
 * (docs §8.4).
 * @param {string} text - raw recognizer output.
 * @returns {string} cleaned text.
 */
export function sanitizeXAsr(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1')
    .trim()
}

/** Characters that may need a separating space at a chunk boundary (ASCII letters, digits, Cyrillic). */
const BOUNDARY_WORD = /[A-Za-z0-9\u0400-\u04ff]/
/** Punctuation that already ends a sentence; the next chunk starts a new one. */
const BOUNDARY_PUNCTUATION = /[,!?;:.]$/

/**
 * Join the texts of segmented chunks (docs §1.5 / `joinNonStreamingChunkTexts`): a space is added
 * only between two ASCII/Cyrillic word characters or after sentence punctuation; CJK boundaries
 * stay unspaced.
 * @param {string[]} parts - per-chunk texts in order.
 * @returns {string} joined transcript.
 */
export function joinChunkTexts(parts) {
  let joined = ''
  for (const part of parts) {
    const text = part.trim()
    if (text === '') continue
    if (joined === '') {
      joined = text
      continue
    }
    const previous = joined[joined.length - 1]
    const next = text[0]
    const needsSpace = BOUNDARY_PUNCTUATION.test(previous) || (BOUNDARY_WORD.test(previous) && BOUNDARY_WORD.test(next))
    joined += needsSpace ? ` ${text}` : text
  }
  return joined
}

/**
 * Per-family policy table consumed by the worker.
 *
 * - `configure` returns the exact sherpa-onnx literal for the family.
 * - `languageSensitive` marks families whose language is part of the recognizer configuration and
 *   therefore needs `recognizer.setConfig()` per request (SenseVoice, FunASR Nano).
 * - `streamOptions` returns `OfflineStream.setOption` pairs (Qwen3-ASR language hints).
 * - `sanitize` applies the documented text cleanup.
 *
 * @type {Record<string, {
 *   family: string,
 *   languageSensitive: boolean,
 *   configure: (paths: Record<string, string>, options?: { threads?: number, language?: string }) => Record<string, any>,
 *   validateLanguage: (language: string) => void,
 *   streamOptions: (language: string) => Array<[string, string]>,
 *   sanitize: (text: string) => string,
 * }>}
 */
export const FAMILY_ADAPTERS = Object.freeze({
  sensevoice: Object.freeze({
    family: 'sensevoice',
    languageSensitive: true,
    configure: configureSenseVoice,
    validateLanguage: (language) => { senseVoiceLanguage(language) },
    streamOptions: () => [],
    sanitize: (text) => text.trim(),
  }),
  'funasr-nano': Object.freeze({
    family: 'funasr-nano',
    languageSensitive: true,
    configure: configureFunasrNano,
    validateLanguage: (language) => { mappedLanguage(language, FUNASR_LANGUAGE_PROMPTS, 'funasr-nano') },
    streamOptions: () => [],
    sanitize: (text) => text.trim(),
  }),
  'qwen3-asr': Object.freeze({
    family: 'qwen3-asr',
    languageSensitive: false,
    configure: configureQwen3Asr,
    validateLanguage: (language) => {
      if (language === 'auto') return
      if (QWEN3_LANGUAGE_NAMES[language] === undefined) throw new AdapterInputError(`qwen3-asr: unsupported language code: ${language}`)
    },
    streamOptions: (language) => {
      if (language === 'auto') return []
      const name = QWEN3_LANGUAGE_NAMES[language]
      if (name === undefined) throw new AdapterInputError(`qwen3-asr: unsupported language code: ${language}`)
      return [['language', name]]
    },
    sanitize: sanitizeQwen3,
  }),
  parakeet: Object.freeze({
    family: 'parakeet',
    languageSensitive: false,
    configure: configureParakeet,
    validateLanguage: () => undefined,
    streamOptions: () => [],
    sanitize: (text) => text.trim(),
  }),
  'giga-am': Object.freeze({
    family: 'giga-am',
    languageSensitive: false,
    configure: configureGigaAm,
    validateLanguage: () => undefined,
    streamOptions: () => [],
    sanitize: (text) => text.trim(),
  }),
  'firered-asr': Object.freeze({
    family: 'firered-asr',
    languageSensitive: false,
    configure: configureFireRedAsr,
    validateLanguage: () => undefined,
    streamOptions: () => [],
    sanitize: sanitizeFireRed,
  }),
  'x-asr': Object.freeze({
    family: 'x-asr',
    languageSensitive: false,
    configure: configureXAsr,
    validateLanguage: () => undefined,
    streamOptions: () => [],
    sanitize: sanitizeXAsr,
  }),
})

/**
 * Look up the adapter of one catalog family.
 * @param {string} family - catalog family id.
 * @returns {(typeof FAMILY_ADAPTERS)[string]} the family adapter.
 * @throws {Error} when the family is unknown (a catalog/code mismatch must fail loudly).
 */
export function adapterFor(family) {
  const adapter = FAMILY_ADAPTERS[family]
  if (adapter === undefined) throw new Error(`Unknown local model family: ${String(family)}`)
  return adapter
}
