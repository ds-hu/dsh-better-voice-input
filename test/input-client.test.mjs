/**
 * Unit contract for the hold-to-talk browser half.
 *
 * The client is a classic script; this test parses it, evaluates it against a fake
 * module loader, applies the plugin to a fake Cordis context, and exercises the pure
 * gesture/encoding/preference policy, the streaming relay client and the runtime wiring
 * (pointer guard, keyboard shortcut, live transcript + final-line flight). No browser,
 * DOM implementation or network is used: the `vm` sandbox gets small explicit stubs.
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

/**
 * Load the classic script and run its module-loader factory.
 * @param {{window?: any, document?: any, sandbox?: Record<string, any>}} [overrides] - extra globals.
 * @returns {any} the plugin plus the sandbox pieces (mirrors the module-loader contract).
 */
function createClientContext(overrides = {}) {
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
  const window = overrides.window ?? {
    __ModuleLoader__: { load: (entry) => loaded.push(entry) },
    getSelection: () => '',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }
  // The module loader is always the one this harness observes, even when the sandbox is
  // supplied by a runtime test with its own window stub.
  window.__ModuleLoader__ = { load: (entry) => loaded.push(entry) }
  const sandbox = {
    window,
    document: overrides.document ?? dom.document,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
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
    Date,
    Promise,
    Uint8Array,
    DataView,
    Float32Array,
    DOMException,
    AbortController,
    MutationObserver: class { observe() {} disconnect() {} },
    innerWidth: 1024,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    ...overrides.sandbox,
  }
  const context = vm.createContext(sandbox)
  new vm.Script(source, { filename: 'packages/input/lib/client.js' }).runInContext(context)
  assert.equal(loaded.length, 1, 'the script must register exactly one module-loader entry')
  const entry = loaded[0]
  assert.equal(entry.id, pkg.name)
  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    if (name === 'react-dom') return reactDom
    throw new Error('client require is limited to react and react-dom, got ' + name)
  })
  return { plugin, dom, sandbox, window, document: sandbox.document, react }
}

const { plugin } = createClientContext()
/** Copy a value that came out of the vm realm into plain host data. */
const plain = (value) => JSON.parse(JSON.stringify(value))
const bvi = plugin.__bviTest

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

test('dictionaries: zh and en expose the same non-empty keys', () => {
  const zhKeys = Object.keys(bvi.zh).sort()
  const enKeys = Object.keys(bvi.en).sort()
  assert.deepEqual(zhKeys, enKeys)
  for (const key of zhKeys) {
    assert.ok(String(bvi.zh[key]).trim().length > 0, 'zh:' + key)
    assert.ok(String(bvi.en[key]).trim().length > 0, 'en:' + key)
  }
  for (const key of [
    'status.insert', 'status.send', 'status.insertKeyboard', 'status.sendKeyboard', 'status.streaming',
    'status.cancel', 'status.transcribing', 'composerHint', 'feedback.missingDependency',
    'feedback.keyboardGuard', 'feedback.streamFallback',
  ]) {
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
  assert.deepEqual(plain(bvi.readPreferences(null)), {
    releaseAction: 'insert',
    holdDelayMs: 280,
    cancelDistancePx: 72,
    hintDismissed: false,
    composerHint: true,
    streaming: true,
    shortcut: { enabled: false, code: 'Space', ctrl: true, alt: false, shift: true, meta: false },
  })
  const preferences = bvi.readPreferences({
    preferences: {
      releaseAction: 'send',
      holdDelayMs: 9999,
      cancelDistancePx: 1,
      hintDismissed: true,
      composerHint: false,
      streaming: false,
      shortcut: { enabled: true, code: 'KeyV', ctrl: true, alt: false, shift: false, meta: false },
    },
  })
  assert.deepEqual(plain(preferences), {
    releaseAction: 'send',
    holdDelayMs: 1000,
    cancelDistancePx: 40,
    hintDismissed: true,
    composerHint: false,
    streaming: false,
    shortcut: { enabled: true, code: 'KeyV', ctrl: true, alt: false, shift: false, meta: false },
  })
  assert.equal(bvi.readPreferences({ preferences: { streaming: 'yes' } }).streaming, true, 'tolerant read keeps the default')
  const limits = bvi.readLimits({ limits: { maxAudioBytes: 123, maxDurationSeconds: 9999 } })
  assert.equal(limits.maxAudioBytes, 64 * 1024)
  assert.equal(limits.maxDurationSeconds, 600)
})

test('overlay state maps gesture phases onto the brand surfaces', () => {
  assert.equal(bvi.overlayState('recording', false), 'recording')
  assert.equal(bvi.overlayState('recording', true), 'cancel')
  assert.equal(bvi.overlayState('cancel', true), 'cancel')
  assert.equal(bvi.overlayState('preparing', false), 'preparing')
  assert.equal(bvi.overlayState('transcribing', false), 'transcribing')
  assert.equal(bvi.overlayState('settling', false), 'settling')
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

test('brand styling, streaming endpoints and compatibility attributes are pinned', () => {
  assert.match(source, /\/api\/better-voice-input/u)
  assert.match(source, /data-plugin/u)
  assert.match(source, /--dsw-alias-label-primary/u)
  assert.match(source, /#d4525e/u, 'the cancel surface keeps the sampled coral red')
  assert.match(source, /#dde8ff/u, 'the recording waveform keeps the sampled blue white')
  assert.match(source, /Songti SC/u, 'the status line keeps the serif face used by the App overlay')
  assert.match(source, /createPortal/u)
  // v0.2 live streaming + flight animation surface
  assert.match(source, /\.bvi-live/u)
  assert.match(source, /\.bvi-flight/u)
  assert.match(source, /white-space:pre-wrap/u)
  assert.match(source, /cubic-bezier\(\.2,\.8,\.2,1\)/u)
  assert.match(source, /prefers-reduced-motion/u)
  assert.match(source, /AudioWorkletNode/u)
  assert.match(source, /application\/octet-stream/u)
  assert.match(source, /stream\/start/u)
  assert.match(source, /stream\/chunk/u)
  assert.match(source, /stream\/finish/u)
  assert.match(source, /stream\/cancel/u)
  assert.match(source, /visualViewport/u)
})

/* ================================================================== */
/* v0.2: trigger guards, configured shortcut, streaming, flight         */
/* ================================================================== */

test('guard: a virtual keyboard is detected from the visual-viewport height', () => {
  assert.equal(bvi.isVirtualKeyboardOpen(800, 800), false)
  assert.equal(bvi.isVirtualKeyboardOpen(760, 800), false, 'a 5% browser-chrome shrink is not a keyboard')
  assert.equal(bvi.isVirtualKeyboardOpen(500, 800), true)
  assert.equal(bvi.isVirtualKeyboardOpen(0, 800), false)
  assert.equal(bvi.isVirtualKeyboardOpen(undefined, 800), false)
  assert.equal(bvi.isVirtualKeyboardOpen(500, undefined), false)
})

test('guard: touch and pen holds never start while typing; the mouse keeps the gesture', () => {
  assert.equal(bvi.shouldStartPointerHold({ pointerType: 'touch', editorFocused: true, keyboardOpen: false }), false)
  assert.equal(bvi.shouldStartPointerHold({ pointerType: 'touch', editorFocused: false, keyboardOpen: true }), false)
  assert.equal(bvi.shouldStartPointerHold({ pointerType: 'touch', editorFocused: true, keyboardOpen: true }), false)
  assert.equal(bvi.shouldStartPointerHold({ pointerType: 'touch', editorFocused: false, keyboardOpen: false }), true)
  assert.equal(bvi.shouldStartPointerHold({ pointerType: 'pen', editorFocused: true, keyboardOpen: false }), false)
  assert.equal(bvi.shouldStartPointerHold({ pointerType: 'pen', editorFocused: false, keyboardOpen: false }), true)
  assert.equal(bvi.shouldStartPointerHold({ pointerType: 'mouse', editorFocused: true, keyboardOpen: true }), true)
  assert.equal(bvi.shouldStartPointerHold({}), true, 'a missing pointerType behaves like a desktop pointer')
})

test('shortcut: normalization keeps the contract constraints', () => {
  assert.deepEqual(plain(bvi.normalizeShortcut(undefined)), {
    enabled: false, code: 'Space', ctrl: true, alt: false, shift: true, meta: false,
  })
  assert.deepEqual(plain(bvi.normalizeShortcut({ enabled: true, code: 'Space', ctrl: true, alt: false, shift: true, meta: false })), {
    enabled: true, code: 'Space', ctrl: true, alt: false, shift: true, meta: false,
  })
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'KeyV' }).enabled, false, 'a plain letter cannot hijack typing')
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'KeyV', shift: true }).enabled, false, 'shift alone is not a modifier')
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'KeyV', ctrl: true }).enabled, true)
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'KeyV', alt: true }).enabled, true)
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'KeyV', meta: true }).enabled, true)
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'F2' }).enabled, true, 'function keys may stand alone')
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'F13' }).enabled, false)
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'ShiftLeft', ctrl: true }).enabled, false, 'a bare modifier is never a shortcut')
  assert.equal(bvi.normalizeShortcut({ enabled: true, code: 'ControlRight', ctrl: true }).enabled, false)
  const weird = bvi.normalizeShortcut({ enabled: true, code: 'Space ', ctrl: true, shift: true })
  assert.equal(weird.code, 'Space', 'an invalid code falls back to the suggested one')
  assert.equal(weird.enabled, false)
  assert.equal(bvi.normalizeShortcut({ enabled: false, code: 'Space', ctrl: true }).enabled, false)
})

