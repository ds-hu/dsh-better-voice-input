/**
 * Family adapter literals and text policy.
 *
 * `worker/adapters.js` is deliberately free of `sherpa-onnx-node` imports, so these tests pin the
 * exact `OfflineRecognizer` / `OnlineRecognizer` configuration objects the worker builds for each
 * family against the authoritative literals in `docs/research/local-models.md` §2.2–§8.2. A field
 * name or default changing here is a behavior change for the native runtime and must be reviewed
 * against that document first.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { LOCAL_MODELS } from '../packages/core/lib/catalog/local.js'
import {
  AdapterInputError,
  FAMILY_ADAPTERS,
  FUNASR_LANGUAGE_PROMPTS,
  LONG_AUDIO_SECONDS,
  QWEN3_LANGUAGE_NAMES,
  SENSE_VOICE_LANGUAGES,
  adapterFor,
  joinChunkTexts,
  sanitizeFireRed,
  sanitizeQwen3,
  sanitizeXAsr,
} from '../packages/local/lib/worker/adapters.js'

/**
 * @param {string} family - catalog family.
 * @returns {Record<string, any>} default catalog variant.
 */
function defaultVariant(family) {
  const model = LOCAL_MODELS.find((entry) => entry.family === family)
  assert.ok(model !== undefined, `catalog has ${family}`)
  return model.variants.find((variant) => variant.id === model.defaultVariant)
}

/**
 * @param {Record<string, any>} variant - catalog variant.
 * @returns {Record<string, string>} variant-relative path -> absolute path.
 */
function pathsOf(variant) {
  return Object.fromEntries(variant.files.map((file) => [file.relativePath, `/models/${file.relativePath}`]))
}

/**
 * @param {string} family - catalog family.
 * @param {Record<string, any>} [options] - configure options.
 * @returns {Record<string, any>} configuration literal.
 */
function configureDefault(family, options) {
  return adapterFor(family).configure(pathsOf(defaultVariant(family)), options)
}

test('all seven catalog families have an adapter and only those', () => {
  assert.deepEqual(Object.keys(FAMILY_ADAPTERS).sort(), LOCAL_MODELS.map((model) => model.family).sort())
  for (const model of LOCAL_MODELS) {
    assert.equal(adapterFor(model.family).family, model.family)
  }
  assert.throws(() => adapterFor('whisper'), /Unknown local model family/)
})

test('SenseVoice configuration matches the documented literal', () => {
  const config = configureDefault('sensevoice', { threads: 2, language: 'auto' })
  assert.deepEqual(config, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: '/models/model.int8.onnx', language: 'auto', useInverseTextNormalization: 1 },
      tokens: '/models/tokens.txt',
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  })
  const full = adapterFor('sensevoice').configure(
    Object.fromEntries(defaultVariant('sensevoice').files.map((file) => [file.relativePath, `/m/${file.relativePath}`])),
    { threads: 2, language: 'zh' },
  )
  assert.equal(full.modelConfig.senseVoice.model, '/m/model.int8.onnx')
  const fullVariant = LOCAL_MODELS.find((model) => model.family === 'sensevoice').variants.find((variant) => variant.id === 'small-full')
  const fullConfig = adapterFor('sensevoice').configure(pathsOf(fullVariant), { language: 'yue' })
  assert.equal(fullConfig.modelConfig.senseVoice.model, '/models/model.onnx')
  assert.equal(fullConfig.modelConfig.senseVoice.language, 'yue')
})

test('SenseVoice language validation rejects codes the C++ layer cannot use', () => {
  assert.deepEqual([...SENSE_VOICE_LANGUAGES], ['auto', 'zh', 'en', 'ja', 'ko', 'yue'])
  for (const language of SENSE_VOICE_LANGUAGES) {
    assert.equal(configureDefault('sensevoice', { language }).modelConfig.senseVoice.language, language)
  }
  assert.throws(() => configureDefault('sensevoice', { language: 'de' }), (error) => error instanceof AdapterInputError && /unsupported language/.test(error.message))
  assert.throws(() => adapterFor('sensevoice').validateLanguage('ru'), AdapterInputError)
})

