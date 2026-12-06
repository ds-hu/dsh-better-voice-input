/**
 * Unit contract for the hold-to-talk browser half.
 *
 * The client is a classic script; this test parses it, evaluates it against a fake
 * module loader, applies the plugin to a fake Cordis context, and exercises the pure
 * gesture/encoding policy the runtime depends on. No browser, DOM or network.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const clientPath = join(root, 'packages/input/lib/client.js')
const source = readFileSync(clientPath, 'utf8')
const pkg = JSON.parse(readFileSync(join(root, 'packages/input/package.json'), 'utf8'))

/** Minimal browser surface the classic script touches while loading and applying. */
function createFakeDom() {
  const appended = []
  const head = { appendChild: (node) => { appended.push(node); node.parentNode = head; return node } }
  const document = {
    head,
    getElementById: () => null,
    createElement: () => ({
      id: '',
      textContent: '',
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value },
      remove() { const index = appended.indexOf(this); if (index >= 0) appended.splice(index, 1) },
    }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    visibilityState: 'visible',
    body: { appendChild: () => undefined, contains: () => true },
  }
  return { document, appended }
}

/** Load the classic script and run its module-loader factory. */
function loadClient() {
  const dom = createFakeDom()
  const loaded = []
  const react = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: (fn) => fn,
    useEffect: () => undefined,
    useRef: (value) => ({ current: value }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => undefined],
  }
  const reactDom = { createPortal: (node) => node }
  const window = {
    __ModuleLoader__: { load: (entry) => loaded.push(entry) },
    getSelection: () => '',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }
  const context = vm.createContext({
    window,
    document: dom.document,
    console,
    setTimeout,
    clearTimeout,
    fetch: () => Promise.reject(new Error('offline')),
    navigator: { mediaDevices: undefined },
    performance: { now: () => 0 },
    Symbol,
    Object,
    Array,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Error,
    Promise,
    Uint8Array,
    DataView,
    Float32Array,
    DOMException,
    MutationObserver: class { observe() {} disconnect() {} },
    innerWidth: 1024,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
  })
  new vm.Script(source, { filename: 'packages/input/lib/client.js' }).runInContext(context)
  assert.equal(loaded.length, 1, 'the script must register exactly one module-loader entry')
  const entry = loaded[0]
  assert.equal(entry.id, pkg.name)
  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    if (name === 'react-dom') return reactDom
    throw new Error('client require is limited to react and react-dom, got ' + name)
  })
  return { plugin, dom }
}

const { plugin } = loadClient()
/** Copy a value that came out of the vm realm into plain host data. */
const plain = (value) => JSON.parse(JSON.stringify(value))

