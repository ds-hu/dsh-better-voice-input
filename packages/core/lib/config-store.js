/**
 * The always-on configuration document of the bundle: `<dataRoot>/config.json`.
 *
 * One JSON file holds every provider's settings, the local-model variant choices and the
 * composer preferences. It is read before every mutation and written atomically (same-directory
 * temporary file + rename) with owner-only permissions; updates from this process are serialized
 * through one promise chain per data root so two browser requests can never interleave a
 * read-modify-write. A file that cannot be parsed is never silently rewritten: callers get a
 * {@link ConfigError} so the settings page can report the damage.
 *
 * @module @ds-hu/dsh-bvi-core/config-store
 */
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/** Schema version written by this build. */
export const CONFIG_VERSION = 1

/** Name of the configuration document inside the data root. */
const CONFIG_FILE = 'config.json'
/** Only the owner may enter the data root. */
const DIRECTORY_MODE = 0o700
/** Only the owner may read the document; it holds API keys. */
const FILE_MODE = 0o600

/** One request that cannot proceed, carrying a stable machine code. */
export class ConfigError extends Error {
  /**
   * @param {string} code - stable code shown to the settings page.
   * @param {string} message - human-readable explanation.
   * @param {ErrorOptions} [options] - native error options.
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'ConfigError'
    this.code = code
  }
}

/**
 * @param {unknown} value - candidate.
 * @returns {value is Record<string, any>} whether the value is a plain JSON object.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {unknown} error - thrown value.
 * @returns {string} readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** `KeyboardEvent.code` values that are modifiers by themselves: never a valid trigger. */
const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'Fn',
  'FnLock',
  'NumLock',
  'ScrollLock',
  'Symbol',
  'SymbolLock',
])

/** A shortcut code is one `KeyboardEvent.code` token written with letters/digits only. */
const SHORTCUT_CODE_PATTERN = /^[A-Za-z0-9]{1,32}$/
/** Function keys are the only trigger once every ctrl/alt/meta modifier is off. */
const FUNCTION_KEY_PATTERN = /^F(?:[1-9]|1[0-2])$/
/** The default shortcut suggestion: hold Ctrl+Shift+Space. */
const DEFAULT_SHORTCUT = Object.freeze({
  enabled: false,
  code: 'Space',
  ctrl: true,
  alt: false,
  shift: true,
  meta: false,
})

/**
 * @param {unknown} value - candidate shortcut.
 * @returns {boolean} whether the complete object is a valid shortcut.
 */
function isValidShortcut(value) {
  if (!isPlainObject(value)) return false
  if (typeof value.enabled !== 'boolean') return false
  for (const key of ['ctrl', 'alt', 'shift', 'meta']) {
    if (typeof value[key] !== 'boolean') return false
  }
  if (typeof value.code !== 'string' || !SHORTCUT_CODE_PATTERN.test(value.code)) return false
  if (MODIFIER_CODES.has(value.code)) return false
  if (!value.ctrl && !value.alt && !value.meta && !FUNCTION_KEY_PATTERN.test(value.code)) return false
  return true
}

/**
 * Merge a (possibly partial) shortcut patch over one base object and keep only the known keys.
 * @param {unknown} value - candidate shortcut.
 * @param {Record<string, any>} base - complete shortcut used for missing keys.
 * @returns {{ enabled: boolean, code: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }|undefined} merged shortcut, or undefined when invalid.
 */
function mergeShortcut(value, base) {
  if (!isPlainObject(value)) return undefined
  const candidate = {
    enabled: value.enabled === undefined ? base.enabled : value.enabled,
    code: value.code === undefined ? base.code : value.code,
    ctrl: value.ctrl === undefined ? base.ctrl : value.ctrl,
    alt: value.alt === undefined ? base.alt : value.alt,
    shift: value.shift === undefined ? base.shift : value.shift,
    meta: value.meta === undefined ? base.meta : value.meta,
  }
  return isValidShortcut(candidate) ? candidate : undefined
}

/**
 * @param {Record<string, any>} value - shortcut object.
 * @returns {{ enabled: boolean, code: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }} a fresh copy safe to persist.
 */
function shortcutCopy(value) {
  return {
    enabled: value.enabled,
    code: value.code,
    ctrl: value.ctrl,
    alt: value.alt,
    shift: value.shift,
    meta: value.meta,
  }
}

/**
 * Per-key preference validation. The same rules serve the tolerant read path (invalid entries
 * fall back to the default) and the strict write path (`sanitizePreferences` rejects them).
 * @type {Record<string, { valid: (value: unknown) => boolean, describe: string }>}
 */
const PREFERENCE_RULES = Object.freeze({
  releaseAction: {
    valid: (value) => value === 'insert' || value === 'send',
    describe: "'insert' or 'send'",
  },
  holdDelayMs: {
    valid: (value) => Number.isInteger(value) && value >= 150 && value <= 1000,
    describe: 'an integer between 150 and 1000',
  },
  cancelDistancePx: {
    valid: (value) => Number.isInteger(value) && value >= 40 && value <= 200,
    describe: 'an integer between 40 and 200',
  },
  hintDismissed: {
    valid: (value) => typeof value === 'boolean',
    describe: 'a boolean',
  },
  composerHint: {
    valid: (value) => typeof value === 'boolean',
    describe: 'a boolean',
  },
  streaming: {
    valid: (value) => typeof value === 'boolean',
    describe: 'a boolean',
  },
  shortcut: {
    valid: isValidShortcut,
    describe: 'a shortcut object ({ enabled, code, ctrl, alt, shift, meta })',
  },
})

