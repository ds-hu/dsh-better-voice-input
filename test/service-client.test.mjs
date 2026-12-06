/**
 * Settings page contract: the browser entry stays a classic lazy-CJS module that only requires
 * React, registers the bundle configuration slot, injects theme-token styles and drives the
 * same-origin service API. The harness renders the page through a minimal React hook runtime and
 * a fetch stub, so the sections, the interactions and the polling lifecycle are covered without
 * a browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import {
  createContextStub,
  createDocumentStub,
  createFakeTimers,
  createFetchStub,
  createReactRuntime,
  dictionaryParity,
  loadClientModule,
  staticContract,
  flush,
  root,
} from './client-harness.mjs'

const CLIENT = join(root, 'packages/service/lib/client.js')
const BUNDLE = '@ds-hu/dsh-better-voice-input'
const NS = 'better-voice-input'
const API_BASE = '/api/better-voice-input'

/** The `/state` document the service row answers (`docs/CONTRACTS.md`). */
const STATE = {
  ok: true,
  dependency: { speechToText: true },
  providers: [
    {
      id: 'bvi-cloud-openai',
      name: 'OpenAI 语音识别',
      location: 'cloud',
      languages: ['auto', 'zh', 'en'],
      preparation: { phase: 'ready' },
    },
    {
      id: 'bvi-local-sensevoice',
      name: 'SenseVoice 本地识别',
      location: 'host-local',
      languages: ['auto', 'zh', 'en'],
      preparation: { phase: 'ready' },
    },
  ],
  selection: { providerId: 'bvi-cloud-openai', language: 'zh' },
  config: {
    'bvi-cloud-openai': {
      configured: true,
      fields: { apiKey: 'sk-…1234', baseURL: 'https://api.openai.com/v1', model: 'gpt-transcribe' },
    },
  },
  cloud: [
    {
      id: 'bvi-cloud-openai',
      name: { zh: 'OpenAI 语音识别', en: 'OpenAI speech recognition' },
      languages: ['auto', 'zh', 'en'],
      env: ['OPENAI_API_KEY'],
      docs: 'https://platform.openai.com/docs/guides/speech-to-text',
      configured: true,
      fields: [
        {
          key: 'apiKey',
          type: 'secret',
          required: true,
          env: 'OPENAI_API_KEY',
          label: { zh: 'API Key', en: 'API key' },
        },
        { key: 'baseURL', type: 'url', default: 'https://api.openai.com/v1', label: { zh: '服务地址', en: 'Base URL' } },
        { key: 'model', type: 'text', label: { zh: '模型', en: 'Model' } },
        {
          key: 'mode',
          type: 'select',
          default: 'fast',
          label: { zh: '模式', en: 'Mode' },
          options: [
            { value: 'fast', label: { zh: '快速', en: 'Fast' } },
            { value: 'accurate', label: { zh: '准确', en: 'Accurate' } },
          ],
        },
      ],
    },
  ],
  local: [
    {
      id: 'bvi-local-sensevoice',
      name: { zh: 'SenseVoice 本地识别', en: 'SenseVoice (local)' },
      languages: ['auto', 'zh', 'en'],
      docs: 'https://example.test/sensevoice',
      variants: [
        { id: 'small-int8', label: { zh: 'Small int8', en: 'Small int8' }, bytes: 239_549_735 },
        { id: 'large-fp32', label: { zh: 'Large fp32', en: 'Large fp32' }, bytes: 900_000_000 },
      ],
      defaultVariant: 'small-int8',
      variant: 'small-int8',
      setupEstimate: {
        recommendedDiskBytes: 1_700_000_000,
        expectedMemoryBytes: 1_200_000_000,
        minimumMinutes: 0.3,
        maximumMinutes: 1.8,
      },
      downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
      install: { phase: 'ready' },
    },
  ],
  preferences: {
    releaseAction: 'insert',
    holdDelayMs: 280,
    cancelDistancePx: 72,
    hintDismissed: false,
    composerHint: true,
  },
  limits: { maxAudioBytes: 4 * 1024 * 1024, maxDurationSeconds: 120 },
}

/**
 * @param {{ state?: any, localeActive?: string, status?: number }} [options] - service fixture.
 * @returns {{
 *   react: any, ctx: any, plugin: any, source: string, fetchStub: any, document: any, timers: any,
 *   render: (props?: Record<string, any>) => Promise<string>,
 * }} browser fixture; `render` resolves after the asynchronous state load settled.
 */