test('FunASR Nano configuration matches the documented literal', () => {
  const config = configureDefault('funasr-nano', { threads: 4, language: 'auto' })
  assert.deepEqual(config, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      funasrNano: {
        encoderAdaptor: '/models/encoder_adaptor.int8.onnx',
        llm: '/models/llm.int8.onnx',
        embedding: '/models/embedding.int8.onnx',
        tokenizer: '/models/Qwen3-0.6B',
        systemPrompt: 'You are a helpful assistant.',
        userPrompt: '语音转写：',
        maxNewTokens: 512,
        temperature: 1e-6,
        topP: 0.8,
        seed: 42,
        itn: true,
        language: '',
      },
      tokens: '',
      numThreads: 4,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  })
  const chinese = configureDefault('funasr-nano', { threads: 4, language: 'zh' })
  assert.equal(chinese.modelConfig.funasrNano.language, '中文')
  const cantonese = configureDefault('funasr-nano', { threads: 4, language: 'yue' })
  assert.equal(cantonese.modelConfig.funasrNano.language, '粤语')
  assert.equal(FAMILY_ADAPTERS['funasr-nano'].languageSensitive, true)
})

test('FunASR Nano maps every advertised catalog language to a prompt word', () => {
  const model = LOCAL_MODELS.find((entry) => entry.family === 'funasr-nano')
  for (const language of model.languages) {
    assert.ok(Object.hasOwn(FUNASR_LANGUAGE_PROMPTS, language), `missing FunASR prompt for ${language}`)
    assert.doesNotThrow(() => adapterFor('funasr-nano').validateLanguage(language))
  }
  assert.equal(Object.keys(FUNASR_LANGUAGE_PROMPTS).length, model.languages.length)
  assert.throws(() => adapterFor('funasr-nano').validateLanguage('xx'), AdapterInputError)
})

test('Qwen3-ASR configuration matches the documented literal and uses empty tokens', () => {
  const config = configureDefault('qwen3-asr', { threads: 3 })
  assert.deepEqual(config, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      qwen3Asr: {
        convFrontend: '/models/conv_frontend.onnx',
        encoder: '/models/encoder.int8.onnx',
        decoder: '/models/decoder.int8.onnx',
        tokenizer: '/models/tokenizer',
        maxTotalLen: 512,
        maxNewTokens: 512,
      },
      tokens: '',
      numThreads: 3,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  })
})

test('Qwen3-ASR language hints are per-stream options and cover the catalog languages', () => {
  assert.deepEqual(adapterFor('qwen3-asr').streamOptions('auto'), [])
  assert.deepEqual(adapterFor('qwen3-asr').streamOptions('zh'), [['language', 'Chinese']])
  assert.deepEqual(adapterFor('qwen3-asr').streamOptions('en'), [['language', 'English']])
  assert.deepEqual(adapterFor('qwen3-asr').streamOptions('yue'), [['language', 'Cantonese']])
  const model = LOCAL_MODELS.find((entry) => entry.family === 'qwen3-asr')
  for (const language of model.languages) {
    if (language === 'auto') continue
    assert.ok(Object.hasOwn(QWEN3_LANGUAGE_NAMES, language), `missing Qwen3 language name for ${language}`)
    assert.doesNotThrow(() => adapterFor('qwen3-asr').validateLanguage(language))
  }
  assert.throws(() => adapterFor('qwen3-asr').streamOptions('xx'), AdapterInputError)
  assert.throws(() => adapterFor('qwen3-asr').validateLanguage('xx'), AdapterInputError)
  assert.equal(adapterFor('qwen3-asr').languageSensitive, false)
  assert.equal(QWEN3_LANGUAGE_NAMES.zh, 'Chinese')
})

test('Parakeet configuration matches the documented literal with nemo_transducer', () => {
  const config = configureDefault('parakeet', { threads: 3 })
  assert.deepEqual(config, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: '/models/encoder.int8.onnx',
        decoder: '/models/decoder.int8.onnx',
        joiner: '/models/joiner.int8.onnx',
      },
      tokens: '/models/tokens.txt',
      numThreads: 3,
      provider: 'cpu',
      modelType: 'nemo_transducer',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  })
})

