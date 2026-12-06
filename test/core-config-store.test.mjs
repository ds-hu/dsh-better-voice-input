/**
 * Configuration document contract: the file is the single source of truth for provider settings,
 * local-model variants and composer preferences. These tests pin the atomic, owner-only and
 * never-silently-rewrite guarantees the settings page and the cloud row rely on.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  CONFIG_VERSION,
  ConfigError,
  defaultConfig,
  defaultPreferences,
  maskSecret,
  readConfig,
  resolveDataRoot,
  sanitizePreferences,
  updateConfig,
  writeConfig,
} from '../packages/core/lib/config-store.js'

/**
 * @param {import('node:test').TestContext} t - test context.
 * @returns {string} temporary data root removed after the test.
 */
function dataRootFor(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bvi-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'better-voice-input')
}

/**
 * @param {unknown} error - thrown value.
 * @param {string} code - expected `ConfigError` code.
 */
function assertConfigError(error, code) {
  assert.ok(error instanceof ConfigError, `expected ConfigError, got ${error}`)
  assert.equal(error.name, 'ConfigError')
  assert.equal(error.code, code)
}

test('defaultConfig carries the version, empty maps and every composer preference', () => {
  assert.equal(CONFIG_VERSION, 1)
  assert.deepEqual(defaultConfig(), {
    version: 1,
    providers: {},
    local: {},
    preferences: {
      releaseAction: 'insert',
      holdDelayMs: 280,
      cancelDistancePx: 72,
      hintDismissed: false,
      composerHint: true,
      streaming: true,
      shortcut: { enabled: false, code: 'Space', ctrl: true, alt: false, shift: true, meta: false },
    },
  })
  // A fresh document per call: callers may mutate it without affecting the defaults.
  assert.notEqual(defaultConfig().preferences, defaultConfig().preferences)
  assert.notEqual(defaultPreferences().shortcut, defaultPreferences().shortcut)
  assert.deepEqual(defaultPreferences(), defaultConfig().preferences)
})

test('resolveDataRoot requires an explicit root and never guesses a home directory', () => {
  assert.equal(resolveDataRoot('tmp/bvi'), resolve('tmp/bvi'))
  assert.equal(resolveDataRoot({ dataRoot: 'tmp/bvi' }), resolve('tmp/bvi'))
  for (const input of [undefined, null, '', '   ', {}, { dataRoot: '' }, 42]) {
    assert.throws(() => resolveDataRoot(input), (error) => {
      assertConfigError(error, 'missing-data-root')
      return true
    })
  }
})

test('readConfig returns the defaults when the document does not exist', async (t) => {
  const root = dataRootFor(t)
  assert.deepEqual(await readConfig(root), defaultConfig())
})

test('writeConfig persists atomically with owner-only permissions and readConfig round-trips', async (t) => {
  const root = dataRootFor(t)
  const config = defaultConfig()
  config.providers['bvi-cloud-openai'] = { apiKey: 'sk-test-1234' }
  config.local['bvi-local-sensevoice'] = { variant: 'small-int8' }
  config.preferences.releaseAction = 'send'
  const written = await writeConfig(root, config)
  assert.deepEqual(written, config)

  const file = join(root, 'config.json')
  assert.equal(statSync(root).mode & 0o777, 0o700, 'data root must be owner-only')
  assert.equal(statSync(file).mode & 0o777, 0o600, 'config document must be owner-only')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), config)
  assert.deepEqual(await readConfig(root), config)
})

test('readConfig rejects a corrupt document instead of rewriting it', async (t) => {
  const root = dataRootFor(t)
  mkdirSync(root, { recursive: true })
  const file = join(root, 'config.json')

  writeFileSync(file, '{not json')
  await assert.rejects(readConfig(root), (error) => {
    assertConfigError(error, 'invalid-json')
    return true
  })
  // The damaged file is left for the operator to inspect.
  assert.equal(readFileSync(file, 'utf8'), '{not json')

  writeFileSync(file, JSON.stringify({ version: 99 }))
  await assert.rejects(readConfig(root), (error) => {
    assertConfigError(error, 'unsupported-version')
    return true
  })

  writeFileSync(file, JSON.stringify({ version: 1, providers: [] }))
  await assert.rejects(readConfig(root), (error) => {
    assertConfigError(error, 'invalid-config')
    return true
  })
})

