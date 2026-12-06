/**
 * Catalog invariants: the metadata shared by the settings page and the cloud row must stay
 * in sync with the 14 documented vendors, and joining it with the adapters must yield the
 * runtime descriptors the official provider factory accepts.
 *
 * All facts asserted here come from docs/research/cloud-providers.md (the authoritative
 * interface reference); changes must update that document first.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { CLOUD_CATALOG } from '../packages/core/lib/catalog/cloud.js'
import { createCloudProvider } from '../packages/core/lib/cloud-provider.js'
import { CLOUD_DESCRIPTORS, createCloudDescriptors, getCloudDescriptor } from '../packages/cloud/lib/catalog.js'
import { apply, inject, name } from '../packages/cloud/lib/index.js'

/** Vendor order of docs/research/cloud-providers.md §0.1. */
const VENDORS = [
  'siliconflow', 'volc', 'elevenlabs', 'openai', 'openrouter', 'dashscope', 'deepseek',
  'gemini', 'mimo', 'tencent', 'soniox', 'stepaudio', 'zhipu', 'cohere',
]

/** Environment fallback names from §1.2/§17 (one per credential field). */
const CREDENTIAL_ENV = {
  siliconflow: { apiKey: 'SILICONFLOW_API_KEY' },
  volc: { apiKey: 'VOLCENGINE_API_KEY' },
  elevenlabs: { apiKey: 'ELEVENLABS_API_KEY' },
  openai: { apiKey: 'OPENAI_API_KEY' },
  openrouter: { apiKey: 'OPENROUTER_API_KEY' },
  dashscope: { apiKey: 'DASHSCOPE_API_KEY' },
  deepseek: { apiKey: 'DEEPSEEK_API_KEY' },
  gemini: { apiKey: 'GEMINI_API_KEY' },
  mimo: { apiKey: 'MIMO_API_KEY' },
  tencent: {
    appId: 'TENCENT_ASR_APP_ID',
    secretId: 'TENCENT_ASR_SECRET_ID',
    secretKey: 'TENCENT_ASR_SECRET_KEY',
  },
  soniox: { apiKey: 'SONIOX_API_KEY' },
  stepaudio: { apiKey: 'STEPFUN_API_KEY' },
  zhipu: { apiKey: 'ZHIPU_API_KEY' },
  cohere: { apiKey: 'COHERE_API_KEY' },
}

/** Every vendor advertises the two codes a Chinese/English user needs most. */
const REQUIRED_LANGUAGES = ['zh', 'en']

const byVendor = new Map(CLOUD_CATALOG.map((record) => [record.vendor, record]))

test('catalog lists exactly the 14 documented vendors', () => {
  assert.deepEqual(CLOUD_CATALOG.map((record) => record.vendor), VENDORS)
  assert.deepEqual(CLOUD_CATALOG.map((record) => record.id), VENDORS.map((vendor) => `bvi-cloud-${vendor}`))
})