function setupClient(options = {}) {
  const localeActive = options.localeActive ?? 'zh'
  const fetchStub = createFetchStub(async (call) => {
    if (call.method === 'GET' && call.url === `${API_BASE}/state`) {
      if (options.status !== undefined) {
        return { status: options.status, body: { ok: false, code: 'internal', message: 'boom' } }
      }
      return { status: 200, body: structuredClone(options.state ?? STATE) }
    }
    // Mutations echo the current document; the tests assert the request bodies.
    return { status: 200, body: structuredClone(options.state ?? STATE) }
  })
  const react = createReactRuntime()
  const document = createDocumentStub()
  const timers = createFakeTimers()
  const loaded = loadClientModule({ file: CLIENT, react, document, fetch: fetchStub, timers })
  const ctx = createContextStub({ localeActive })
  loaded.plugin.apply(ctx)
  return {
    react,
    ctx,
    plugin: loaded.plugin,
    source: loaded.source,
    fetchStub,
    document,
    timers,
    render: async (props = {}) => {
      react.render(react.createElement(loaded.plugin.__bviTest.SettingsPage, { view: 'page', ...props }))
      await flush()
      return react.text()
    },
  }
}

test('client entry is a classic lazy-CJS module that requires only react', () => {
  const react = createReactRuntime()
  const document = createDocumentStub()
  const timers = createFakeTimers()
  const fetchStub = createFetchStub(async () => ({ status: 200, body: STATE }))
  const loaded = loadClientModule({ file: CLIENT, react, document, fetch: fetchStub, timers })
  const contract = staticContract(loaded)
  assert.equal(contract.id, '@ds-hu/dsh-bvi-service')
  assert.deepEqual(contract.requires, ['react'])
  assert.equal(contract.pluginName, 'bvi-service')
  assert.deepEqual(contract.inject, ['slots', 'locale'])
  assert.equal(typeof loaded.plugin.apply, 'function')
  assert.equal(loaded.source.includes('export '), false, 'a classic script cannot use ESM syntax')
  assert.equal(loaded.source.includes('@deepseek-ai/'), true, 'the official bundle id is used for navigation')
})

test('dictionaries are complete and every key the page uses exists in both languages', () => {
  const { plugin, source } = setupClient()
  const dictionaries = plugin.__bviTest.dictionaries
  const parity = dictionaryParity(dictionaries)
  assert.deepEqual(parity.missingInZh, [])
  assert.deepEqual(parity.missingInEn, [])
  assert.ok(parity.zh.length > 40, `expected a full dictionary, got ${parity.zh.length} keys`)
  for (const key of parity.zh) {
    assert.equal(typeof dictionaries.zh[key], 'string')
    assert.equal(typeof dictionaries.en[key], 'string')
    assert.ok(dictionaries.zh[key].length > 0, `${key} zh value`)
    assert.ok(dictionaries.en[key].length > 0, `${key} en value`)
  }

  // Every key the source translates (direct calls) or maps from an official phase exists.
  const callKeys = new Set()
  const callPattern = /(?:translateFn|translate|localize|\bt)\(\s*'([^']+)'/gu
  let match
  while ((match = callPattern.exec(source)) !== null) callKeys.add(match[1])
  assert.ok(callKeys.size > 40, `expected the page to translate many keys, got ${callKeys.size}`)
  const dottedKeys = new Set()
  const dottedPattern = /'((?:local|cloud|dependency|selection|language|preferences|notes|error|summary)\.[A-Za-z0-9_.]+)'/gu
  while ((match = dottedPattern.exec(source)) !== null) dottedKeys.add(match[1])
  assert.ok(dottedKeys.size > 50, `expected the phase maps to cover many keys, got ${dottedKeys.size}`)
  for (const key of [...callKeys, ...dottedKeys]) {
    assert.ok(key in dictionaries.zh, `zh dictionary is missing ${key}`)
    assert.ok(key in dictionaries.en, `en dictionary is missing ${key}`)
  }
})