test('shortcut: matching requires the exact code + modifier set, no repeat, no IME composition', () => {
  const shortcut = bvi.normalizeShortcut({ enabled: true, code: 'Space', ctrl: true, alt: false, shift: true, meta: false })
  const event = (overrides = {}) => ({
    code: 'Space', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false, repeat: false, isComposing: false, ...overrides,
  })
  assert.equal(bvi.matchesShortcut(event(), shortcut), true)
  assert.equal(bvi.matchesShortcut(event({ repeat: true }), shortcut), false)
  assert.equal(bvi.matchesShortcut(event({ isComposing: true }), shortcut), false)
  assert.equal(bvi.matchesShortcut(event({ shiftKey: false }), shortcut), false, 'Ctrl+Space must not fire Ctrl+Shift+Space')
  assert.equal(bvi.matchesShortcut(event({ altKey: true }), shortcut), false, 'extra modifiers do not match')
  assert.equal(bvi.matchesShortcut(event({ code: 'Enter' }), shortcut), false)
  assert.equal(bvi.matchesShortcut(event(), bvi.normalizeShortcut({ enabled: false, code: 'Space', ctrl: true, shift: true })), false)
  assert.equal(bvi.matchesShortcut(null, shortcut), false)
  assert.equal(bvi.isModifierCode('ShiftLeft'), true)
  assert.equal(bvi.isModifierCode('ControlRight'), true)
  assert.equal(bvi.isModifierCode('Space'), false)
})

test('shortcut: it only fires while the composer or body owns focus, never in a settings form', () => {
  assert.equal(bvi.shortcutAllowed({ hasComposer: true, activeIsBody: true }), true)
  assert.equal(bvi.shortcutAllowed({ hasComposer: true, activeIsComposer: true }), true)
  assert.equal(bvi.shortcutAllowed({ hasComposer: true, activeIsCard: true }), true)
  assert.equal(bvi.shortcutAllowed({ hasComposer: true }), false, 'a settings input has focus')
  assert.equal(bvi.shortcutAllowed({ hasComposer: false, activeIsBody: true }), false, 'no composer mounted')
  assert.equal(bvi.shortcutAllowed(null), false)
})

test('capture mode: streaming only for the preference + a streaming provider + live capture support', () => {
  const state = { selection: { providerId: 'bvi-local-x-asr' }, providers: [{ id: 'bvi-local-x-asr', streaming: true }] }
  const batchState = { selection: { providerId: 'bvi-local-sensevoice' }, providers: [{ id: 'bvi-local-sensevoice', streaming: false }] }
  assert.equal(bvi.captureModeFor({ preferences: { streaming: true }, state, liveSupported: true }), 'stream')
  assert.equal(bvi.captureModeFor({ preferences: { streaming: false }, state, liveSupported: true }), 'batch')
  assert.equal(bvi.captureModeFor({ preferences: { streaming: true }, state: batchState, liveSupported: true }), 'batch')
  assert.equal(bvi.captureModeFor({ preferences: { streaming: true }, state, liveSupported: false }), 'batch')
  assert.equal(bvi.captureModeFor({ preferences: { streaming: true }, state: null, liveSupported: true }), 'batch')
  assert.equal(bvi.captureModeFor({ preferences: { streaming: true }, state: { selection: { providerId: 'missing' }, providers: [] } }), 'batch')
})