/**
 * @returns {Record<string, unknown>} the default composer preferences.
 */
export function defaultPreferences() {
  return {
    releaseAction: 'insert',
    holdDelayMs: 280,
    cancelDistancePx: 72,
    hintDismissed: false,
    composerHint: true,
    streaming: true,
    shortcut: shortcutCopy(DEFAULT_SHORTCUT),
  }
}

/**
 * @returns {Record<string, any>} a fresh default configuration document.
 */
export function defaultConfig() {
  return {
    version: CONFIG_VERSION,
    providers: {},
    local: {},
    preferences: defaultPreferences(),
  }
}

/**
 * Resolve the state directory the caller already chose.
 *
 * The library never guesses a home directory: the row config (`dataRoot`) or the host's
 * `dshHomePath(...)` is the source of truth, and tests pass a temporary directory.
 * @param {unknown} input - absolute or relative data-root path, or `{ dataRoot }`.
 * @returns {string} resolved absolute data root.
 * @throws {ConfigError} when no explicit data root was supplied.
 */
export function resolveDataRoot(input) {
  const value = typeof input === 'string' ? input : isPlainObject(input) ? input.dataRoot : undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(
      'missing-data-root',
      'dataRoot is required: pass config.dataRoot or ctx.get("dshHomePath")("better-voice-input")',
    )
  }
  return resolve(value)
}

/**
 * @param {string} dataRoot - resolved data root.
 * @returns {string} path of the configuration document.
 */
function configFileOf(dataRoot) {
  return join(dataRoot, CONFIG_FILE)
}

/**
 * @param {unknown} value - candidate preferences object.
 * @returns {Record<string, unknown>} defaults with every valid persisted entry applied.
 */
function readPreferences(value) {
  const next = defaultPreferences()
  if (value === undefined) return next
  if (!isPlainObject(value)) throw new ConfigError('invalid-config', 'config.preferences must be a JSON object')
  for (const [key, rule] of Object.entries(PREFERENCE_RULES)) {
    const candidate = value[key]
    if (key === 'shortcut') {
      // A partial stored shortcut is merged over the default; an invalid one falls back to it.
      const merged = mergeShortcut(candidate, next.shortcut)
      if (merged !== undefined) next.shortcut = merged
      continue
    }
    if (rule.valid(candidate)) next[key] = candidate
  }
  return next
}

/**
 * @param {unknown} value - candidate provider/local map.
 * @param {string} label - document path used in errors.
 * @returns {Record<string, Record<string, unknown>>} a shallow copy of every entry.
 */
function normalizeEntries(value, label) {
  if (value === undefined) return {}
  if (!isPlainObject(value)) throw new ConfigError('invalid-config', `config.${label} must be a JSON object`)
  /** @type {Record<string, Record<string, unknown>>} */
  const entries = {}
  for (const [id, entry] of Object.entries(value)) {
    if (!isPlainObject(entry)) throw new ConfigError('invalid-config', `config.${label}.${id} must be a JSON object`)
    entries[id] = { ...entry }
  }
  return entries
}

/**
 * Validate one document and return the shape this build understands.
 * @param {unknown} value - candidate configuration.
 * @param {string} [source] - label used in error messages.
 * @returns {Record<string, any>} normalized configuration.
 * @throws {ConfigError} when the document is structurally corrupt or written by a newer build.
 */
function normalizeConfig(value, source = 'config') {
  if (!isPlainObject(value)) throw new ConfigError('invalid-config', `${source} must be a JSON object`)
  const version = value.version ?? CONFIG_VERSION
  if (!Number.isInteger(version) || version < 1) {
    throw new ConfigError('invalid-config', `${source}.version must be a positive integer`)
  }
  if (version > CONFIG_VERSION) {
    throw new ConfigError(
      'unsupported-version',
      `${source}.version ${version} is newer than the supported version ${CONFIG_VERSION}`,
    )
  }
  return {
    version,
    providers: normalizeEntries(value.providers, 'providers'),
    local: normalizeEntries(value.local, 'local'),
    preferences: readPreferences(value.preferences),
  }
}

/**
 * Read the configuration document.
 *
 * A missing file is the default configuration; a corrupt file throws instead of being rewritten.
 * @param {unknown} dataRoot - explicit data root (see {@link resolveDataRoot}).
 * @returns {Promise<Record<string, any>>} the configuration, deep-merged over defaults.
 * @throws {ConfigError} when the data root is missing, the file is unreadable or corrupt.
 */
