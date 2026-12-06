/**
 * Catalog invariants for the seven local sherpa-onnx families.
 *
 * The catalog is the single source of truth for what the settings page advertises and what the
 * installer downloads. Every fact asserted here comes from the authoritative implementation
 * reference `docs/research/local-models.md` (family tables in §2–§8 and the machine-readable
 * appendix F): family/variant identity, file lists, byte counts, SHA-256 digests, pinned download
 * revisions and the derived runtime/segmentation policy. A change to a download source or a
 * variant must update that document first and the catalog second.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { LOCAL_MODELS, SHARED_ASSETS } from '../packages/core/lib/catalog/local.js'

/** Seven families in the order the reference lists them. */
const FAMILIES = ['sensevoice', 'funasr-nano', 'qwen3-asr', 'parakeet', 'giga-am', 'firered-asr', 'x-asr']

/** Variant ids per family, in the reference order. */
const VARIANTS = {
  sensevoice: ['small-int8', 'small-full'],
  'funasr-nano': ['nano-int8', 'mlt-int8'],
  'qwen3-asr': ['qwen3-0.6b-int8', 'qwen3-1.7b-int8'],
  parakeet: ['0.6b-v2-int8', '0.6b-v3-int8'],
  'giga-am': ['giga-v3'],
  'firered-asr': ['ctc-int8'],
  'x-asr': ['x-asr-480ms'],
}

/** Default variant per family. */
const DEFAULTS = {
  sensevoice: 'small-int8',
  'funasr-nano': 'nano-int8',
  'qwen3-asr': 'qwen3-0.6b-int8',
  parakeet: '0.6b-v3-int8',
  'giga-am': 'giga-v3',
  'firered-asr': 'ctc-int8',
  'x-asr': 'x-asr-480ms',
}

/** Families that decode with an OnlineRecognizer (everything else is offline). */
const ONLINE_FAMILIES = new Set(['x-asr'])

/** Segmented-decode policies derived from the family sections. */
const SEGMENTATIONS = {
  sensevoice: 'vad-long',
  'funasr-nano': 'vad',
  'qwen3-asr': 'vad',
  parakeet: 'whole',
  'giga-am': 'vad',
  'firered-asr': 'vad-long',
  'x-asr': 'streaming',
}

/** Download origins that may appear in a record. */
const KNOWN_ORIGINS = new Set(['https://huggingface.co', 'https://hf-mirror.com', 'https://github.com'])

/** A fixed HuggingFace revision in a per-file URL path. */
const PINNED_REVISION = /\/resolve\/[0-9a-f]{40}\//

/** Portable relative path segments (never absolute, never escaping the variant directory). */
const SAFE_SEGMENTS = /^(?![A-Za-z]:)[^\\]+$/

/**
 * @param {string} relativePath - catalog-relative path.
 * @returns {string} the basename.
 */
function basenameOf(relativePath) {
  return relativePath.split('/').pop()
}

test('catalog lists exactly the seven documented families and eleven variants', () => {
  assert.deepEqual(LOCAL_MODELS.map((model) => model.family), FAMILIES)
  assert.deepEqual(LOCAL_MODELS.map((model) => model.id), FAMILIES.map((family) => `bvi-local-${family}`))
  const totalVariants = LOCAL_MODELS.reduce((sum, model) => sum + model.variants.length, 0)
  const totalFiles = LOCAL_MODELS.reduce((sum, model) => sum + model.variants.reduce((files, variant) => files + variant.files.length, 0), 0)
  assert.equal(totalVariants, 11)
  assert.equal(totalFiles, 46)
  for (const model of LOCAL_MODELS) {
    assert.deepEqual(model.variants.map((variant) => variant.id), VARIANTS[model.family], `${model.family} variants`)
    assert.equal(model.defaultVariant, DEFAULTS[model.family], `${model.family} default variant`)
  }
})