test('every record is a complete official-seam metadata record', () => {
  for (const record of CLOUD_CATALOG) {
    assert.equal(record.id, `bvi-cloud-${record.vendor}`)
    assert.equal(record.location, 'cloud')
    assert.equal(typeof record.name.zh, 'string')
    assert.ok(record.name.zh.length > 0, `${record.vendor} zh name`)
    assert.equal(typeof record.name.en, 'string')
    assert.ok(record.name.en.length > 0, `${record.vendor} en name`)
    assert.match(record.docs, /^https:\/\//, record.vendor)
    assert.deepEqual(record.info, {
      id: record.id,
      name: record.name.zh,
      location: 'cloud',
      languages: record.languages,
    })
    assert.ok(Array.isArray(record.languages) && record.languages.length > 0, `${record.vendor} languages`)
    assert.equal(new Set(record.languages).size, record.languages.length, `${record.vendor} duplicate language`)
    for (const language of record.languages) assert.equal(typeof language, 'string')
    assert.ok(Array.isArray(record.env) && record.env.length > 0, `${record.vendor} env`)
    for (const envName of record.env) assert.match(envName, /^[A-Z][A-Z0-9_]*$/, `${record.vendor} ${envName}`)
  }
})

test('every form field is well formed and the settings page can render it', () => {
  const allowedTypes = new Set(['secret', 'url', 'text', 'select'])
  for (const record of CLOUD_CATALOG) {
    assert.ok(Array.isArray(record.fields) && record.fields.length > 0, `${record.vendor} fields`)
    const keys = new Set()
    for (const field of record.fields) {
      assert.equal(typeof field.key, 'string')
      assert.ok(!keys.has(field.key), `${record.vendor} duplicate field ${field.key}`)
      keys.add(field.key)
      assert.ok(allowedTypes.has(field.type), `${record.vendor}.${field.key} type ${field.type}`)
      assert.equal(typeof field.label.zh, 'string')
      assert.equal(typeof field.label.en, 'string')
      if (field.default !== undefined) assert.equal(typeof field.default, 'string', `${record.vendor}.${field.key} default`)
      if (field.env !== undefined) assert.ok(record.env.includes(field.env), `${record.vendor}.${field.key} env must be declared`)
      if (field.type === 'select') {
        assert.ok(Array.isArray(field.options) && field.options.length > 0, `${record.vendor}.${field.key} options`)
        for (const option of field.options) {
          assert.equal(typeof option.value, 'string')
          assert.equal(typeof option.label, 'object')
          assert.equal(typeof option.label.zh, 'string')
        }
        assert.ok(field.options.some((option) => option.value === field.default), `${record.vendor}.${field.key} default is an option`)
      }
    }
  }
})

test('credential fields match the documented environment variables and requiredness', () => {
  for (const [vendor, credentials] of Object.entries(CREDENTIAL_ENV)) {
    const record = byVendor.get(vendor)
    assert.ok(record, vendor)
    for (const [key, envName] of Object.entries(credentials)) {
      const field = record.fields.find((candidate) => candidate.key === key)
      assert.ok(field, `${vendor} field ${key}`)
      assert.equal(field.type, 'secret', `${vendor}.${key} must be secret`)
      assert.equal(field.env, envName, `${vendor}.${key} env`)
      assert.ok(record.env.includes(envName), `${vendor} env list must include ${envName}`)
      // Every credential is mandatory except the Volc one-of pair and the OpenAI key, which is
      // optional so `bvi-cloud-openai` can address a keyless self-hosted gateway (v0.2).
      if (vendor !== 'volc' && vendor !== 'openai') assert.equal(field.required, true, `${vendor}.${key} must be required`)
    }
  }
  // Volc supports two mutually exclusive console generations, so neither scheme is solely
  // required; the adapter refuses the request when neither is configured.
  const volc = byVendor.get('volc')
  assert.equal(volc.fields.filter((field) => field.required === true).length, 0)
  assert.deepEqual(volc.fields.filter((field) => field.type === 'secret').map((field) => field.key), ['apiKey', 'appKey', 'accessKey'])
  assert.equal(volc.fields.find((field) => field.key === 'accessKey').env, 'VOLCENGINE_ACCESS_KEY')
  // Cohere is the only vendor that cannot detect the language: a concrete default is needed.
  const cohere = byVendor.get('cohere')
  assert.equal(cohere.defaultLanguage, 'zh')
  assert.ok(cohere.languages.includes(cohere.defaultLanguage))
  assert.equal(cohere.fields.find((field) => field.key === 'defaultLanguage').default, 'zh')
})

test('OpenAI doubles as the keyless OpenAI-compatible self-hosted entry', () => {
  const openai = byVendor.get('openai')
  assert.deepEqual(openai.name, { zh: 'OpenAI / OpenAI 兼容服务', en: 'OpenAI / OpenAI-compatible' })
  assert.equal(openai.info.name, openai.name.zh)
  assert.equal(openai.info.id, 'bvi-cloud-openai')
  // The key is optional and the label tells self-hosting users it may stay blank.
  const apiKey = openai.fields.find((field) => field.key === 'apiKey')
  assert.equal(apiKey.type, 'secret')
  assert.equal(apiKey.env, 'OPENAI_API_KEY')
  assert.equal(apiKey.required, undefined)
  assert.deepEqual(apiKey.label, {
    zh: 'API Key（自部署服务可留空）',
    en: 'API key (blank for self-hosted)',
  })
  // Endpoint and model stay editable so the record also addresses a compatible gateway.
  const baseURL = openai.fields.find((field) => field.key === 'baseURL')
  assert.equal(baseURL.type, 'url')
  assert.equal(baseURL.default, 'https://api.openai.com/v1')
  assert.notEqual(baseURL.required, true)
  const model = openai.fields.find((field) => field.key === 'model')
  assert.equal(model.type, 'text')
  assert.notEqual(model.required, true)
  // Only Volc (one-of legacy pair) and OpenAI expose no required credential; the rest still do.
  for (const record of CLOUD_CATALOG) {
    if (record.vendor === 'volc' || record.vendor === 'openai') continue
    assert.ok(
      record.fields.some((field) => field.type === 'secret' && field.required === true),
      `${record.id} must keep a required credential`,
    )
  }
  // The runtime descriptor keeps the same optionality, so the core factory will not reject it.
  const descriptor = getCloudDescriptor('bvi-cloud-openai')
  assert.equal(descriptor.fields.find((field) => field.key === 'apiKey').required, undefined)
  assert.equal(CLOUD_CATALOG.length, 14)
})

test('exactly the six reference-backed vendors declare realtime streaming', () => {
  const streaming = CLOUD_CATALOG.filter((record) => record.streaming === true).map((record) => record.vendor).sort()
  assert.deepEqual(streaming, ['dashscope', 'elevenlabs', 'openai', 'soniox', 'tencent', 'volc'].sort())
  for (const record of CLOUD_CATALOG) {
    if (record.streaming !== true) {
      assert.notEqual(record.streaming, false, `${record.vendor}: absence, not false, is the batch-only marker`)
      continue
    }
    // A streaming vendor version-pins its realtime model/resource through a form field so the
    // settings page can show (and the user can override) what the live channel will use.
    assert.ok(
      record.fields.some((field) => field.key === 'streamModel' || field.key === 'streamResourceId' || field.key === 'engineType'),
      `${record.vendor} must expose its streaming model/resource`,
    )
  }
  // The joined descriptors carry the protocol module only for streaming vendors.
  for (const descriptor of CLOUD_DESCRIPTORS) {
    if (descriptor.streaming === true) {
      assert.equal(typeof descriptor.streamingAdapter?.createStreamSession, 'function', descriptor.id)
    } else {
      assert.equal(descriptor.streamingAdapter, undefined, descriptor.id)
    }
  }
})

test('languages follow each vendor’s real capabilities, not a universal list', () => {
  for (const record of CLOUD_CATALOG) {
    for (const language of REQUIRED_LANGUAGES) {
      assert.ok(record.languages.includes(language), `${record.vendor} should advertise ${language}`)
    }
  }
  // Cohere has no auto detection: advertising auto would pass the registry check and then
  // always fail at the vendor, so the list must not contain it.
  assert.ok(!byVendor.get('cohere').languages.includes('auto'))
  assert.equal(byVendor.get('cohere').languages[0], 'zh', 'Cohere default language should be zh')
  // MiMo's asr_options.language accepts exactly auto/zh/en.
  assert.deepEqual(byVendor.get('mimo').languages, ['auto', 'zh', 'en'])
  // The synchronous StepAudio endpoint has no language field and the models are zh/en.
  assert.deepEqual(byVendor.get('stepaudio').languages, ['auto', 'zh', 'en'])
  // Tencent expresses languages as engines and does not offer it/ru/pt-less engines here.
  const tencent = byVendor.get('tencent').languages
  for (const language of ['zh', 'yue', 'en', 'ja', 'ko', 'auto']) assert.ok(tencent.includes(language), `tencent ${language}`)
  for (const language of ['it', 'ru']) assert.ok(!tencent.includes(language), `tencent should not advertise ${language}`)
  // Soniox has no dedicated yue code and uses tl instead of fil.
  const soniox = byVendor.get('soniox').languages
  assert.ok(!soniox.includes('yue'))
  assert.ok(!soniox.includes('fil'))
  assert.ok(soniox.includes('tl'))
  // Zed-style short lists stay short: OpenRouter only claims its default model's subset.
  assert.equal(byVendor.get('openrouter').languages.length, 13)
})

test('createCloudDescriptors joins each metadata record with its adapter', () => {
  const descriptors = createCloudDescriptors()
  assert.equal(descriptors.length, CLOUD_CATALOG.length)
  for (const [index, descriptor] of descriptors.entries()) {
    const record = CLOUD_CATALOG[index]
    assert.equal(descriptor.id, record.id)
    assert.deepEqual(descriptor.name, record.name)
    assert.deepEqual(descriptor.languages, record.languages)
    assert.deepEqual(descriptor.fields, record.fields)
    assert.deepEqual(descriptor.info, record.info)
    assert.equal(descriptor.docs, record.docs)
    assert.deepEqual(descriptor.env, record.env)
    const hasSingleRequest = typeof descriptor.buildRequest === 'function' && typeof descriptor.parseResponse === 'function'
    const hasExecute = typeof descriptor.execute === 'function'
    assert.ok(hasSingleRequest !== hasExecute, `${descriptor.id} must have exactly one execution shape`)
    if (descriptor.vendor === 'soniox') {
      assert.ok(hasExecute, 'soniox needs the multi-step execute() shape')
    } else {
      assert.ok(hasSingleRequest, `${descriptor.id} uses one request`)
    }
    // The joined descriptor must be accepted by the core factory.
    const provider = createCloudProvider(descriptor, { readConfig: async () => ({ providers: {} }), env: {} })
    assert.equal(provider.info.id, descriptor.id)
    assert.equal(provider.info.location, 'cloud')
    assert.deepEqual(provider.info.languages, descriptor.languages)
    assert.equal(typeof provider.transcribe, 'function')
  }
})

test('getCloudDescriptor looks records up by id', () => {
  assert.equal(getCloudDescriptor('bvi-cloud-openai').vendor, 'openai')
  assert.equal(getCloudDescriptor('bvi-cloud-soniox').vendor, 'soniox')
  assert.equal(getCloudDescriptor('bvi-cloud-unknown'), undefined)
  assert.equal(new Set(CLOUD_DESCRIPTORS.map((descriptor) => descriptor.id)).size, 14)
})

test('the cloud row registers every provider through ctx.effect and cleans up', async () => {
  assert.equal(name, 'bvi-cloud')
  assert.deepEqual(inject, ['speechToText'])

  const registrations = []
  const effects = []
  const logs = []
  const ctx = {
    get(service) {
      return service === 'dshHomePath' ? (...segments) => `/tmp/dsh-home/${segments.join('/')}` : undefined
    },
    logger() {
      return { info: (...args) => logs.push(args) }
    },
    effect(execute, label) {
      effects.push({ execute, label })
    },
    speechToText: {
      register(provider) {
        registrations.push(provider)
        return async () => {
          provider.unregistered = true
        }
      },
    },
  }

  apply(ctx, undefined)
  assert.equal(effects.length, CLOUD_DESCRIPTORS.length)
  // Cordis calls `execute` immediately; recording the returned disposers mirrors that.
  const disposers = effects.map((effect) => effect.execute())
  assert.equal(disposers.length, CLOUD_DESCRIPTORS.length)
  assert.deepEqual(registrations.map((provider) => provider.info.id), CLOUD_DESCRIPTORS.map((descriptor) => descriptor.id))
  // The realtime extension is attached only where the catalog advertises streaming, so the
  // service never offers /stream/start for a batch-only vendor.
  assert.deepEqual(
    registrations.filter((provider) => provider.bviStreaming !== undefined).map((provider) => provider.info.id).sort(),
    CLOUD_DESCRIPTORS.filter((descriptor) => descriptor.streaming === true).map((descriptor) => descriptor.id).sort(),
  )
  assert.deepEqual(effects.map((effect) => effect.label), CLOUD_DESCRIPTORS.map((descriptor) => `bvi-cloud: ${descriptor.id}`))
  assert.equal(logs.length, CLOUD_DESCRIPTORS.length)

  // The returned disposer must hit the registry disposer (Cordis reverses cleanup order).
  for (const dispose of disposers) await dispose()
  for (const provider of registrations) assert.equal(provider.unregistered, true)
})