test('streaming audio: downsample to 16 kHz, PCM16 round-trip, WAV wrapper, even chunk splits', () => {
  const pcm = bvi.floatToPcm16(new Float32Array([0, 0.5, -0.5, 1, -1]))
  assert.equal(pcm.byteLength, 10)
  const view = new DataView(pcm.buffer)
  assert.equal(view.getInt16(0, true), 0)
  assert.equal(view.getInt16(2, true), Math.round(0.5 * 32767))
  assert.equal(view.getInt16(4, true), Math.round(-0.5 * 32768))
  assert.equal(view.getInt16(6, true), 32767)
  assert.equal(view.getInt16(8, true), -32768)
  const back = bvi.pcm16ToFloat32(pcm)
  assert.equal(back[0], 0)
  assert.ok(Math.abs(back[1] - 0.5) < 0.001)
  assert.ok(back[4] < -0.999)

  const wav = bvi.encodeWavFromPcm16(pcm)
  assert.equal(wav.byteLength, 44 + pcm.byteLength)
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF')
  assert.equal(String.fromCharCode(...wav.subarray(36, 40)), 'data')
  const header = new DataView(wav.buffer)
  assert.equal(header.getUint16(22, true), 1, 'mono')
  assert.equal(header.getUint32(24, true), 16000)
  assert.equal(header.getUint32(40, true), pcm.byteLength)
  assert.deepEqual(Array.from(wav.subarray(44)), Array.from(pcm))

  const samples = Float32Array.from({ length: 480 }, (_, index) => index / 480)
  const down = bvi.downsampleTo16k(samples, 48000)
  assert.equal(down.length, 160, '480 samples at 48 kHz are 160 samples at 16 kHz')
  assert.equal(down[0], samples[0])
  assert.ok(Math.abs(down[2] - samples[6]) < 1e-6, 'linear interpolation keeps the phase')
  assert.equal(bvi.downsampleTo16k(samples, 16000).length, 480)
  assert.equal(bvi.downsampleTo16k(new Float32Array(0), 48000).length, 0)

  const first = bvi.splitStreamingChunk(new Uint8Array(10), 4)
  assert.equal(first.chunk.byteLength, 4)
  assert.equal(first.rest.byteLength, 6)
  const odd = bvi.splitStreamingChunk(new Uint8Array(5), 3)
  assert.equal(odd.chunk.byteLength, 2, 'chunks keep whole PCM16 frames')
  assert.equal(odd.rest.byteLength, 3)
  const big = bvi.splitStreamingChunk(new Uint8Array(bvi.MAX_STREAM_CHUNK_BYTES + 2))
  assert.equal(big.chunk.byteLength, bvi.MAX_STREAM_CHUNK_BYTES)
  assert.equal(big.rest.byteLength, 2)
  const single = bvi.splitStreamingChunk(new Uint8Array(1))
  assert.equal(single.chunk.byteLength, 0)
  assert.equal(single.rest.byteLength, 1)
  assert.equal(single.rest[0], 0)

  const long = 'a'.repeat(bvi.LIVE_TEXT_MAX_CHARS + 5)
  const trimmed = bvi.trimLiveText(long)
  assert.equal(trimmed.length, bvi.LIVE_TEXT_MAX_CHARS + 1)
  assert.ok(trimmed.startsWith('…'))
  assert.equal(bvi.trimLiveText('hi'), 'hi')
})

test('flight: 360 ms transform from the overlay line to the composer, skipped for reduced motion', () => {
  const from = { left: 100, top: 200, width: 400, height: 60 }
  const to = { left: 50, top: 600, width: 300, height: 40 }
  const plan = bvi.planFlight({ text: '  你好世界  ', from, to })
  assert.equal(plan.text, '你好世界')
  assert.equal(plan.left, 100)
  assert.equal(plan.top, 200)
  assert.equal(plan.width, 400)
  assert.equal(plan.dx, (50 + 150) - (100 + 200))
  assert.equal(plan.dy, (600 + 20) - (200 + 30))
  assert.equal(plan.scale, 0.6)
  assert.equal(plan.durationMs, 360)
  assert.equal(plan.easing, 'cubic-bezier(.2,.8,.2,1)')
  assert.equal(plan.transform, 'translate(-100px,390px) scale(0.6)')
  assert.equal(plan.opacity, 0)
  assert.equal(bvi.planFlight({ text: '你好世界', from, to, reducedMotion: true }), null, 'reduced motion inserts immediately')
  assert.equal(bvi.planFlight({ text: '   ', from, to }), null)
  assert.equal(bvi.planFlight({ text: '你好', from: null, to }), null)
  assert.equal(bvi.planFlight({ text: '你好', from, to: { left: 0, top: 0, width: 0, height: 0 } }), null)
})

/* ================================================================== */
/* streaming relay HTTP client                                         */
/* ================================================================== */

/** @returns {{ok: boolean, status: number, json: () => Promise<any>}} a minimal Fetch response. */
function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body },
  }
}

/**
 * Recording fetch stub for the streaming relay.
 * @param {{failStart?: boolean, failChunk?: boolean, partial?: string, finalText?: string}} [options] - failure/partial controls.
 * @returns {any} fetch implementation with a `calls` array.
 */
function createStreamFetch(options = {}) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const call = { url: String(url), init }
    calls.push(call)
    if (String(url).endsWith('/stream/start')) {
      if (options.failStart) throw new Error('network down')
      return jsonResponse({ ok: true, sessionId: 'sess-1', sampleRate: 16000, providerId: 'bvi-local-x-asr' })
    }
    if (String(url).includes('/stream/chunk?')) {
      if (options.failChunk) return jsonResponse({ ok: false, code: 'provider-failed', message: 'boom' }, 502)
      return jsonResponse({ ok: true, partial: options.partial ?? '你', bytes: init.body.byteLength })
    }
    if (String(url).includes('/stream/finish')) {
      return jsonResponse({ ok: true, text: options.finalText ?? '你好世界', audioSeconds: 1.2, inferenceSeconds: 0.3 })
    }
    if (String(url).includes('/stream/cancel')) return jsonResponse({ ok: true })
    throw new Error('unexpected streaming url ' + url)
  }
  fetchImpl.calls = calls
  return fetchImpl
}

test('streaming client: start carries the selection, chunks are binary PCM and partials update live', async () => {
  const fetchImpl = createStreamFetch()
  const partials = []
  const session = new bvi.StreamingSession({
    fetchImpl,
    providerId: 'bvi-local-x-asr',
    language: 'zh',
    onPartial: (partial) => partials.push(partial),
  })
  const started = await session.start()
  assert.equal(started.sessionId, 'sess-1')
  assert.equal(session.sessionId, 'sess-1')
  const startCall = fetchImpl.calls[0]
  assert.equal(startCall.url, bvi.API_BASE + '/stream/start')
  assert.equal(startCall.init.method, 'POST')
  assert.equal(startCall.init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(startCall.init.body), { providerId: 'bvi-local-x-asr', language: 'zh' })

  const pcm = bvi.floatToPcm16(new Float32Array(160).fill(0.1))
  session.enqueuePcm(pcm)
  assert.equal(session.pendingBytes, 320)
  const partial = await session.flush()
  assert.equal(partial, '你')
  assert.deepEqual(partials, ['你'])
  assert.equal(session.pendingBytes, 0)
  const chunkCall = fetchImpl.calls[1]
  assert.equal(chunkCall.url, bvi.API_BASE + '/stream/chunk?session=sess-1')
  assert.equal(chunkCall.init.method, 'POST')
  assert.equal(chunkCall.init.headers['content-type'], 'application/octet-stream')
  assert.equal(chunkCall.init.body.byteLength, 320, 'the chunk body is the raw PCM16LE payload')
  assert.equal(session.bytesSent, 320)
})