test('module format: classic lazy-CJS entry, baseline requires only', () => {
  assert.doesNotMatch(source, /^\s*import\s/mu, 'packages/input/lib/client.js must stay a classic script')
  assert.doesNotMatch(source, /^\s*export\s/mu, 'packages/input/lib/client.js must return its plugin from the factory')
  assert.doesNotMatch(source, /require\(['"]@deepseek-ai\//u)
  assert.equal(plugin.name, 'better-voice-input')
  assert.deepEqual(plain(plugin.inject), ['slots', 'locale'])
  assert.equal(typeof plugin.apply, 'function')
})

test('apply registers the overlay slot, dictionaries and stylesheet', () => {
  const slots = []
  const effectCleanups = []
  const locales = []
  const injected = []
  const ctx = {
    locale: {
      register: (ns, dictionaries) => { locales.push({ ns, dictionaries }); return () => undefined },
      bind: () => (key) => key,
    },
    slots: {
      inject: (owner, factory) => { injected.push(owner); const dispose = factory(); return dispose },
      register: (options, Component) => { slots.push({ options, Component }); return () => undefined },
    },
    effect: (callback) => { const dispose = callback(); if (typeof dispose === 'function') effectCleanups.push(dispose); return dispose },
  }
  plugin.apply(ctx)
  assert.ok(locales.some((entry) => entry.ns === 'betterVoiceInput' && entry.dictionaries.zh && entry.dictionaries.en))
  assert.deepEqual(injected, ['conversation.input.overlay'])
  assert.equal(slots.length, 1)
  assert.equal(slots[0].options.name, 'conversation.input.overlay')
  assert.equal(slots[0].options.id, 'bvi-input')
  assert.equal(slots[0].options.locale, 'betterVoiceInput')
  assert.equal(typeof slots[0].Component, 'function')
  assert.doesNotMatch(source, /priority\s*:/u, 'browser entries must not pass priority to slots.register')
})

const bvi = plugin.__bviTest

test('dictionaries: zh and en expose the same non-empty keys', () => {
  const zhKeys = Object.keys(bvi.zh).sort()
  const enKeys = Object.keys(bvi.en).sort()
  assert.deepEqual(zhKeys, enKeys)
  for (const key of zhKeys) {
    assert.ok(String(bvi.zh[key]).trim().length > 0, 'zh:' + key)
    assert.ok(String(bvi.en[key]).trim().length > 0, 'en:' + key)
  }
  for (const key of ['status.insert', 'status.send', 'status.cancel', 'status.transcribing', 'composerHint', 'feedback.missingDependency']) {
    assert.ok(zhKeys.includes(key), 'missing dictionary key ' + key)
  }
})

test('gesture: press must stay within the move tolerance before the hold fires', () => {
  const options = { cancelDistancePx: 72 }
  const pressed = bvi.holdStep(bvi.holdStart(), { type: 'press', pointerId: 1, x: 100, y: 100 }, options)
  assert.equal(pressed.state.phase, 'pressing')
  assert.equal(bvi.holdStep(pressed.state, { type: 'move', x: 104, y: 103 }, options).action, 'none')
  assert.equal(bvi.holdStep(pressed.state, { type: 'move', x: 130, y: 100 }, options).action, 'abort')
  assert.equal(bvi.holdStep(pressed.state, { type: 'move', x: 100, y: 130 }, options).action, 'abort')
})

test('gesture: hold starts, upward slide arms cancel with hysteresis, release decides', () => {
  const options = { cancelDistancePx: 72 }
  let state = bvi.holdStep(bvi.holdStart(), { type: 'press', pointerId: 1, x: 100, y: 300 }, options).state
  const held = bvi.holdStep(state, { type: 'hold' }, options)
  assert.equal(held.action, 'start')
  assert.equal(held.state.phase, 'recording')
  state = held.state
  const near = bvi.holdStep(state, { type: 'move', x: 100, y: 240 }, options)
  assert.equal(near.action, 'none', 'rising 60px must not arm yet')
  const armed = bvi.holdStep(near.state, { type: 'move', x: 100, y: 220 }, options)
  assert.equal(armed.action, 'arm')
  assert.equal(armed.state.phase, 'cancel')
  const held2 = bvi.holdStep(armed.state, { type: 'move', x: 100, y: 240 }, options)
  assert.equal(held2.action, 'none', 'dropping to 60px above the start keeps the cancel armed')
  const disarmed = bvi.holdStep(held2.state, { type: 'move', x: 100, y: 300 }, options)
  assert.equal(disarmed.action, 'disarm')
  assert.equal(disarmed.state.phase, 'recording')
  const finished = bvi.holdStep(disarmed.state, { type: 'release' })
  assert.equal(finished.action, 'finish')
  assert.equal(finished.state.phase, 'idle')
  const cancelled = bvi.holdStep(armed.state, { type: 'release' })
  assert.equal(cancelled.action, 'cancel')
})

test('gesture: release before the hold, interrupted pointers and second presses are inert', () => {
  const options = { cancelDistancePx: 72 }
  const pressed = bvi.holdStep(bvi.holdStart(), { type: 'press', pointerId: 1, x: 0, y: 0 }, options).state
  assert.equal(bvi.holdStep(pressed, { type: 'release' }).action, 'abort')
  const recording = bvi.holdStep(pressed, { type: 'hold' }).state
  assert.equal(bvi.holdStep(recording, { type: 'cancel' }).action, 'cancel')
  assert.equal(bvi.holdStep(recording, { type: 'press', pointerId: 2, x: 1, y: 1 }, options).action, 'ignore')
})

test('waveform policy: bar count and height stay inside the visual bounds', () => {
  for (const width of [320, 390, 768, 1024, 1440, 2560]) {
    const count = bvi.barCountFor(width)
    assert.ok(count >= 16 && count <= 56, 'count for ' + width)
  }
  assert.ok(bvi.barCountFor(2560) > bvi.barCountFor(390))
  assert.equal(bvi.barHeight(0), 6)
  assert.ok(bvi.barHeight(1) <= 40)
  assert.ok(bvi.barHeight(2) <= 40, 'levels are clamped')
  assert.ok(bvi.barHeight(-1) >= 6)
})

test('preferences and limits are sanitized against the service payload', () => {
  assert.deepEqual(plain(bvi.readPreferences(null)), { releaseAction: 'insert', holdDelayMs: 280, cancelDistancePx: 72, hintDismissed: false })
  assert.deepEqual(plain(bvi.readPreferences({ preferences: { releaseAction: 'send', holdDelayMs: 9999, cancelDistancePx: 1, hintDismissed: true } })), { releaseAction: 'send', holdDelayMs: 1000, cancelDistancePx: 40, hintDismissed: true })
  const limits = bvi.readLimits({ limits: { maxAudioBytes: 123, maxDurationSeconds: 9999 } })
  assert.equal(limits.maxAudioBytes, 64 * 1024)
  assert.equal(limits.maxDurationSeconds, 600)
})

test('overlay state maps gesture phases onto the two brand surfaces', () => {
  assert.equal(bvi.overlayState('recording', false), 'recording')
  assert.equal(bvi.overlayState('recording', true), 'cancel')
  assert.equal(bvi.overlayState('cancel', true), 'cancel')
  assert.equal(bvi.overlayState('preparing', false), 'preparing')
  assert.equal(bvi.overlayState('transcribing', false), 'transcribing')
})

test('encodeWav writes a canonical 16 kHz mono PCM16 RIFF payload', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1])
  const bytes = bvi.encodeWav(samples, 16000)
  const view = new DataView(bytes.buffer)
  const ascii = (at, length) => String.fromCharCode(...bytes.subarray(at, at + length))
  assert.equal(bytes.byteLength, 44 + samples.length * 2)
  assert.equal(ascii(0, 4), 'RIFF')
  assert.equal(ascii(8, 4), 'WAVE')
  assert.equal(ascii(12, 4), 'fmt ')
  assert.equal(view.getUint16(20, true), 1, 'PCM format tag')
  assert.equal(view.getUint16(22, true), 1, 'mono')
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(28, true), 32000, 'byte rate')
  assert.equal(view.getUint16(34, true), 16, 'bits per sample')
  assert.equal(view.getUint32(40, true), samples.length * 2)
  assert.equal(view.getInt16(44, true), 0)
  assert.equal(view.getInt16(46, true), Math.round(0.5 * 32767))
  assert.equal(view.getInt16(48, true), Math.round(-0.5 * 32768))
  assert.equal(view.getInt16(50, true), 32767)
  assert.equal(view.getInt16(52, true), -32768)
})

test('brand styling and service paths are pinned', () => {
  assert.match(source, /\/api\/better-voice-input/u)
  assert.match(source, /data-plugin/u)
  assert.match(source, /--dsw-alias-label-primary/u)
  assert.match(source, /#d4525e/u, 'the cancel surface keeps the sampled coral red')
  assert.match(source, /#dde8ff/u, 'the recording waveform keeps the sampled blue white')
  assert.match(source, /Songti SC/u, 'the status line keeps the serif face used by the App overlay')
  assert.match(source, /createPortal/u)
})