export async function readConfig(dataRoot) {
  const root = resolveDataRoot(dataRoot)
  const file = configFileOf(root)
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return defaultConfig()
    throw new ConfigError('read-failed', `cannot read ${file}: ${messageOf(error)}`, { cause: error })
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new ConfigError('invalid-json', `${file} is not valid JSON: ${messageOf(error)}`, { cause: error })
  }
  return normalizeConfig(parsed, file)
}

/**
 * Create the data root with owner-only permissions.
 * @param {string} dataRoot - resolved data root.
 * @returns {Promise<void>} resolves when the directory exists.
 */
async function ensureDataRoot(dataRoot) {
  await mkdir(dataRoot, { recursive: true, mode: DIRECTORY_MODE })
  await chmod(dataRoot, DIRECTORY_MODE).catch(() => {
    /* Filesystems without POSIX modes (Windows) keep the platform default. */
  })
}

/**
 * Write one complete document atomically.
 * @param {unknown} dataRoot - explicit data root.
 * @param {Record<string, any>} config - document to persist.
 * @returns {Promise<Record<string, any>>} the normalized document that was written.
 * @throws {ConfigError} when the document is invalid or cannot be written.
 */
export async function writeConfig(dataRoot, config) {
  const root = resolveDataRoot(dataRoot)
  const normalized = normalizeConfig(config)
  await ensureDataRoot(root)
  const file = configFileOf(root)
  const temporary = join(root, `.${CONFIG_FILE}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, { mode: FILE_MODE })
    await chmod(temporary, FILE_MODE).catch(() => {
      /* The create mode already caps the file at owner access. */
    })
    await rename(temporary, file)
    await chmod(file, FILE_MODE).catch(() => {
      /* Best effort: a pre-existing file keeps the create mode after rename. */
    })
  } catch (error) {
    await unlink(temporary).catch(() => {
      /* Nothing to clean when the temporary file was never created. */
    })
    throw new ConfigError('write-failed', `cannot write ${file}: ${messageOf(error)}`, { cause: error })
  }
  return normalized
}

/**
 * Per-data-root tails of the read-modify-write chain; the tail never rejects.
 * @type {Map<string, Promise<void>>}
 */
const updateQueues = new Map()

/**
 * Serialize one read-modify-write cycle and persist the result atomically.
 *
 * The mutator receives a structured clone and may be asynchronous. Concurrent updates for the
 * same data root run in call order, so a browser double-submit can never lose a field.
 * @param {unknown} dataRoot - explicit data root.
 * @param {(config: Record<string, any>) => unknown | Promise<unknown>} mutate - in-place mutator.
 * @returns {Promise<Record<string, any>>} the next persisted configuration.
 * @throws {ConfigError} when the document cannot be read, validated or written.
 */
export function updateConfig(dataRoot, mutate) {
  const root = resolveDataRoot(dataRoot)
  if (typeof mutate !== 'function') {
    throw new ConfigError('invalid-mutate', 'updateConfig requires a mutate function')
  }
  const previous = updateQueues.get(root) ?? Promise.resolve()
  const next = previous.then(async () => {
    const current = await readConfig(root)
    const draft = structuredClone(current)
    const returned = await mutate(draft)
    const candidate = returned === undefined ? draft : returned
    return await writeConfig(root, /** @type {Record<string, any>} */ (candidate))
  })
  const tail = next.then(
    () => {},
    () => {},
  )
  updateQueues.set(root, tail)
  void tail.then(() => {
    if (updateQueues.get(root) === tail) updateQueues.delete(root)
  })
  return next
}

/**
 * Build the next preferences from one patch, keeping the base for omitted fields.
 *
 * Unknown keys are ignored; an invalid known value throws so the API can answer 400 instead of
 * persisting a value the composer cannot use.
 * @param {unknown} patch - partial preferences from the API.
 * @param {Record<string, any>} [base] - current preferences.
 * @returns {Record<string, unknown>} complete validated preferences.
 * @throws {ConfigError} when a known field carries an invalid value.
 */
export function sanitizePreferences(patch, base = defaultPreferences()) {
  if (patch === undefined || patch === null) return { ...base }
  if (!isPlainObject(patch)) throw new ConfigError('invalid-preferences', 'preferences must be a JSON object')
  const next = { ...base }
  for (const [key, rule] of Object.entries(PREFERENCE_RULES)) {
    const value = patch[key]
    if (value === undefined) continue
    if (key === 'shortcut') {
      // Partial shortcut patches merge over the current value; unknown keys are dropped.
      const merged = mergeShortcut(value, next.shortcut)
      if (merged === undefined) {
        throw new ConfigError('invalid-preferences', `preferences.shortcut must be ${rule.describe}`)
      }
      next.shortcut = merged
      continue
    }
    if (!rule.valid(value)) {
      throw new ConfigError('invalid-preferences', `preferences.${key} must be ${rule.describe}`)
    }
    next[key] = value
  }
  return next
}

/**
 * Mask one secret for display: never returns the full value.
 * @param {unknown} value - stored secret.
 * @returns {string} `''` for an empty value, `'…'` for a short one, otherwise `abc…wxyz`.
 */
export function maskSecret(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  if (value.length <= 8) return '…'
  return `${value.slice(0, 3)}…${value.slice(-4)}`
}