test('streaming client: audio captured before /stream/start resolves is still relayed', async () => {
  let releaseStart
  const fetchImpl = async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith('/stream/start')) {
      await new Promise((resolve) => { releaseStart = resolve })
      return jsonResponse({ ok: true, sessionId: 'sess-early', sampleRate: 16000 })
    }
    if (target.includes('/stream/chunk?')) return jsonResponse({ ok: true, partial: '早' })
    if (target.includes('/stream/finish')) return jsonResponse({ ok: true, text: '早', audioSeconds: 0.2, inferenceSeconds: 0.1 })
    throw new Error('unexpected streaming url ' + target)
  }
  const session = new bvi.StreamingSession({ fetchImpl })
  const opening = session.start()
  session.enqueuePcm(new Uint8Array(320))
  session.enqueuePcm(new Uint8Array(160))
  assert.equal(await session.flush(), null, 'nothing can be sent before the session exists')
  releaseStart()
  await opening
  assert.equal(session.pendingBytes, 480, 'pre-start audio stays buffered')
  assert.equal(await session.flush(), '早')
  assert.equal(session.pendingBytes, 0)
})

test('streaming client: a fast release waits for /stream/start and still finishes the take', async () => {
  let releaseStart
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const target = String(url)
    calls.push(target)
    if (target.endsWith('/stream/start')) {
      await new Promise((resolve) => { releaseStart = resolve })
      return jsonResponse({ ok: true, sessionId: 'sess-race', sampleRate: 16000 })
    }
    if (target.includes('/stream/chunk?')) return jsonResponse({ ok: true, partial: '好的' })
    if (target.includes('/stream/finish')) return jsonResponse({ ok: true, text: '好的', audioSeconds: 0.2, inferenceSeconds: 0.1 })
    throw new Error('unexpected streaming url ' + target)
  }
  const session = new bvi.StreamingSession({ fetchImpl })
  const opening = session.start()
  session.enqueuePcm(new Uint8Array(480))
  const finishing = session.finish()
  releaseStart()
  await opening
  const payload = await finishing
  assert.equal(payload.text, '好的')
  const chunk = calls.find((target) => target.includes('/stream/chunk?'))
  assert.ok(chunk, 'buffered audio must be flushed before finish')
})

test('streaming client: cancelling while /stream/start is in flight closes the host session', async () => {
  let releaseStart
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const target = String(url)
    calls.push(target)
    if (target.endsWith('/stream/start')) {
      await new Promise((resolve) => { releaseStart = resolve })
      return jsonResponse({ ok: true, sessionId: 'sess-late', sampleRate: 16000 })
    }
    if (target.includes('/stream/cancel')) return jsonResponse({ ok: true })
    throw new Error('unexpected streaming url ' + target)
  }
  const session = new bvi.StreamingSession({ fetchImpl })
  const opening = session.start()
  const cancelling = session.cancel()
  releaseStart()
  await opening
  await cancelling
  assert.ok(calls.some((target) => target.includes('/stream/cancel?session=sess-late')))
  assert.equal(session.pendingBytes, 0)
})

test('streaming client: chunk requests never overlap and finish flushes the tail', async () => {
  const calls = []
  /** @type {Array<() => void>} */
  const releases = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith('/stream/start')) return jsonResponse({ ok: true, sessionId: 'sess-2', sampleRate: 16000 })
    if (String(url).includes('/stream/chunk?')) {
      await new Promise((resolve) => { releases.push(resolve) })
      return jsonResponse({ ok: true, partial: 'part-' + calls.length })
    }
    if (String(url).includes('/stream/finish')) return jsonResponse({ ok: true, text: 'done', audioSeconds: 1, inferenceSeconds: 0.1 })
    if (String(url).includes('/stream/cancel')) return jsonResponse({ ok: true })
    throw new Error('unexpected ' + url)
  }
  const session = new bvi.StreamingSession({ fetchImpl })
  await session.start()
  session.enqueuePcm(new Uint8Array(64))
  const first = session.flush()
  const second = session.flush()
  assert.equal(second, first, 'a concurrent flush reuses the in-flight request')
  assert.equal(releases.length, 1, 'only one chunk request is outstanding')
  releases.shift()()
  await first
  session.enqueuePcm(new Uint8Array(32))
  const third = session.flush()
  assert.equal(releases.length, 1)
  releases.shift()()
  await third
  const finish = await session.finish()
  assert.equal(finish.text, 'done')
  const urls = calls.map((call) => call.url)
  assert.equal(urls.filter((url) => url.includes('/stream/chunk?')).length, 2)
  assert.equal(urls[urls.length - 1], bvi.API_BASE + '/stream/finish?session=sess-2')
  assert.equal(calls[calls.length - 1].init.body, undefined, 'finish has no request body')
})

test('streaming client: a failed chunk marks the session failed so the runtime can fall back', async () => {
  const fetchImpl = createStreamFetch({ failChunk: true })
  const session = new bvi.StreamingSession({ fetchImpl })
  await session.start()
  session.enqueuePcm(new Uint8Array(64))
  await assert.rejects(session.flush(), (error) => error && error.code === 'provider-failed')
  assert.equal(session.failed, true)
  assert.ok(session.lastError)
  await assert.rejects(session.finish(), (error) => error && error.code === 'provider-failed')
})

test('streaming client: start failures and cancellation are explicit and idempotent', async () => {
  const failing = createStreamFetch({ failStart: true })
  const broken = new bvi.StreamingSession({ fetchImpl: failing })
  await assert.rejects(broken.start())

  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith('/stream/start')) return jsonResponse({ ok: true, sessionId: 'sess-3' })
    if (String(url).includes('/stream/cancel')) return jsonResponse({ ok: true })
    if (String(url).includes('/stream/chunk?')) return jsonResponse({ ok: true, partial: 'x' })
    throw new Error('unexpected ' + url)
  }
  const session = new bvi.StreamingSession({ fetchImpl })
  await session.start()
  session.enqueuePcm(new Uint8Array(64))
  await session.cancel()
  await session.cancel()
  session.enqueuePcm(new Uint8Array(64))
  assert.equal(session.pendingBytes, 0, 'a cancelled session stops buffering')
  assert.equal(await session.flush(), null)
  const cancels = calls.filter((call) => call.url.includes('/stream/cancel'))
  assert.equal(cancels.length, 1, 'cancel is idempotent')
  assert.equal(cancels[0].url, bvi.API_BASE + '/stream/cancel?session=sess-3')
})

/* ================================================================== */
/* runtime wiring: pointer guard, keyboard shortcut, streaming flight  */
/* ================================================================== */

/** A tiny event target that records listeners and dispatches synchronously. */
function createEventTarget() {
  const listeners = new Map()
  return {
    listeners,
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
    dispatch(type, event) {
      for (const handler of (listeners.get(type) ?? []).slice()) handler(event)
    },
  }
}