test('readConfig tolerates unknown or invalid preference values per key', async (t) => {
  const root = dataRootFor(t)
  mkdirSync(root, { recursive: true })
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      version: 1,
      providers: {},
      local: {},
      preferences: {
        releaseAction: 'explode',
        holdDelayMs: 999,
        unknownKey: true,
        composerHint: 'yes',
        streaming: 'yes',
        shortcut: { code: 'ShiftLeft', enabled: true, ctrl: false, alt: false, shift: false, meta: false },
      },
    }),
  )
  const config = await readConfig(root)
  assert.equal(config.preferences.releaseAction, 'insert', 'invalid enum falls back to the default')
  assert.equal(config.preferences.holdDelayMs, 999, 'valid keys are kept')
  assert.equal(config.preferences.composerHint, true, 'invalid boolean falls back to the default')
  assert.equal(config.preferences.streaming, true, 'invalid streaming flag falls back to the default')
  assert.deepEqual(config.preferences.shortcut, defaultPreferences().shortcut, 'invalid shortcut falls back')
  assert.equal(Object.prototype.hasOwnProperty.call(config.preferences, 'unknownKey'), false)
})

test('readConfig merges a partial stored shortcut over the default', async (t) => {
  const root = dataRootFor(t)
  mkdirSync(root, { recursive: true })
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      version: 1,
      providers: {},
      local: {},
      preferences: { shortcut: { enabled: true, code: 'KeyV' } },
    }),
  )
  const config = await readConfig(root)
  assert.deepEqual(config.preferences.shortcut, {
    enabled: true,
    code: 'KeyV',
    ctrl: true,
    alt: false,
    shift: true,
    meta: false,
  })
  assert.equal(Object.prototype.hasOwnProperty.call(config.preferences.shortcut, 'unknownKey'), false)
})

test('updateConfig serializes concurrent read-modify-write cycles', async (t) => {
  const root = dataRootFor(t)
  await Promise.all(
    Array.from({ length: 12 }, (_unused, index) =>
      updateConfig(root, (config) => {
        config.providers[`bvi-cloud-vendor-${index}`] = { apiKey: `sk-${index}` }
      }),
    ),
  )
  const config = await readConfig(root)
  assert.equal(Object.keys(config.providers).length, 12)
  for (let index = 0; index < 12; index += 1) {
    assert.equal(config.providers[`bvi-cloud-vendor-${index}`].apiKey, `sk-${index}`)
  }
})

test('updateConfig returns the next document and keeps the queue alive after a rejected mutation', async (t) => {
  const root = dataRootFor(t)
  const failure = new Error('mutator exploded')
  await assert.rejects(
    updateConfig(root, () => {
      throw failure
    }),
    failure,
  )
  const next = await updateConfig(root, (config) => {
    config.preferences.holdDelayMs = 300
  })
  assert.equal(next.preferences.holdDelayMs, 300)
  assert.equal((await readConfig(root)).preferences.holdDelayMs, 300)
})

test('writeConfig validates the document before touching the disk', async (t) => {
  const root = dataRootFor(t)
  await assert.rejects(writeConfig(root, { version: 2 }), (error) => {
    assertConfigError(error, 'unsupported-version')
    return true
  })
  await assert.rejects(writeConfig(root, null), (error) => {
    assertConfigError(error, 'invalid-config')
    return true
  })
})