test('every record carries complete official-seam metadata', () => {
  for (const model of LOCAL_MODELS) {
    assert.equal(model.location, 'host-local')
    assert.equal(model.id, `bvi-local-${model.family}`)
    assert.equal(typeof model.name.zh, 'string')
    assert.ok(model.name.zh.length > 0, `${model.family} zh name`)
    assert.equal(typeof model.name.en, 'string')
    assert.ok(model.name.en.length > 0, `${model.family} en name`)
    assert.ok(model.languages.includes('auto'), `${model.family} advertises auto detection`)
    for (const language of model.languages) {
      if (language === 'auto') continue
      assert.match(language, /^[a-z]{2,3}$/, `${model.family} language code ${language}`)
    }
    assert.match(model.docs, /^https:\/\//)
    assert.deepEqual(Object.keys(model.runtime).sort(), ['kind', 'segmentation', 'threads', 'vad'].sort())
    assert.equal(model.runtime.kind, ONLINE_FAMILIES.has(model.family) ? 'online' : 'offline')
    assert.equal(model.runtime.segmentation, SEGMENTATIONS[model.family])
    assert.ok(['none', 'silero'].includes(model.runtime.vad), `${model.family} runtime.vad vocabulary`)
    if (model.runtime.vad === 'silero') {
      assert.notEqual(model.runtime.segmentation, 'whole', `${model.family} silero VAD families decode in segments`)
    }
    assert.ok(Number.isSafeInteger(model.runtime.threads) && model.runtime.threads > 0)
    assert.deepEqual(Object.keys(model.setupEstimate).sort(), ['expectedMemoryBytes', 'maximumMinutes', 'minimumMinutes', 'recommendedDiskBytes'])
    for (const [key, value] of Object.entries(model.setupEstimate)) {
      assert.ok(Number.isFinite(value) && value > 0, `${model.family} setupEstimate.${key}`)
    }
    assert.ok(model.setupEstimate.minimumMinutes <= model.setupEstimate.maximumMinutes)
    assert.ok(Array.isArray(model.downloadSources) && model.downloadSources.length > 0, `${model.family} download sources`)
    for (const source of model.downloadSources) {
      assert.ok(KNOWN_ORIGINS.has(source), `${model.family} unknown download source ${source}`)
    }
  }
})

test('every variant declares a complete, self-consistent file list', () => {
  for (const model of LOCAL_MODELS) {
    assert.ok(model.variants.length > 0)
    for (const variant of model.variants) {
      assert.match(variant.id, /^[a-z0-9][a-z0-9.-]*$/, `${model.family} variant id`)
      assert.ok(variant.label.zh.length > 0 && variant.label.en.length > 0, `${model.family}/${variant.id} label`)
      assert.ok(Number.isSafeInteger(variant.bytes) && variant.bytes > 0, `${model.family}/${variant.id} bytes`)
      const fileBytes = variant.files.reduce((sum, file) => sum + file.bytes, 0)
      assert.equal(variant.bytes, fileBytes, `${model.family}/${variant.id} bytes cover every file`)
      const seen = new Set()
      for (const file of variant.files) {
        assert.equal(typeof file.relativePath, 'string')
        assert.ok(file.relativePath.length > 0)
        const segments = file.relativePath.split('/')
        for (const segment of segments) {
          assert.match(segment, SAFE_SEGMENTS, `${model.family}/${variant.id} path segment ${segment}`)
          assert.notEqual(segment, '..')
          assert.notEqual(segment, '.')
        }
        assert.equal(file.name, basenameOf(file.relativePath), `${model.family}/${variant.id} basename`)
        assert.ok(Number.isSafeInteger(file.bytes) && file.bytes > 0, `${model.family}/${variant.id}/${file.relativePath} bytes`)
        assert.match(file.sha256, /^[0-9a-f]{64}$/, `${model.family}/${variant.id}/${file.relativePath} sha256`)
        assert.ok(!seen.has(file.relativePath), `${model.family}/${variant.id} duplicate ${file.relativePath}`)
        seen.add(file.relativePath)
      }
      if (variant.archive !== undefined) {
        for (const file of variant.files) {
          assert.equal(file.url, undefined, `${model.family}/${variant.id}/${file.relativePath} archive variant must not use a per-file URL`)
          assert.equal(file.mirrorURL, undefined)
        }
        const archive = variant.archive
        assert.match(archive.url, /^https:\/\//)
        assert.ok(Number.isSafeInteger(archive.bytes) && archive.bytes > 0)
        assert.match(archive.sha256, /^[0-9a-f]{64}$/)
        const layout = archive.innerLayout
        assert.deepEqual(Object.keys(layout).sort(), variant.files.map((file) => file.relativePath).sort(), `${model.family}/${variant.id} innerLayout covers every file`)
        const archivePaths = Object.values(layout)
        assert.equal(new Set(archivePaths).size, archivePaths.length)
        for (const [target, archivePath] of Object.entries(layout)) {
          assert.ok(target === archivePath || archivePath.endsWith(`/${target}`), `${model.family}/${variant.id} ${target} maps into ${archivePath}`)
          assert.ok(!archivePath.startsWith('/') && !archivePath.includes('..'), `${model.family}/${variant.id} unsafe archive path ${archivePath}`)
        }
      } else {
        assert.ok(variant.files.length > 0)
        for (const file of variant.files) {
          assert.match(file.url, /^https:\/\//, `${model.family}/${variant.id}/${file.relativePath} url`)
          assert.match(file.url, PINNED_REVISION, `${model.family}/${variant.id}/${file.relativePath} pinned revision`)
          assert.doesNotMatch(file.url, /\/(?:main|master|latest)\//, `${model.family}/${variant.id}/${file.relativePath} floating revision`)
          assert.match(file.mirrorURL, /^https:\/\/hf-mirror\.com\//, `${model.family}/${variant.id}/${file.relativePath} mirror`)
          assert.match(file.mirrorURL, PINNED_REVISION, `${model.family}/${variant.id}/${file.relativePath} mirror keeps the pinned revision`)
          assert.equal(new URL(file.mirrorURL).pathname, new URL(file.url).pathname, `${model.family}/${variant.id}/${file.relativePath} mirror path`)
        }
      }
    }
  }
})

test('download revisions and integrity digests match the reference data', () => {
  const senseVoice = LOCAL_MODELS.find((model) => model.family === 'sensevoice')
  const smallInt8 = senseVoice.variants.find((variant) => variant.id === 'small-int8')
  assert.deepEqual(smallInt8.files.map((file) => [file.relativePath, file.bytes, file.sha256]), [
    ['model.int8.onnx', 239_233_841, 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'],
    ['tokens.txt', 315_894, 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'],
  ])
  assert.equal(smallInt8.bytes, 239_549_735)
  assert.equal(senseVoice.variants.find((variant) => variant.id === 'small-full').bytes, 937_933_072)

  const funasr = LOCAL_MODELS.find((model) => model.family === 'funasr-nano')
  const mlt = funasr.variants.find((variant) => variant.id === 'mlt-int8')
  assert.equal(mlt.files.length, 6)
  assert.deepEqual(mlt.files.map((file) => file.relativePath), [
    'encoder_adaptor.int8.onnx', 'llm.int8.onnx', 'embedding.int8.onnx',
    'Qwen3-0.6B/tokenizer.json', 'Qwen3-0.6B/merges.txt', 'Qwen3-0.6B/vocab.json',
  ])
  assert.deepEqual(mlt.files.map((file) => file.bytes), [237_792_749, 600_356_593, 155_583_106, 11_422_654, 1_671_853, 2_776_833])
  assert.equal(mlt.files[0].sha256, '0ccd6c75ffe07d724921fd0787389479c3ae8d84e60f55508f43d87c0f02bc85')
  assert.equal(mlt.archive.sha256, '2e162c110b3fbf74cd68c015b5fe7e094b1161a43bc90ae1ded34792e42eff41')
  assert.equal(mlt.archive.bytes, 757_411_929)

  const qwen = LOCAL_MODELS.find((model) => model.family === 'qwen3-asr')
  const qwen17 = qwen.variants.find((variant) => variant.id === 'qwen3-1.7b-int8')
  assert.equal(qwen17.files.length, 6)
  assert.equal(qwen17.bytes, 2_403_854_863)
  assert.equal(qwen17.archive.bytes, 2_065_065_691)
  assert.equal(qwen17.archive.sha256, '785d5fbed4c1aeb4d68b9ba6fc43564f4887aef21acb7b5482e23d37dbb3af1a')
  assert.deepEqual(qwen17.files.map((file) => file.relativePath), [
    'conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx',
    'tokenizer/merges.txt', 'tokenizer/vocab.json', 'tokenizer/tokenizer_config.json',
  ])

  const xasr = LOCAL_MODELS.find((model) => model.family === 'x-asr')
  const xasrVariant = xasr.variants[0]
  assert.deepEqual(xasrVariant.files.map((file) => [file.relativePath, file.bytes]), [
    ['tokens.txt', 58_806],
    ['encoder-480ms.onnx', 592_968_361],
    ['decoder-480ms.onnx', 11_309_084],
    ['joiner-480ms.onnx', 10_260_467],
  ])
  assert.equal(xasrVariant.bytes, 614_596_718)
  assert.equal(xasr.runtime.kind, 'online')

  const parakeet = LOCAL_MODELS.find((model) => model.family === 'parakeet')
  assert.deepEqual(parakeet.variants.map((variant) => variant.bytes), [661_288_526, 670_576_784])
  const giga = LOCAL_MODELS.find((model) => model.family === 'giga-am')
  assert.equal(giga.variants[0].bytes, 231_897_202)
  const firered = LOCAL_MODELS.find((model) => model.family === 'firered-asr')
  assert.equal(firered.variants[0].bytes, 775_940_592)

  const totals = LOCAL_MODELS.flatMap((model) => model.variants.map((variant) => variant.bytes))
  assert.equal(totals.reduce((sum, bytes) => sum + bytes, 0), 9_541_861_688)
})

test('shared assets describe the Silero VAD and optional punctuation models', () => {
  const vad = SHARED_ASSETS.vad
  assert.equal(vad.name, 'silero_vad.onnx')
  assert.equal(vad.bytes, 1_807_522)
  assert.match(vad.sha256, /^[0-9a-f]{64}$/)
  assert.match(vad.url, PINNED_REVISION)
  assert.equal(new URL(vad.mirrorURL).pathname, new URL(vad.url).pathname)
  assert.ok(vad.downloadSources.length >= 2)

  const punctuation = SHARED_ASSETS.punctuation
  assert.equal(punctuation.defaultVariant, 'punct-int8')
  assert.deepEqual(punctuation.variants.map((variant) => variant.id), ['punct-int8', 'punct-fp32'])
  for (const variant of punctuation.variants) {
    assert.ok(Number.isSafeInteger(variant.bytes) && variant.bytes > 0)
    assert.equal(variant.files.reduce((sum, file) => sum + file.bytes, 0), variant.bytes)
    for (const file of variant.files) {
      assert.match(file.sha256, /^[0-9a-f]{64}$/)
      assert.ok(Number.isSafeInteger(file.bytes) && file.bytes > 0)
    }
  }
  const int8 = punctuation.variants.find((variant) => variant.id === 'punct-int8')
  assert.equal(int8.archive.bytes, 62_029_226)
  assert.equal(int8.archive.sha256, '3b5e433908e8a9837ceb6a86d3f8d2454d4ea149531d2c92c90a2b92a87f427d')
  const fp32 = punctuation.variants.find((variant) => variant.id === 'punct-fp32')
  for (const file of fp32.files) assert.match(file.url, PINNED_REVISION)
})

test('only X-ASR declares the live streaming extension', () => {
  const streaming = LOCAL_MODELS.filter((model) => model.streaming === true)
  assert.deepEqual(streaming.map((model) => model.family), ['x-asr'], 'exactly the X-ASR family streams')
  for (const model of LOCAL_MODELS) {
    if (model.family === 'x-asr') continue
    assert.ok(
      model.streaming === undefined || model.streaming === false,
      `${model.family} must not declare streaming`,
    )
  }
  const xasr = streaming[0]
  assert.equal(xasr.runtime.kind, 'online')
  assert.equal(xasr.runtime.segmentation, 'streaming')
  assert.ok(xasr.languages.includes('auto'))
})