/** A DOM-free element stub for the flight clone. */
function createNodeStub(tag = 'div') {
  const listeners = new Map()
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    textContent: '',
    style: {},
    attributes: {},
    parentNode: null,
    removed: false,
    setAttribute(name, value) { this.attributes[String(name)] = String(value) },
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type) { listeners.delete(type) },
    emit(type) { for (const handler of (listeners.get(type) ?? []).slice()) handler({ type }) },
    remove() {
      this.removed = true
      if (this.parentNode && typeof this.parentNode.removeChild === 'function') this.parentNode.removeChild(this)
    },
    get offsetHeight() { return 32 },
  }
  return node
}

/**
 * Build a headless runtime: fake DOM, fake timers, fake fetch, a real plugin factory and a
 * directly created `createRuntime` instance. Everything stays synchronous and explicit.
 * @param {any} [options] - harness knobs (fetch, timers, streaming browser stubs, motion).
 * @returns {any} harness handles for assertions and event dispatch.
 */
function createRuntimeHarness(options = {}) {
  const timers = { next: 1, tasks: new Map() }
  const setTimeoutStub = (fn, ms) => {
    const id = timers.next
    timers.next += 1
    timers.tasks.set(id, { id, fn, ms, repeat: false })
    return id
  }
  const clearTimeoutStub = (id) => timers.tasks.delete(id)
  const setIntervalStub = (fn, ms) => {
    const id = timers.next
    timers.next += 1
    timers.tasks.set(id, { id, fn, ms, repeat: true })
    return id
  }
  const clearIntervalStub = (id) => timers.tasks.delete(id)
  const pendingTimers = () => [...timers.tasks.values()]
  const runTimer = (id) => {
    const task = timers.tasks.get(id)
    if (!task) return false
    if (!task.repeat) timers.tasks.delete(id)
    task.fn()
    return true
  }
  const runAll = () => {
    for (const task of [...timers.tasks.values()]) {
      if (!task.repeat) timers.tasks.delete(task.id)
      task.fn()
    }
  }

  const clock = { value: 0 }
  const bodyChildren = []
  const documentTarget = createEventTarget()
  const windowTarget = createEventTarget()
  const editorElement = {
    focusCount: 0,
    blurCount: 0,
    focus() { this.focusCount += 1 },
    blur() { this.blurCount += 1 },
    contains: () => false,
    getBoundingClientRect: () => options.editorRect ?? { left: 40, top: 640, width: 320, height: 44 },
  }
  const card = createEventTarget()
  Object.assign(card, {
    classList: { held: false, toggle(name, value) { if (name === 'bvi-holding') this.held = Boolean(value) } },
    contains: () => true,
    setPointerCapture: () => undefined,
    querySelector: (selector) => (selector === '[data-composer-input]' ? editorElement : null),
  })
  const anchor = { closest: () => card }
  const liveElement = {
    getBoundingClientRect: () => options.liveRect ?? { left: 120, top: 360, width: 400, height: 40 },
  }
  const document = Object.assign(documentTarget, {
    activeElement: options.activeElement === undefined ? editorElement : options.activeElement,
    visibilityState: 'visible',
    documentElement: {},
    head: { appendChild: () => undefined },
    body: {
      appendChild(node) { bodyChildren.push(node); node.parentNode = this; return node },
      removeChild(node) {
        const index = bodyChildren.indexOf(node)
        if (index >= 0) bodyChildren.splice(index, 1)
        node.parentNode = null
        return node
      },
    },
    createElement: (tag) => createNodeStub(tag),
    querySelector: (selector) => {
      if (options.noOverlayRect) return null
      return /bvi-live|bvi-status/u.test(selector) ? liveElement : null
    },
  })
  const window = Object.assign(windowTarget, {
    __ModuleLoader__: { load: () => undefined },
    getSelection: () => '',
    innerHeight: options.innerHeight ?? 800,
    visualViewport: { height: options.visualViewportHeight ?? options.innerHeight ?? 800 },
    matchMedia: (query) => ({ matches: options.reducedMotion === true && /prefers-reduced-motion/u.test(query) }),
    AudioContext: options.AudioContext,
    webkitAudioContext: undefined,
    AudioWorkletNode: options.AudioWorkletNode,
    ScriptProcessorNode: options.ScriptProcessorNode,
  })
  const loading = createClientContext({
    window,
    document,
    sandbox: {
      setTimeout: setTimeoutStub,
      clearTimeout: clearTimeoutStub,
      setInterval: setIntervalStub,
      clearInterval: clearIntervalStub,
      fetch: options.fetchImpl ?? (() => Promise.reject(new Error('offline'))),
      navigator: options.navigator ?? { mediaDevices: undefined },
      performance: { now: () => clock.value },
      AbortController,
      AudioContext: options.AudioContext,
      OfflineAudioContext: options.OfflineAudioContext,
      MediaRecorder: options.MediaRecorder,
      Blob: options.Blob,
      URL: options.URL,
    },
  })
  const views = []
  const toasts = []
  const inserted = []
  const submitted = []
  const setView = (next) => {
    const value = typeof next === 'function' ? next(views[views.length - 1]) : next
    views.push(value)
  }
  const runtime = loading.plugin.__bviTest.createRuntime({
    propsRef: {
      current: {
        t: (key) => key,
        getPhase: () => 'plain',
        getDraft: () => '',
        inputActions: {
          captureInsertion: () => ({ anchor: inserted.length }),
          insertText: (text) => { inserted.push(text); return true },
          setDraft: (draft) => { inserted.push(draft); return true },
          submit: () => { submitted.push(true) },
        },
      },
    },
    setView,
    setToast: (value) => { toasts.push(value) },
  })
  runtime.attach(anchor)
  /** Run the pointerdown listener on the composer card. */
  const pointerDown = (event) => card.dispatch('pointerdown', event)
  /** Run one window-level pointer listener. */
  const windowDispatch = (type, event) => window.dispatch(type, event)
  /** Run one document-level keyboard listener. */
  const documentDispatch = (type, event) => document.dispatch(type, event)
  return {
    plugin: loading.plugin,
    runtime,
    document,
    window,
    card,
    editorElement,
    liveElement,
    views,
    toasts,
    inserted,
    submitted,
    bodyChildren,
    pendingTimers,
    runTimer,
    runAll,
    clock,
    pointerDown,
    windowDispatch,
    documentDispatch,
    loaded: loading,
  }
}

/** @returns {any} a pointer event for the composer card. */
function pointerEvent(overrides = {}) {
  const target = {
    closest(selector) { return selector === '[data-input-scroll]' ? {} : null },
  }
  return {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    clientX: 120,
    clientY: 320,
    target,
    cancelable: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    ...overrides,
  }
}

/** @returns {any} a keyboard event. */
function keyEvent(overrides = {}) {
  return {
    code: 'Space',
    key: ' ',
    ctrlKey: true,
    altKey: false,
    shiftKey: true,
    metaKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    ...overrides,
  }
}