test('sanitizePreferences merges one validated patch over the current preferences', () => {
  const base = defaultPreferences()
  assert.deepEqual(sanitizePreferences({}, base), base)
  assert.deepEqual(
    sanitizePreferences({ releaseAction: 'send', holdDelayMs: 400, composerHint: false }, base),
    { ...base, releaseAction: 'send', holdDelayMs: 400, composerHint: false },
  )
  // Unknown keys are ignored; the base object is never mutated.
  assert.deepEqual(sanitizePreferences({ hintDismissed: true, unknown: 1 }, base), { ...base, hintDismissed: true })
  assert.deepEqual(base, defaultPreferences())

  assert.deepEqual(
    sanitizePreferences(
      {
        streaming: false,
        shortcut: { enabled: true, code: 'KeyV', ctrl: true, alt: false, shift: false, meta: false },
      },
      base,
    ),
    {
      ...base,
      streaming: false,
      shortcut: { enabled: true, code: 'KeyV', ctrl: true, alt: false, shift: false, meta: false },
    },
  )
  // A partial shortcut patch keeps the missing modifiers from the current value.
  assert.deepEqual(sanitizePreferences({ shortcut: { enabled: true } }, base).shortcut, {
    enabled: true,
    code: 'Space',
    ctrl: true,
    alt: false,
    shift: true,
    meta: false,
  })
  // Unknown nested keys are dropped instead of persisted.
  assert.deepEqual(
    Object.keys(sanitizePreferences({ shortcut: { code: 'F2', ctrl: false, alt: false, shift: false, meta: false, extra: 1 } }, base).shortcut),
    ['enabled', 'code', 'ctrl', 'alt', 'shift', 'meta'],
  )

  for (const patch of [
    { releaseAction: 'paste' },
    { holdDelayMs: 149 },
    { holdDelayMs: 1001 },
    { holdDelayMs: 300.5 },
    { cancelDistancePx: 39 },
    { hintDismissed: 'yes' },
    { composerHint: 1 },
    { streaming: 'yes' },
    { shortcut: 'Space' },
    { shortcut: null },
    { shortcut: { code: 'KeyV', ctrl: false, alt: false, shift: false, meta: false } },
    { shortcut: { code: 'ShiftLeft', ctrl: true, alt: false, shift: false, meta: false } },
    { shortcut: { code: '', ctrl: true, alt: false, shift: false, meta: false } },
    { shortcut: { code: 'Key-V', ctrl: true, alt: false, shift: false, meta: false } },
    { shortcut: { code: 'F13', ctrl: false, alt: false, shift: false, meta: false } },
    { shortcut: { code: 'Space', ctrl: false, alt: false, shift: true, meta: false } },
    [],
  ]) {
    assert.throws(() => sanitizePreferences(patch, base), (error) => {
      assertConfigError(error, 'invalid-preferences')
      return true
    })
  }
})

test('sanitizePreferences accepts only real shortcut combinations', () => {
  const base = defaultPreferences()
  const valid = [
    { enabled: false, code: 'Space', ctrl: true, alt: false, shift: true, meta: false },
    { enabled: true, code: 'F2', ctrl: false, alt: false, shift: false, meta: false },
    { enabled: true, code: 'F12', ctrl: false, alt: false, shift: false, meta: false },
    { enabled: true, code: 'KeyV', ctrl: false, alt: true, shift: false, meta: false },
    { enabled: true, code: 'Digit1', ctrl: false, alt: false, shift: false, meta: true },
  ]
  for (const shortcut of valid) {
    assert.deepEqual(sanitizePreferences({ shortcut }, base).shortcut, shortcut)
  }
  // The default suggestion itself must always validate.
  assert.deepEqual(sanitizePreferences({ shortcut: base.shortcut }, base), base)
})

test('maskSecret never returns the full stored value', () => {
  assert.equal(maskSecret(''), '')
  assert.equal(maskSecret(undefined), '')
  assert.equal(maskSecret('short'), '…')
  assert.equal(maskSecret('12345678'), '…')
  const masked = maskSecret('sk-abcdefghijklmnop-4f2a')
  assert.equal(masked, 'sk-…4f2a')
  assert.equal(masked.includes('abcdefghijklmnop'), false)
})
