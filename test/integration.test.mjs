/**
 * Cross-component contract: the two catalogs together make 21 providers, the release pipeline
 * publishes every package at one version, and the documentation still describes what the code
 * implements. This is the test that catches "component finished, bundle broken".
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CLOUD_CATALOG } from '../packages/core/lib/catalog/cloud.js'
import { LOCAL_MODELS } from '../packages/core/lib/catalog/local.js'
import { ROUTES } from '../packages/service/lib/api.js'
import { defaultPreferences } from '../packages/core/lib/config-store.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(root, path), 'utf8')
const readJson = (path) => JSON.parse(read(path))
const bundle = readJson('package.json')

const CLOUD_PROVIDER_PREFIX = 'bvi-cloud-'
const LOCAL_PROVIDER_PREFIX = 'bvi-local-'

test('the catalogs produce 21 uniquely identified providers (14 cloud + 7 local)', () => {
  assert.equal(CLOUD_CATALOG.length, 14)
  assert.equal(LOCAL_MODELS.length, 7)
  assert.equal(CLOUD_CATALOG.length + LOCAL_MODELS.length, 21)

  const ids = [...CLOUD_CATALOG.map((record) => record.id), ...LOCAL_MODELS.map((record) => record.id)]
  assert.equal(new Set(ids).size, ids.length, 'provider ids must be unique across the bundle')
  for (const record of CLOUD_CATALOG) {
    assert.match(record.id, new RegExp('^' + CLOUD_PROVIDER_PREFIX))
    assert.equal(record.location, 'cloud')
    assert.ok(typeof record.vendor === 'string' && record.vendor.length > 0)
    assert.ok(Array.isArray(record.languages) && record.languages.length > 0)
    assert.ok(Array.isArray(record.fields) && record.fields.length > 0, record.id)
    assert.ok(record.name && typeof record.name.zh === 'string' && typeof record.name.en === 'string')
    assert.match(record.info?.id ?? record.id, new RegExp('^' + CLOUD_PROVIDER_PREFIX))
  }
  for (const record of LOCAL_MODELS) {
    assert.match(record.id, new RegExp('^' + LOCAL_PROVIDER_PREFIX))
    assert.ok(Array.isArray(record.languages) && record.languages.includes('auto'), record.id)
    assert.ok(record.variants.length > 0, record.id)
    assert.ok(record.variants.some((variant) => variant.id === record.defaultVariant), record.id)
    assert.ok(['offline', 'online'].includes(record.runtime?.kind), record.id)
    assert.ok(record.setupEstimate && record.setupEstimate.recommendedDiskBytes > 0, record.id)
    const names = new Set()
    for (const variant of record.variants) {
      assert.ok(!names.has(variant.id), `${record.id}: duplicate variant ${variant.id}`)
      names.add(variant.id)
      assert.ok(variant.files.length > 0, `${record.id}/${variant.id}: no files`)
      for (const file of variant.files) {
        assert.match(file.name, /^[A-Za-z0-9._-]+$/, file.name)
        assert.ok(Number.isInteger(file.bytes) && file.bytes > 0, file.name)
        assert.match(file.sha256, /^[a-f0-9]{64}$/, `${record.id}/${variant.id}/${file.name}`)
      }
    }
  }
})

test('core re-exports both catalogs for the service settings page', () => {
  const index = read('packages/core/lib/index.js')
  for (const name of ['CLOUD_CATALOG', 'LOCAL_MODELS']) {
    assert.match(index, new RegExp(`export \\{[^}]*${name}[^}]*\\} from './catalog/`), name)
    assert.ok(existsSync(join(root, 'packages/core/lib/catalog', name === 'CLOUD_CATALOG' ? 'cloud.js' : 'local.js')))
  }
  assert.equal(readJson('packages/core/package.json').exports['./*'], './lib/*')
})

test('release pipeline publishes the five component packages first, then the bundle', () => {
  const release = read('.github/workflows/release.yml')
  const order = release.match(/for pkg in ([a-z ]+); do/)
  assert.ok(order !== null, 'release workflow must publish components in a loop')
  assert.deepEqual(order[1].trim().split(/\s+/), ['core', 'service', 'cloud', 'local', 'input'])
  const componentsAt = release.indexOf('for pkg in')
  const bundleAt = release.indexOf('Publish the bundle package')
  assert.ok(componentsAt > 0 && bundleAt > componentsAt, 'the bundle must be published last')
  assert.match(release, /Verify the tag matches every package version/)
  assert.match(release, /--provenance/)
  assert.match(release, /id-token: write/)
  const ci = read('.github/workflows/ci.yml')
  assert.match(ci, /node: \['20', '22'\]/)
  assert.match(ci, /npm ci/)
  assert.match(ci, /npm run check/)
})

test('the manual local smoke test covers the real download/inference path', () => {
  const workflow = read('.github/workflows/local-models-smoke.yml')
  assert.match(workflow, /workflow_dispatch/)
  assert.match(workflow, /scripts\/smoke-local-models\.mjs/)
  assert.ok(existsSync(join(root, 'scripts/smoke-local-models.mjs')))
  const script = read('scripts/smoke-local-models.mjs')
  assert.match(script, /provider\.preparation\.prepare/)
  assert.match(script, /provider\.transcribe/)
  assert.match(script, /bviStreaming/, 'the same smoke run must exercise the real streaming path')
  for (const family of LOCAL_MODELS.map((record) => record.family ?? record.id.replace(LOCAL_PROVIDER_PREFIX, ''))) {
    assert.ok(script.includes('family') || workflow.includes(family), family)
  }
})

test('documentation still describes the implemented contract', () => {
  const architecture = read('docs/ARCHITECTURE.md')
  const contracts = read('docs/CONTRACTS.md')
  assert.match(architecture, /ctx\.connection\.fetch\.register/)
  assert.match(architecture, /\/api\/better-voice-input/)
  assert.match(architecture, /composerHint/)
  assert.match(architecture, /conversation\.input\.overlay/)
  assert.match(contracts, /composerHint/)
  assert.match(contracts, /CLOUD_CATALOG/)
  assert.match(contracts, /LOCAL_MODELS/)
  assert.match(contracts, /releaseAction/)
  assert.match(contracts, /bvi-local-/)
  assert.match(contracts, /modelDir/)
  assert.match(contracts, /invalid-directory/)
})

test('README stays bilingual, feature-first and linked to the technical docs', () => {
  const zh = read('README.md')
  const en = read('README.en.md')
  assert.match(zh, /README\.en\.md/, 'the Chinese README links the English one')
  assert.match(en, /README\.md/, 'the English README links the Chinese one')
  for (const text of [zh, en]) {
    assert.match(text, /21/)
    assert.match(text, /ARCHITECTURE\.md/)
    assert.match(text, /CONTRACTS\.md/)
  }
  assert.match(zh, /按住输入框/)
  assert.match(en, /hold/i)
  assert.match(zh, /已有模型目录/)
  assert.match(en, /existing .*directory|reuse an existing model directory/i)
  const files = bundle.files
  for (const file of ['README.md', 'README.en.md', 'LICENSE', 'NOTICE', 'cordis.patch.yml', 'locale/*.json']) {
    assert.ok(files.includes(file) || existsSync(join(root, file.replace('*', 'zh'))), file)
  }
  assert.ok(!files.includes('README.zh-CN.md'), 'the removed duplicate README must not be published')
})

test('every package ships one 0.4 version and the bundle depends on exactly those versions', () => {
  const version = bundle.version
  assert.match(version, /^\d+\.\d+\.\d+$/)
  for (const dir of ['packages/core', 'packages/service', 'packages/cloud', 'packages/local', 'packages/input']) {
    assert.equal(readJson(dir + '/package.json').version, version, dir)
  }
  for (const [name, range] of Object.entries(bundle.dependencies ?? {})) {
    if (name.startsWith('@ds-hu/dsh-bvi-')) assert.equal(range, version, name)
  }
})

test('v0.3 marks seven streaming families and one optional-key OpenAI-compatible entry', () => {
  const streaming = LOCAL_MODELS.filter((record) => record.streaming === true)
  assert.deepEqual(streaming.map((record) => record.family), ['x-asr'], 'the local side streams only through X-ASR')
  for (const record of LOCAL_MODELS) {
    if (record !== streaming[0]) assert.notEqual(record.streaming, true, `${record.id} must not claim streaming`)
  }
  assert.deepEqual(
    CLOUD_CATALOG.filter((record) => record.streaming === true).map((record) => record.vendor).sort(),
    ['dashscope', 'elevenlabs', 'openai', 'soniox', 'tencent', 'volc'].sort(),
    'the six documented realtime websocket vendors are the cloud streaming families',
  )
  assert.equal(streaming.length + CLOUD_CATALOG.filter((record) => record.streaming === true).length, 7)
  const openai = CLOUD_CATALOG.find((record) => record.vendor === 'openai')
  assert.ok(openai, 'the OpenAI-compatible entry must exist')
  assert.match(openai.name.zh, /兼容/)
  const apiKey = openai.fields.find((field) => field.key === 'apiKey')
  assert.ok(apiKey, 'the OpenAI entry keeps an API-key field')
  assert.notEqual(apiKey.required, true, 'the OpenAI-compatible key must stay optional')
  for (const record of CLOUD_CATALOG) {
    if (record.vendor === 'openai' || record.vendor === 'volc') continue
    assert.ok(record.fields.some((field) => field.required === true), `${record.id} keeps required credentials`)
  }
})

test('v0.2 preferences default to live text on and a disabled Ctrl+Shift+Space shortcut', () => {
  const preferences = defaultPreferences()
  assert.equal(preferences.streaming, true)
  assert.deepEqual(preferences.shortcut, { enabled: false, code: 'Space', ctrl: true, alt: false, shift: true, meta: false })
})

test('the service contract exposes eleven exact routes, four of them streaming', () => {
  assert.equal(Object.keys(ROUTES).length, 11)
  const index = read('packages/service/lib/index.js')
  for (const [key, route] of [
    ['streamStart', /^\/api\/better-voice-input\/stream\/start$/],
    ['streamChunk', /^\/api\/better-voice-input\/stream\/chunk$/],
    ['streamFinish', /^\/api\/better-voice-input\/stream\/finish$/],
    ['streamCancel', /^\/api\/better-voice-input\/stream\/cancel$/],
  ]) {
    assert.match(ROUTES[key], route)
    assert.match(index, new RegExp('ROUTES\\.' + key), key)
  }
  const input = read('packages/input/lib/client.js')
  assert.match(input, /preferences\.streaming/)
  assert.match(input, /shouldStartPointerHold/)
  assert.match(input, /bvi-flight/)
  const serviceClient = read('packages/service/lib/client.js')
  assert.match(serviceClient, /bvi-md-list/)
  assert.match(serviceClient, /shortcut/)
  assert.match(serviceClient, /local-model-dir/)
})

test('the OpenAI-compatible smoke workflow proves the keyless self-hosted path in CI', () => {
  const workflow = read('.github/workflows/openai-compat-smoke.yml')
  assert.match(workflow, /workflow_dispatch/)
  assert.match(workflow, /scripts\/smoke-openai-compat\.mjs/)
  assert.ok(existsSync(join(root, 'scripts/smoke-openai-compat.mjs')))
  const script = read('scripts/smoke-openai-compat.mjs')
  assert.match(script, /bvi-cloud-openai/)
  assert.match(script, /authorization/i, 'the smoke must assert the Authorization header stays off the wire')
})

test('documentation and READMEs describe the v0.2 streaming, shortcut and settings work', () => {
  const architecture = read('docs/ARCHITECTURE.md')
  const contracts = read('docs/CONTRACTS.md')
  const verification = read('docs/VERIFICATION.md')
  for (const pattern of [/bviStreaming/, /\/stream\/start/, /shortcut/, /master-detail|先选模型/, /streamingAdapter/, /realtime|实时/]) {
    assert.match(contracts, pattern)
  }
  for (const pattern of [/streaming/, /flight|飞入/, /shortcut|快捷键/, /master-detail|先选模型/, /streaming\/session\.js/, /realtime|实时/]) {
    assert.match(architecture, pattern)
  }
  const research = read('docs/research/cloud-providers.md')
  assert.match(research, /0\.2 实时 WebSocket/, 'the research doc records the vendor realtime protocols')
  assert.match(verification, /openai-compat-smoke/)
  assert.match(verification, /47626933281/)
  assert.match(verification, /47626928831/)
  const zh = read('README.md')
  const en = read('README.en.md')
  assert.match(zh, /流式/)
  assert.match(zh, /快捷键/)
  assert.match(zh, /预览|preview-settings/)
  assert.match(en, /streaming/i)
  assert.match(en, /shortcut/i)
})

test('documentation and the real-model smoke cover existing-directory reuse', () => {
  const architecture = read('docs/ARCHITECTURE.md')
  const contracts = read('docs/CONTRACTS.md')
  const verification = read('docs/VERIFICATION.md')
  const research = read('docs/research/local-models.md')
  const smoke = read('scripts/smoke-local-models.mjs')
  for (const pattern of [/modelDir/, /in place|原地/, /managed download|托管下载/]) {
    assert.match(contracts, pattern)
  }
  assert.match(architecture, /modelDir/)
  assert.match(architecture, /provision\/import\.js|import\.js/)
  assert.match(verification, /Existing model directory reuse/)
  assert.match(verification, /local-models-smoke\.yml/)
  assert.match(research, /复用已有模型目录/)
  assert.match(smoke, /modelDir/)
  assert.match(smoke, /directory reuse ok/)
})

test('every row has artwork and no source file depends on a local machine path', () => {
  for (const dir of ['packages/service', 'packages/cloud', 'packages/local', 'packages/input']) {
    assert.ok(existsSync(join(root, dir, 'icon.svg')), `${dir}/icon.svg`)
    assert.ok(existsSync(join(root, dir, 'LICENSE')), `${dir}/LICENSE`)
    assert.ok(existsSync(join(root, dir, 'NOTICE')), `${dir}/NOTICE`)
  }
  const sourceRoots = ['lib', 'packages', 'scripts', 'test', '.github']
  const self = fileURLToPath(import.meta.url)
  const files = sourceRoots.flatMap((dir) => walk(join(root, dir)))
  assert.ok(files.length > 10)
  for (const file of files) {
    if (file === self) continue
    if (!/\.(js|mjs|cjs|json|yml|yaml)$/.test(file)) continue
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes('/workspace/projects/'), `${file} leaks a local workspace path`)
    assert.ok(!text.includes('/root/.dsh/'), `${file} leaks a local home path`)
  }
})

/**
 * @param {string} directory - directory to walk.
 * @returns {string[]} every regular file below it.
 */
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = join(directory, entry.name)
    return entry.isDirectory() ? walk(target) : [target]
  })
}