/** Drain the microtask queue so promise chains inside the runtime settle. */
async function flushMicrotasks(rounds = 12) {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolvePromise) => { setImmediate(resolvePromise) })
  }
}

/** @returns {boolean} whether any view reached a phase. */
function sawPhase(harness, phase) {
  return harness.views.some((view) => view && view.phase === phase)
}

/** @returns {any} the latest live text the overlay was told to render. */
function latestLiveText(harness) {
  for (let index = harness.views.length - 1; index >= 0; index -= 1) {
    const view = harness.views[index]
    if (view && typeof view.liveText === 'string' && view.liveText !== '') return view.liveText
  }
  return ''
}

test('runtime guard: a focused editor makes the touch hold inert and hints only once', async () => {
  const harness = createRuntimeHarness({ activeElement: undefined })
  harness.document.activeElement = harness.editorElement
  await flushMicrotasks()
  harness.pointerDown(pointerEvent({ pointerType: 'touch' }))
  const guardTimer = harness.pendingTimers().find((timer) => timer.ms === 280)
  assert.ok(guardTimer, 'the blocked touch press schedules the guard hint timer, not a hold')
  assert.equal(harness.views.length, 0, 'no overlay is shown for a blocked touch hold')
  harness.runTimer(guardTimer.id)
  assert.equal(harness.toasts.at(-1).text, bvi.zh['feedback.keyboardGuard'])
  await flushMicrotasks()
  assert.equal(harness.views.length, 0, 'the toast does not open the recording overlay')
  harness.windowDispatch('pointerup', { pointerId: 1 })
  // The hint is a one-time discovery aid: another blocked long-press stays quiet.
  harness.pointerDown(pointerEvent({ pointerType: 'touch' }))
  assert.equal(harness.pendingTimers().filter((timer) => timer.ms === 280).length, 0, 'the guard hint is not repeated')
  harness.windowDispatch('pointerup', { pointerId: 1 })
})

test('runtime guard: the desktop mouse keeps the long-press flow even when the editor is focused', async () => {
  const state = {
    ok: true,
    dependency: { speechToText: true },
    selection: { providerId: 'bvi-local-sensevoice', language: 'zh' },
    providers: [{ id: 'bvi-local-sensevoice', preparation: { phase: 'ready' }, streaming: false }],
    preferences: {},
    limits: {},
  }
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith('/state')) return jsonResponse(state)
    throw new Error('unexpected ' + url)
  }
  const harness = createRuntimeHarness({ fetchImpl, activeElement: undefined })
  harness.document.activeElement = harness.editorElement
  await flushMicrotasks()
  harness.pointerDown(pointerEvent({ pointerType: 'mouse' }))
  const holdTimer = harness.pendingTimers().find((timer) => timer.ms === 280)
  assert.ok(holdTimer, 'the mouse press arms the hold timer')
  harness.runTimer(holdTimer.id)
  await flushMicrotasks()
  assert.ok(calls.some((call) => call.url.endsWith('/state')), 'the hold flow fetches the service state')
  assert.ok(sawPhase(harness, 'recording'), 'the overlay enters the recording phase')
  await flushMicrotasks()
})

/** Browser stubs good enough for the whole-WAV batch path (no real audio is decoded). */
function batchBrowserStubs() {
  class FakeAudioContext {
    constructor() {
      this.state = 'running'
      this.sampleRate = 48000
      this.destination = {}
    }
    async resume() {}
    createAnalyser() {
      return { fftSize: 0, getFloatTimeDomainData(samples) { samples.fill(0) }, disconnect() {} }
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} }
    }
    async decodeAudioData() { return { duration: 0.8 } }
    async close() {}
  }
  class FakeBlob {
    constructor(parts, init) {
      this.parts = parts ?? []
      this.type = init && init.type
      this.size = this.parts.reduce((sum, part) => sum + (part && typeof part.size === 'number' ? part.size : 0), 0)
    }
    async arrayBuffer() { return new ArrayBuffer(this.size) }
  }
  class FakeMediaRecorder {
    constructor() {
      this.state = 'inactive'
      this.mimeType = 'audio/webm'
    }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      if (typeof this.ondataavailable === 'function') this.ondataavailable({ data: { size: 4096 } })
      if (typeof this.onstop === 'function') this.onstop()
    }
  }
  class FakeOfflineAudioContext {
    constructor(channels, frames) { this.frames = frames }
    createBufferSource() { return { buffer: null, connect() {}, start() {} } }
    async startRendering() {
      const frames = this.frames
      return { getChannelData: () => Float32Array.from({ length: frames }, () => 0.01) }
    }
  }
  const track = { stop() {}, addEventListener() {} }
  const stream = { getTracks: () => [track] }
  return {
    FakeAudioContext,
    FakeBlob,
    FakeMediaRecorder,
    FakeOfflineAudioContext,
    getUserMedia: async () => stream,
  }
}

/**
 * Build a batch-path runtime: real gesture/keyboard wiring, fake microphone pipeline, fake
 * service that answers `/state` and `/transcribe`.
 * @param {{text?: string, releaseAction?: string, shortcut?: boolean, activeElement?: any}} [options] - scenario knobs.
 * @returns {Promise<any>} harness plus recorded fetch calls.
 */
async function createBatchHarness(options = {}) {
  const stubs = batchBrowserStubs()
  const calls = []
  const state = {
    ok: true,
    dependency: { speechToText: true },
    selection: { providerId: 'bvi-local-sensevoice', language: 'zh' },
    providers: [{ id: 'bvi-local-sensevoice', preparation: { phase: 'ready' }, streaming: false }],
    preferences: {
      holdDelayMs: 280,
      releaseAction: options.releaseAction ?? 'insert',
      shortcut: {
        enabled: options.shortcut !== false,
        code: 'Space',
        ctrl: true,
        alt: false,
        shift: true,
        meta: false,
      },
    },
    limits: {},
  }
  const fetchImpl = async (url, init = {}) => {
    const call = { url: String(url), init }
    calls.push(call)
    if (String(url).endsWith('/state')) return jsonResponse(state)
    if (String(url).includes('/transcribe')) return jsonResponse({ ok: true, text: options.text ?? '批量结果' })
    if (String(url).includes('/cancel-preparation')) return jsonResponse({ ok: true })
    throw new Error('unexpected ' + url)
  }
  const harness = createRuntimeHarness({
    fetchImpl,
    activeElement: undefined,
    AudioContext: stubs.FakeAudioContext,
    OfflineAudioContext: stubs.FakeOfflineAudioContext,
    MediaRecorder: stubs.FakeMediaRecorder,
    navigator: { mediaDevices: { getUserMedia: stubs.getUserMedia } },
    Blob: stubs.FakeBlob,
  })
  harness.document.activeElement = options.activeElement === undefined ? harness.document.body : options.activeElement
  await flushMicrotasks()
  return { harness, calls }
}