test('GigaAM configuration matches the documented literal (fp32 decoder/joiner)', () => {
  const config = configureDefault('giga-am', { threads: 3 })
  assert.deepEqual(config, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: '/models/encoder.int8.onnx',
        decoder: '/models/decoder.onnx',
        joiner: '/models/joiner.onnx',
      },
      tokens: '/models/tokens.txt',
      numThreads: 3,
      provider: 'cpu',
      modelType: 'nemo_transducer',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  })
})

test('FireRedASR2 configuration matches the documented literal', () => {
  const config = configureDefault('firered-asr', { threads: 2 })
  assert.deepEqual(config, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      fireRedAsrCtc: { model: '/models/model.int8.onnx' },
      tokens: '/models/tokens.txt',
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  })
})

test('X-ASR streaming configuration matches the documented literal', () => {
  const config = configureDefault('x-asr', { threads: 2 })
  assert.deepEqual(config, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: '/models/encoder-480ms.onnx',
        decoder: '/models/decoder-480ms.onnx',
        joiner: '/models/joiner-480ms.onnx',
      },
      tokens: '/models/tokens.txt',
      numThreads: 2,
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
  })
})

test('configure is a pure function of the resolved paths and options', () => {
  const variant = defaultVariant('sensevoice')
  const first = pathsOf(variant)
  const second = { ...first }
  const a = adapterFor('sensevoice').configure(first, { threads: 2, language: 'zh' })
  const b = adapterFor('sensevoice').configure(second, { threads: 2, language: 'zh' })
  assert.deepEqual(a, b)
  assert.deepEqual(first, pathsOf(variant))
  assert.throws(() => adapterFor('sensevoice').configure({}, {}), AdapterInputError)
  assert.throws(() => adapterFor('qwen3-asr').configure({}, {}), AdapterInputError)
})

test('Qwen3-ASR cleanup strips the model scaffold only', () => {
  assert.equal(sanitizeQwen3('<|im_start|>language Chinese<asr_text>你好世界<|im_end|>'), '你好世界')
  assert.equal(sanitizeQwen3('  plain text  '), 'plain text')
  assert.equal(sanitizeQwen3('language English<asr_text>hello'), 'hello')
  assert.equal(sanitizeQwen3('<|im_start|>language English<asr_text>hello world<|im_end|>'), 'hello world')
})

test('FireRedASR2 cleanup drops silence markers and collapses whitespace', () => {
  assert.equal(sanitizeFireRed('你好<sil>世界'), '你好世界')
  assert.equal(sanitizeFireRed('  hello   world <SIL> '), 'hello world')
  assert.equal(sanitizeFireRed('<sil><sil>'), '')
})

test('X-ASR cleanup normalizes spacing between scripts', () => {
  assert.equal(sanitizeXAsr('你 好 世 界'), '你好世界')
  assert.equal(sanitizeXAsr('hello   world'), 'hello world')
  assert.equal(sanitizeXAsr('你好 world 世界'), '你好 world 世界')
  assert.equal(sanitizeXAsr(''), '')
})

test('chunk joining inserts spaces only at word or sentence boundaries', () => {
  assert.equal(joinChunkTexts(['你好', '世界']), '你好世界')
  assert.equal(joinChunkTexts(['hello', 'world']), 'hello world')
  assert.equal(joinChunkTexts(['hello,', 'world']), 'hello, world')
  assert.equal(joinChunkTexts(['你好', 'world']), '你好world')
  assert.equal(joinChunkTexts(['hello', '世界']), 'hello世界')
  assert.equal(joinChunkTexts(['  ', '你好', '  ']), '你好')
  assert.equal(joinChunkTexts([]), '')
  assert.equal(joinChunkTexts(['один', 'два']), 'один два')
})

test('long recordings are segmented above the documented 24 s limit', () => {
  assert.equal(LONG_AUDIO_SECONDS, 24)
})