test('styles use theme tokens only and are prefixed', () => {
  const { plugin } = setupClient()
  const css = plugin.__bviTest.styleText()
  assert.match(css, /\.bvi-root/)
  for (const token of css.match(/var\((--[a-z0-9-]+)\)/gu) ?? []) {
    assert.match(token, /^var\(--dsw-/u, `non-theme token ${token}`)
  }
  assert.equal(/#[0-9a-f]{3,8}\b/iu.test(css), false, 'no hard-coded hex colours')
  assert.equal(/\b(?:rgb|hsl)\(/u.test(css), false, 'no hard-coded rgb/hsl colours')
})

test('apply registers the dictionaries, the stylesheet and the bundle configuration slot', () => {
  const { plugin, ctx, document } = setupClient()
  assert.equal(ctx.records.locale.length, 1)
  assert.equal(ctx.records.locale[0].namespace, NS)
  assert.equal(ctx.records.locale[0].dictionary.zh, plugin.__bviTest.dictionaries.zh)
  assert.deepEqual(ctx.records.injected, ['plugins.bundle.config'])
  assert.equal(ctx.records.slots.length, 1)
  assert.deepEqual({ ...ctx.records.slots[0].definition }, {
    name: 'plugins.bundle.config',
    key: BUNDLE,
    locale: NS,
  })
  assert.equal(typeof ctx.records.slots[0].component, 'function')

  const style = document.head.children.find((node) => node.tagName === 'STYLE')
  assert.ok(style, 'the module-owned stylesheet is appended to <head>')
  assert.equal(style.getAttribute('data-plugin'), BUNDLE)
  assert.ok(style.textContent.includes('.bvi-root'))
  assert.deepEqual(
    ctx.records.effects.map((effect) => effect.label),
    [
      'bvi-service: dictionaries',
      'bvi-service: styles',
      'bvi-service: timers and requests',
      'bvi-service: bundle configuration page',
    ],
  )
})

test('the page renders every section from the service state', async () => {
  const { render } = setupClient()
  const body = await render()
  for (const expected of ['依赖状态', '默认服务', '云端识别服务', '本地识别模型', '交互偏好', '说明']) {
    assert.ok(body.includes(expected), `page text is missing ${expected}`)
  }
  assert.ok(body.includes('已配置'), 'the configured badge')
  assert.ok(body.includes('Small int8'), 'the local variant label')
  assert.ok(body.includes('首次使用提示'), 'the preferences section')
  assert.ok(body.includes('长按触发时长'), 'the hold delay preference')
})

test('the selection controls call the service routes', async () => {
  const { react, fetchStub, render } = setupClient()
  await render()
  const providerSelect = react.findByTestId('provider-select')
  assert.equal(providerSelect.props.value, 'bvi-cloud-openai')
  providerSelect.props.onChange({ target: { value: 'bvi-local-sensevoice' } })
  await flush()
  const selectCall = fetchStub.calls.find((call) => call.method === 'POST' && call.url === `${API_BASE}/select`)
  assert.deepEqual(selectCall.json, { providerId: 'bvi-local-sensevoice', language: 'zh' })

  const languageSelect = react.findByTestId('language-select')
  assert.equal(languageSelect.props.value, 'zh')
  languageSelect.props.onChange({ target: { value: 'en' } })
  await flush()
  const languageCall = fetchStub.calls.filter((call) => call.method === 'POST' && call.url === `${API_BASE}/select`)
  assert.deepEqual(languageCall.at(-1).json, { providerId: 'bvi-cloud-openai', language: 'en' })
})

test('the preferences form persists composerHint and the hold parameters', async () => {
  const { react, fetchStub, render } = setupClient()
  await render()
  const checkbox = react.findByTestId('preference-composer-hint')
  assert.equal(checkbox.props.checked, true)
  checkbox.props.onChange({ target: { checked: false } })
  await flush()
  const save = react.findByTestId('preferences-save')
  assert.equal(save.props.disabled, false, 'the save button enables for a dirty draft')
  save.props.onClick()
  await flush()
  const preferencesCall = fetchStub.calls.find(
    (call) => call.method === 'POST' && call.url === `${API_BASE}/preferences`,
  )
  assert.deepEqual(preferencesCall.json, {
    releaseAction: 'insert',
    holdDelayMs: 280,
    cancelDistancePx: 72,
    composerHint: false,
  })
})

test('a cloud card saves only the touched secret field', async () => {
  const { react, fetchStub, render } = setupClient()
  await render()
  const secret = react.findByTestId('cloud-field')
  assert.equal(secret.props.type, 'password')
  assert.equal(secret.props.placeholder, '已保存 sk-…1234，留空则不修改')
  secret.props.onChange({ target: { value: 'sk-newkey1234' } })
  await flush()
  const save = react.findByTestId('cloud-save')
  assert.equal(save.props.disabled, false)
  save.props.onClick()
  await flush()
  const configCall = fetchStub.calls.find((call) => call.method === 'POST' && call.url === `${API_BASE}/config`)
  assert.deepEqual(configCall.json, { providerId: 'bvi-cloud-openai', values: { apiKey: 'sk-newkey1234' } })
})

test('local models prepare with the configured download source, report progress and can be cancelled', async () => {
  const unprepared = structuredClone(STATE)
  unprepared.local[0].install = { phase: 'unprepared' }
  const fixture = setupClient({ state: unprepared })
  await fixture.render()
  const install = fixture.react.findByTestId('local-install')
  assert.ok(install, 'an unprepared model offers the download button')
  install.props.onClick()
  await flush()
  const prepareCall = fixture.fetchStub.calls.find((call) => call.method === 'POST' && call.url === `${API_BASE}/prepare`)
  assert.deepEqual(prepareCall.json, {
    providerId: 'bvi-local-sensevoice',
    downloadSource: 'https://huggingface.co',
  })

  const preparing = structuredClone(STATE)
  preparing.local[0].install = { phase: 'preparing', progress: 42 }
  const polling = setupClient({ state: preparing })
  await polling.render()
  const progress = polling.react.findByTestId('local-progress')
  assert.ok(progress, 'a download renders the progress bar')
  assert.ok(polling.react.text(progress).includes('42%'))
  assert.ok(polling.timers.pending() > 0, 'the page polls while a model prepares')
  const cancel = polling.react.findByTestId('local-cancel')
  assert.ok(cancel, 'cancelling is possible while preparing')
  cancel.props.onClick()
  await flush()
  const cancelCall = polling.fetchStub.calls.find(
    (call) => call.method === 'POST' && call.url === `${API_BASE}/cancel-preparation`,
  )
  assert.deepEqual(cancelCall.json, { providerId: 'bvi-local-sensevoice' })
  await polling.ctx.dispose()
  assert.equal(polling.timers.pending(), 0, 'disposal clears every timer the page owned')
})

test('a missing official dependency renders guidance instead of controls', async () => {
  const missing = {
    ...STATE,
    dependency: { speechToText: false },
    providers: [],
    selection: { providerId: '', language: 'auto' },
    cloud: [],
    local: [],
  }
  const { react, render } = setupClient({ state: missing })
  const body = await render()
  assert.ok(body.includes('未检测到官方语音识别服务'))
  assert.equal(react.findByTestId('selection'), undefined, 'no recognizer controls without the dependency')
  assert.ok(react.findByTestId('dependency'))
})

test('a failed state load renders the error notice and offers a retry', async () => {
  const { react, fetchStub, render } = setupClient({ status: 500 })
  const body = await render()
  assert.ok(body.includes('无法读取服务状态'))
  assert.ok(body.includes('boom'))
  const notice = react.findByTestId('notice')
  assert.ok(notice)
  const retry = react.findByTestId('retry-load')
  retry.props.onClick()
  await flush()
  const stateCalls = fetchStub.calls.filter((call) => call.method === 'GET' && call.url === `${API_BASE}/state`)
  assert.equal(stateCalls.length, 2)
})

test('the summary view reflects the last loaded state and the page follows the active locale', async () => {
  const fixture = setupClient()
  await fixture.render()
  fixture.react.render(fixture.react.createElement(fixture.plugin.__bviTest.SettingsPage, { view: 'summary' }))
  await flush()
  assert.ok(fixture.react.text().includes('云端服务 1/1 已配置'))
  assert.ok(fixture.react.text().includes('本地模型 1 个'))

  const english = setupClient({ localeActive: 'en' })
  const body = await english.render()
  for (const expected of ['Dependency', 'Default recognizer', 'Cloud recognizers', 'Local models', 'Composer behaviour']) {
    assert.ok(body.includes(expected), `english page text is missing ${expected}`)
  }
})