test('runtime shortcut: gated on focus, starts on hold, releases on keyup and cancels on Escape', async () => {
  const { harness, calls } = await createBatchHarness({ text: '键盘结果' })
  const stateCalls = calls.length

  // 1. focus inside a settings form: the shortcut must not fire
  harness.document.activeElement = { tagName: 'INPUT' }
  const ignored = keyEvent()
  harness.documentDispatch('keydown', ignored)
  assert.equal(ignored.defaultPrevented, false, 'the settings form keeps its own keys')
  assert.equal(harness.pendingTimers().filter((timer) => timer.ms === 280).length, 0, 'no hold timer from a settings input')

  // 2. composer body focus: keydown arms, an early keyup aborts without recording
  harness.document.activeElement = harness.document.body
  const pressed = keyEvent()
  harness.documentDispatch('keydown', pressed)
  assert.equal(pressed.defaultPrevented, true, 'the matched shortcut suppresses the browser default (Space scroll)')
  assert.equal(harness.pendingTimers().filter((timer) => timer.ms === 280).length, 1)
  harness.documentDispatch('keyup', keyEvent())
  assert.equal(harness.pendingTimers().filter((timer) => timer.ms === 280).length, 0, 'keyup before the hold aborts it')
  assert.equal(calls.length, stateCalls, 'an aborted press never reaches the service')
  assert.equal(harness.inserted.length, 0)

  // 3. a full shortcut hold keeps recording, keyup finishes it through the shared batch path
  harness.documentDispatch('keydown', keyEvent())
  const hold = harness.pendingTimers().find((timer) => timer.ms === 280)
  assert.ok(hold)
  harness.runTimer(hold.id)
  await flushMicrotasks(20)
  assert.ok(sawPhase(harness, 'recording'), 'the shortcut uses the very same overlay/recording path')
  assert.ok(
    harness.views.some((view) => view.statusText === bvi.zh['status.insertKeyboard']),
    'a keyboard hold shows the Esc hint instead of the slide-up hint',
  )
  harness.clock.value = 1000
  harness.documentDispatch('keyup', keyEvent())
  await flushMicrotasks(30)
  assert.deepEqual(harness.inserted, ['键盘结果'], 'keyup releases and inserts through the shared result path')
  assert.ok(harness.editorElement.focusCount >= 1, 'keyboard users get the caret back')
  assert.equal(harness.views.at(-1).visible, false)

  // 4. Escape cancels a live shortcut recording and inserts nothing
  harness.clock.value = 2000
  harness.documentDispatch('keydown', keyEvent())
  const secondHold = harness.pendingTimers().find((timer) => timer.ms === 280)
  assert.ok(secondHold)
  harness.runTimer(secondHold.id)
  await flushMicrotasks(20)
  assert.ok(sawPhase(harness, 'recording'))
  harness.clock.value = 2500
  const escape = keyEvent({ code: 'Escape', key: 'Escape', ctrlKey: false, shiftKey: false })
  harness.documentDispatch('keydown', escape)
  assert.equal(escape.defaultPrevented, true)
  assert.equal(harness.toasts.at(-1).text, bvi.zh['feedback.cancelled'])
  await flushMicrotasks(10)
  assert.equal(harness.views.at(-1).visible, false, 'Escape closes the overlay')
  assert.equal(harness.inserted.length, 1, 'the cancel path inserts nothing')
})

test('runtime batch: a mouse hold still records a whole WAV and inserts the transcript', async () => {
  const { harness, calls } = await createBatchHarness({ text: '鼠标结果' })
  harness.document.activeElement = harness.editorElement
  harness.pointerDown(pointerEvent({ pointerType: 'mouse', pointerId: 3 }))
  const hold = harness.pendingTimers().find((timer) => timer.ms === 280)
  assert.ok(hold, 'the mouse press arms the hold timer while the editor is focused')
  harness.runTimer(hold.id)
  await flushMicrotasks(20)
  assert.ok(sawPhase(harness, 'recording'))
  assert.equal(harness.card.classList.held, true)
  harness.clock.value = 1000
  harness.windowDispatch('pointerup', { pointerId: 3 })
  await flushMicrotasks(30)
  const transcribe = calls.find((call) => call.url.includes('/transcribe'))
  assert.ok(transcribe, 'the batch path still uploads a canonical WAV')
  assert.match(transcribe.url, /\/transcribe\?language=zh/u)
  assert.equal(transcribe.init.headers['content-type'], 'audio/wav')
  assert.ok(transcribe.init.body.byteLength > 44, 'a canonical WAV with audio payload is uploaded')
  assert.deepEqual(harness.inserted, ['鼠标结果'])
  assert.equal(harness.views.at(-1).visible, false)
  assert.ok(harness.editorElement.focusCount >= 1, 'desktop mouse users get the caret back')
})

test('runtime batch: releaseAction=send submits the composer after inserting', async () => {
  const { harness } = await createBatchHarness({ text: '发送结果', releaseAction: 'send' })
  harness.pointerDown(pointerEvent({ pointerType: 'mouse', pointerId: 4 }))
  const hold = harness.pendingTimers().find((timer) => timer.ms === 280)
  assert.ok(hold)
  harness.runTimer(hold.id)
  await flushMicrotasks(20)
  harness.clock.value = 1000
  harness.windowDispatch('pointerup', { pointerId: 4 })
  await flushMicrotasks(30)
  assert.deepEqual(harness.inserted, ['发送结果'])
  const submitTimer = harness.pendingTimers().find((timer) => timer.ms === 0)
  assert.ok(submitTimer, 'the send action defers submit to the next macrotask')
  harness.runTimer(submitTimer.id)
  await flushMicrotasks()
  assert.equal(harness.submitted.length, 1, 'the send action still submits once after the insertion')
  assert.equal(harness.card.classList.held, false)
})

/** Browser stubs good enough for the live PCM capture path (no real audio is decoded). */
function streamingBrowserStubs() {
  const workletInstances = []
  class FakeAudioContext {
    constructor() {
      this.state = 'running'
      this.sampleRate = 48000
      this.destination = {}
      this.closed = false
      this.audioWorklet = { addModule: async () => undefined }
    }
    async resume() {}
    createAnalyser() {
      return {
        fftSize: 0,
        getFloatTimeDomainData(samples) { samples.fill(0) },
        disconnect() {},
      }
    }
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} }
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} }
    }
    async close() { this.closed = true }
  }
  class FakeAudioWorkletNode {
    constructor() {
      this.port = { onmessage: null }
      this.connected = false
      workletInstances.push(this)
    }
    connect() { this.connected = true }
    disconnect() { this.connected = false }
  }
  return { FakeAudioContext, FakeAudioWorkletNode, workletInstances }
}

/**
 * Run one full streaming take against a harness.
 * @param {{reducedMotion?: boolean, failChunk?: boolean}} options - scenario knobs.
 * @returns {Promise<any>} harness + fetch calls for assertions.
 */
async function runStreamingTake(options = {}) {
  const stubs = streamingBrowserStubs()
  const partial = options.failChunk ? 'ignored' : '你好'
  const finalText = options.failChunk ? '整段识别结果' : '你好世界'
  const calls = []
  const state = {
    ok: true,
    dependency: { speechToText: true },
    selection: { providerId: 'bvi-local-x-asr', language: 'zh' },
    providers: [{ id: 'bvi-local-x-asr', preparation: { phase: 'ready' }, streaming: true }],
    preferences: { streaming: true, holdDelayMs: 280 },
    limits: {},
  }
  const fetchImpl = async (url, init = {}) => {
    const call = { url: String(url), init }
    calls.push(call)
    if (String(url).endsWith('/state')) return jsonResponse(state)
    if (String(url).endsWith('/stream/start')) return jsonResponse({ ok: true, sessionId: 'sess-live', sampleRate: 16000, providerId: 'bvi-local-x-asr' })
    if (String(url).includes('/stream/chunk?')) {
      if (options.failChunk) return jsonResponse({ ok: false, code: 'provider-failed', message: 'boom' }, 502)
      return jsonResponse({ ok: true, partial })
    }
    if (String(url).includes('/stream/finish')) return jsonResponse({ ok: true, text: finalText, audioSeconds: 1, inferenceSeconds: 0.2 })
    if (String(url).includes('/stream/cancel')) return jsonResponse({ ok: true })
    if (String(url).includes('/transcribe')) return jsonResponse({ ok: true, text: finalText })
    throw new Error('unexpected ' + url)
  }
  const track = { stopped: false, stop() { this.stopped = true }, addEventListener() {} }
  const stream = { getTracks: () => [track] }
  class FakeBlob {
    constructor(parts, init) { this.parts = parts; this.type = init && init.type }
  }
  const urlApi = { createObjectURL: () => 'blob:bvi-live', revokeObjectURL: () => undefined }
  const harness = createRuntimeHarness({
    fetchImpl,
    reducedMotion: options.reducedMotion,
    activeElement: undefined,
    AudioContext: stubs.FakeAudioContext,
    AudioWorkletNode: stubs.FakeAudioWorkletNode,
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    Blob: FakeBlob,
    URL: urlApi,
  })
  harness.document.activeElement = harness.document.body
  await flushMicrotasks()

  // long-press with the mouse (the guard never blocks desktop pointers)
  harness.pointerDown(pointerEvent({ pointerType: 'mouse', pointerId: 7 }))
  const hold = harness.pendingTimers().find((timer) => timer.ms === 280)
  assert.ok(hold, 'the streaming take starts from the shared hold timer')
  harness.runTimer(hold.id)
  await flushMicrotasks()
  assert.ok(calls.some((call) => call.url.endsWith('/stream/start')), 'the relay session is opened')
  const startCall = calls.find((call) => call.url.endsWith('/stream/start'))
  assert.deepEqual(JSON.parse(startCall.init.body), { providerId: 'bvi-local-x-asr', language: 'zh' })
  assert.equal(sawPhase(harness, 'recording'), true)
  assert.equal(latestLiveText(harness), bvi.zh['status.streaming'], 'the placeholder announces live recognition')

  // feed one worklet block: 480 frames at 48 kHz become 320 PCM16LE bytes
  const worklet = stubs.workletInstances[0]
  assert.ok(worklet, 'AudioWorklet capture is used when available')
  worklet.port.onmessage({ data: Float32Array.from({ length: 480 }, (_, index) => Math.sin(index / 5) * 0.4) })
  const chunkTimer = harness.pendingTimers().find((timer) => timer.repeat && timer.ms === 200)
  assert.ok(chunkTimer, 'the streaming path schedules the 200 ms chunk cadence')
  harness.runTimer(chunkTimer.id)
  await flushMicrotasks(20)
  if (!options.failChunk) {
    const chunkCall = calls.find((call) => call.url.includes('/stream/chunk?'))
    assert.ok(chunkCall, 'a chunk is POSTed')
    assert.equal(chunkCall.url, bvi.API_BASE + '/stream/chunk?session=sess-live')
    assert.equal(chunkCall.init.headers['content-type'], 'application/octet-stream')
    assert.equal(chunkCall.init.body.byteLength, 320)
    assert.equal(latestLiveText(harness), '你好', 'the cumulative partial replaces the placeholder')
  } else {
    assert.equal(harness.toasts.at(-1)?.text, bvi.zh['feedback.streamFallback'], 'a broken relay degrades to whole-take transcription')
  }

  // release: finish the relay (or transcribe the kept PCM after a broken relay) and settle
  harness.clock.value = 1000
  harness.windowDispatch('pointerup', { pointerId: 7 })
  await flushMicrotasks(20)
  if (options.reducedMotion) {
    assert.deepEqual(harness.inserted, [finalText], 'reduced motion inserts immediately without a flight clone')
    assert.equal(harness.bodyChildren.length, 0)
  } else {
    assert.equal(harness.inserted.length, 0, 'the insertion waits for the flight animation')
    const flight = harness.bodyChildren.find((node) => node.className === 'bvi-flight')
    assert.ok(flight, 'a .bvi-flight clone is pinned over the overlay')
    assert.equal(flight.textContent, finalText, 'the clone carries the final transcript')
    assert.equal(flight.style.transform, 'translate(-120px,282px) scale(0.6)')
    flight.emit('transitionend')
    await flushMicrotasks(20)
    assert.deepEqual(harness.inserted, [finalText])
    assert.equal(harness.bodyChildren.length, 0, 'the clone is removed after the flight')
  }
  return { harness, calls }
}

test('runtime streaming: live partial, chunk payload and flight-into-composer insertion', async () => {
  const { calls } = await runStreamingTake()
  assert.ok(calls.some((call) => call.url.endsWith('/stream/finish?session=sess-live')), 'finish closes the relay session')
  assert.ok(!calls.some((call) => call.url.includes('/transcribe')), 'the happy path never falls back to batch')
})

test('runtime streaming: reduced motion skips the clone and inserts immediately', async () => {
  await runStreamingTake({ reducedMotion: true })
})

test('runtime streaming: a chunk failure degrades to a whole-WAV transcription of the take', async () => {
  const { calls, harness } = await runStreamingTake({ failChunk: true })
  const transcribe = calls.find((call) => call.url.includes('/transcribe'))
  assert.ok(transcribe, 'the local PCM fallback hits the batch transcribe route')
  assert.match(transcribe.url, /\/transcribe\?language=zh/u)
  assert.equal(transcribe.init.headers['content-type'], 'audio/wav')
  assert.ok(transcribe.init.body.byteLength > 44, 'a canonical WAV with a data payload is uploaded')
  assert.deepEqual(harness.inserted, ['整段识别结果'])
})
