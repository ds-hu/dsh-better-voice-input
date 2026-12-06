/**
 * Shared test harness for the two hand-authored browser entries (`packages/service/lib/client.js`
 * and `packages/input/lib/client.js`).
 *
 * The browser entries are classic scripts that register a lazy-CJS module with the Web shell.
 * There is no browser in CI: this module evaluates the source in a `vm` context, supplies a small
 * React-compatible hook runtime, a fake document, fake timers and a fetch stub, and exposes the
 * resulting tree for assertions. Static helpers (module ids, required modules, dictionary parity)
 * live here as well so both client tests share one implementation.
 *
 * The runner follows the same rules as React: hooks are keyed by element position, `useEffect`
 * runs after the tree is committed, `setState` schedules one asynchronous re-render, and a
 * `flush()` call drains microtasks until the component tree settles.
 *
 * @module test/client-harness
 */
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Repository root. */
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Drain the microtask queue (and React-harness re-renders scheduled with `queueMicrotask`).
 * @returns {Promise<void>} resolves once the pending work has run.
 */
export async function flush() {
  for (let round = 0; round < 25; round += 1) {
    await new Promise((resolvePromise) => setImmediate(resolvePromise))
  }
}

/**
 * @param {unknown} a - dependency list.
 * @param {unknown} b - dependency list.
 * @returns {boolean} whether both dependency lists are shallow-equal.
 */
function sameDeps(a, b) {
  if (a === undefined || b === undefined) return false
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (!Object.is(a[index], b[index])) return false
  }
  return true
}

/**
 * Flatten nested child arrays while keeping null/boolean slots: React counts those positions
 * during reconciliation, so dropping them would remount every later sibling on a conditional.
 * @param {unknown} children - element children.
 * @param {unknown[]} out - accumulator.
 * @returns {unknown[]} flat element children.
 */
function pushChildren(children, out) {
  if (children === undefined) return out
  if (Array.isArray(children)) {
    for (const child of children) pushChildren(child, out)
    return out
  }
  out.push(children)
  return out
}

/**
 * Create the minimal React runtime the browser entries use: elements, hooks and a render loop.
 * @returns {{
 *   createElement: (type: unknown, props?: Record<string, any>|null, ...children: unknown[]) => any,
 *   useState: (initial: unknown) => [unknown, (next: unknown) => void],
 *   useRef: (initial: unknown) => { current: unknown },
 *   useMemo: (factory: () => unknown, deps?: unknown[]) => unknown,
 *   useCallback: (factory: Function, deps?: unknown[]) => Function,
 *   useEffect: (effect: () => (() => void)|void, deps?: unknown[]) => void,
 *   render: (element: any) => any,
 *   text: (tree?: any) => string,
 *   find: (predicate: (node: any) => boolean, tree?: any) => any,
 *   findByTestId: (id: string, tag?: string) => any,
 *   findAllByTestId: (id: string, tag?: string) => any[],
 *   unmount: () => void,
 *   renders: () => number,
 * }} hook runtime plus render helpers.
 */
export function createReactRuntime() {
  /** @type {Map<string, any[]>} hook lists per component instance (position + component identity). */
  const hookStore = new Map()
  /** @type {WeakMap<Function, number>} stable identity for each component function. */
  const typeIds = new WeakMap()
  let nextTypeId = 1

  /**
   * @param {Function} type - component function.
   * @returns {number} stable component identity.
   */
  function typeIdOf(type) {
    let id = typeIds.get(type)
    if (id === undefined) {
      id = nextTypeId
      nextTypeId += 1
      typeIds.set(type, id)
    }
    return id
  }
  /** @type {Array<{ entry: any, deps: unknown[]|undefined, effect: Function }>} */
  const pendingEffects = []
  let currentHooks = null
  let currentIndex = 0
  let rootElement = null
  let tree = null
  let scheduled = false
  let renderCount = 0
  let mounted = true

  /**
   * @param {unknown} initial - initial state value or lazy initializer.
   * @returns {[unknown, (next: unknown) => void]} state pair.
   */
  function useState(initial) {
    const index = currentIndex
    currentIndex += 1
    let entry = currentHooks[index]
    if (entry === undefined) {
      entry = { value: typeof initial === 'function' ? initial() : initial, setter: null }
      currentHooks[index] = entry
    }
    if (entry.setter === null) {
      entry.setter = (next) => {
        const value = typeof next === 'function' ? next(entry.value) : next
        if (Object.is(value, entry.value)) return
        entry.value = value
        scheduleRender()
      }
    }
    return [entry.value, entry.setter]
  }

  /**
   * @param {unknown} initial - initial ref value.
   * @returns {{ current: unknown }} stable ref object.
   */
  function useRef(initial) {
    const index = currentIndex
    currentIndex += 1
    let entry = currentHooks[index]
    if (entry === undefined) {
      entry = { ref: { current: initial } }
      currentHooks[index] = entry
    }
    return entry.ref
  }

  /**
   * @param {() => unknown} factory - value factory.
   * @param {unknown[]} [deps] - dependencies.
   * @returns {unknown} memoized value.
   */
  function useMemo(factory, deps) {
    const index = currentIndex
    currentIndex += 1
    let entry = currentHooks[index]
    if (entry === undefined || (deps !== undefined && !sameDeps(entry.deps, deps))) {
      entry = { value: factory(), deps: deps === undefined ? undefined : deps.slice() }
      currentHooks[index] = entry
    }
    return entry.value
  }

  /**
   * @param {Function} factory - callback factory.
   * @param {unknown[]} [deps] - dependencies.
   * @returns {Function} memoized callback.
   */
  function useCallback(factory, deps) {
    const index = currentIndex
    currentIndex += 1
    let entry = currentHooks[index]
    if (entry === undefined || (deps !== undefined && !sameDeps(entry.deps, deps))) {
      entry = { value: factory, deps: deps === undefined ? undefined : deps.slice() }
      currentHooks[index] = entry
    }
    return entry.value
  }

  /**
   * @param {() => (() => void)|void} effect - effect body returning an optional cleanup.
   * @param {unknown[]} [deps] - dependencies.
   * @returns {void}
   */
  function useEffect(effect, deps) {
    const index = currentIndex
    currentIndex += 1
    const entry = currentHooks[index] ?? {}
    if (deps !== undefined && entry.effectDeps !== undefined && sameDeps(entry.effectDeps, deps)) {
      currentHooks[index] = entry
      return
    }
    entry.effectDeps = deps === undefined ? undefined : deps.slice()
    currentHooks[index] = entry
    pendingEffects.push({ entry, deps, effect })
  }

  /**
   * @param {unknown} type - element type.
   * @param {Record<string, any>|null} [props] - element props.
   * @param {...unknown} children - element children.
   * @returns {{ __element: true, type: unknown, props: Record<string, any> }} element.
   */
  function createElement(type, props, ...children) {
    const elementProps = { ...(props ?? {}) }
    const flat = pushChildren(children, [])
    if (flat.length > 0) elementProps.children = flat
    return { __element: true, type, props: elementProps }
  }

  /**
   * @param {unknown} element - element or scalar to render.
   * @param {string} path - stable instance path used to key hooks.
   * @returns {any} render node or null.
   */
  function renderNode(element, path) {
    if (element === null || element === undefined || element === false || element === true) return null
    if (typeof element === 'string' || typeof element === 'number') return { text: String(element) }
    if (Array.isArray(element)) {
      /** @type {any[]} */
      const nodes = []
      element.forEach((child, index) => {
        const node = renderNode(child, `${path}.${index}`)
        if (node !== null) nodes.push(node)
      })
      return nodes
    }
    if (typeof element !== 'object' || element.__element !== true) return null
    const { type, props } = element
    if (typeof type === 'function') {
      const instanceKey = `${path}#${typeIdOf(type)}`
      const previous = hookStore.get(instanceKey)
      currentHooks = previous ?? []
      hookStore.set(instanceKey, currentHooks)
      currentIndex = 0
      const output = type(props)
      return renderNode(output, `${path}/out`)
    }
    const children = pushChildren(props.children, []).map((child, index) => renderNode(child, `${path}.${index}`))
    const hostProps = { ...props }
    delete hostProps.children
    return { tag: String(type), props: hostProps, children: children.filter((child) => child !== null) }
  }

  /** Run the effects queued by the last render and schedule a re-render if they set state. */
  function runEffects() {
    const queue = pendingEffects.splice(0)
    for (const { entry, effect } of queue) {
      if (typeof entry.cleanup === 'function') entry.cleanup()
      const cleanup = effect()
      entry.cleanup = typeof cleanup === 'function' ? cleanup : undefined
    }
  }

  /** Re-render the root element synchronously. */
  function doRender() {
    if (!mounted || rootElement === null) return
    currentHooks = null
    currentIndex = 0
    tree = renderNode(rootElement, 'root')
    renderCount += 1
    runEffects()
  }

  /** Schedule one asynchronous re-render (mirrors React batching). */
  function scheduleRender() {
    if (scheduled || !mounted) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      doRender()
    })
  }

  /**
   * @param {any} element - root element.
   * @returns {any} first rendered tree.
   */
  function render(element) {
    rootElement = element
    doRender()
    return tree
  }

  /**
   * @param {any} [node] - tree node or a whole tree.
   * @returns {string} concatenated visible text.
   */
  function text(node = tree) {
    if (node === null || node === undefined) return ''
    if (Array.isArray(node)) return node.map((child) => text(child)).join(' ')
    if (typeof node.text === 'string') return node.text
    if (Array.isArray(node.children)) return node.children.map((child) => text(child)).join(' ')
    return ''
  }

  /**
   * @param {any} node - tree node.
   * @param {any[]} out - accumulator.
   * @returns {any[]} host nodes in document order.
   */
  function flatten(node, out = []) {
    if (node === null || node === undefined) return out
    if (Array.isArray(node)) {
      for (const child of node) flatten(child, out)
      return out
    }
    if (typeof node.tag !== 'string') return out
    out.push(node)
    if (Array.isArray(node.children)) for (const child of node.children) flatten(child, out)
    return out
  }

  /**
   * @param {(node: any) => boolean} predicate - node predicate.
   * @param {any} [node] - tree to search (defaults to the current tree).
   * @returns {any} first matching host node.
   */
  function find(predicate, node = tree) {
    return flatten(node).find(predicate)
  }

  /**
   * @param {string} id - `data-bvi` test id.
   * @param {string} [tag] - optional tag restriction.
   * @returns {any} first matching node.
   */
  function findByTestId(id, tag) {
    return find((node) => node.props['data-bvi'] === id && (tag === undefined || node.tag === tag))
  }

  /**
   * @param {string} id - `data-bvi` test id.
   * @param {string} [tag] - optional tag restriction.
   * @returns {any[]} matching nodes.
   */
  function findAllByTestId(id, tag) {
    return flatten(tree).filter((node) => node.props['data-bvi'] === id && (tag === undefined || node.tag === tag))
  }

  /** Stop rendering and run every cleanup. */
  function unmount() {
    mounted = false
    for (const hooks of hookStore.values()) {
      for (const entry of hooks) {
        if (entry !== null && typeof entry.cleanup === 'function') {
          entry.cleanup()
          entry.cleanup = undefined
        }
      }
    }
  }

  return {
    createElement,
    useState,
    useRef,
    useMemo,
    useCallback,
    useEffect,
    render,
    text,
    find,
    findByTestId,
    findAllByTestId,
    flatten: (node = tree) => flatten(node),
    unmount,
    renders: () => renderCount,
    tree: () => tree,
  }
}

/**
 * Create the tiny `document` the client entries touch while injecting their stylesheet.
 * @returns {any} document stub with a `head` that records appended nodes.
 */
export function createDocumentStub() {
  /**
   * @param {string} tagName - element name.
   * @returns {any} element stub.
   */
  function createElementStub(tagName) {
    /** @type {any} */
    const element = {
      tagName: String(tagName).toUpperCase(),
      attributes: {},
      textContent: '',
      children: [],
      parentNode: null,
      setAttribute(name, value) {
        element.attributes[String(name)] = String(value)
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(element.attributes, name) ? element.attributes[name] : null
      },
      appendChild(child) {
        element.children.push(child)
        child.parentNode = element
        return child
      },
      removeChild(child) {
        const index = element.children.indexOf(child)
        if (index >= 0) element.children.splice(index, 1)
        if (child.parentNode === element) child.parentNode = null
        return child
      },
      remove() {
        if (element.parentNode !== null) element.parentNode.removeChild(element)
      },
    }
    return element
  }

  /** @type {any} */
  const head = createElementStub('head')
  const document = {
    head,
    createElement: createElementStub,
    /**
     * @param {string} _selector - only the style tags are ever queried by the test
     * @returns {any[]} matching appended nodes.
     */
    querySelectorAll(_selector) {
      return head.children.filter((node) => node.tagName === 'STYLE')
    },
  }
  return document
}

/**
 * Create one `Ctrl`-style plugin context stub for client entries (and the service host row).
 * Effects execute immediately and their disposers are collected, matching Cordis.
 * @param {{
 *   services?: Record<string, any>,
 *   localeActive?: string,
 *   logger?: (...args: any[]) => any,
 * }} [options] - service stubs.
 * @returns {any} context stub with `records` and `dispose()`.
 */
export function createContextStub(options = {}) {
  const services = options.services ?? {}
  const localeActive = options.localeActive ?? 'zh'
  const dictionaries = new Map()
  /** @type {any[]} */
  const disposers = []
  const records = { effects: [], locale: [], slots: [], logs: [], injected: [] }

  /**
   * @param {string} template - dictionary template.
   * @param {Record<string, unknown>} [params] - placeholders.
   * @returns {string} interpolated text.
   */
  function interpolate(template, params) {
    let out = template
    if (params !== undefined) {
      for (const name of Object.keys(params)) out = out.split(`{${name}}`).join(String(params[name]))
    }
    return out
  }

  /**
   * @param {string} namespace - dictionary namespace.
   * @returns {(key: string, params?: Record<string, unknown>) => string} translator.
   */
  function bind(namespace) {
    return (key, params) => {
      const entry = dictionaries.get(namespace)
      if (entry === undefined) return key
      const language = String(localeActive).toLowerCase().startsWith('en') ? 'en' : 'zh'
      const dictionary = entry[language] ?? entry.zh ?? {}
      const template = Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : key
      return interpolate(template, params)
    }
  }

  const locale = {
    register(namespace, dictionary) {
      records.locale.push({ namespace, dictionary })
      dictionaries.set(namespace, dictionary)
      return () => dictionaries.delete(namespace)
    },
    bind,
    getLocale() {
      return { active: localeActive }
    },
  }

  const slots = {
    inject(name, callback) {
      records.injected.push(name)
      const cleanup = callback()
      return cleanup
    },
    register(definition, component) {
      records.slots.push({ definition, component })
      return () => {}
    },
  }

  /**
   * @param {...any} args - logger arguments (scoped name first for the host-style logger).
   * @returns {any} scoped logger.
   */
  function logger(...args) {
    records.logs.push(args)
    return {
      debug() {},
      info() {},
      warn() {},
      error() {},
    }
  }

  const ctx = {
    records,
    get(service) {
      return services[service]
    },
    effect(execute, label) {
      records.effects.push({ label, execute })
      const cleanup = execute()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return cleanup
    },
    locale,
    slots,
    logger,
    async dispose() {
      while (disposers.length > 0) {
        const cleanup = disposers.pop()
            await cleanup()
      }
    },
  }
  return ctx
}

/**
 * Fake timers: nothing fires on its own, so a test can inspect or trigger polling explicitly.
 * @returns {any} timer facade with `tasks`, `pending()`, `run(id)` and `runAll()`.
 */
export function createFakeTimers() {
  let nextId = 1
  /** @type {Map<number, { id: number, fn: Function, ms: number, repeat: boolean }>} */
  const tasks = new Map()

  /**
   * @param {Function} fn - callback.
   * @param {number} ms - delay.
   * @param {boolean} repeat - interval when true.
   * @returns {number} timer id.
   */
  function add(fn, ms, repeat) {
    const id = nextId
    nextId += 1
    tasks.set(id, { id, fn, ms: Number(ms) || 0, repeat })
    return id
  }

  return {
    setTimeout: (fn, ms) => add(fn, ms, false),
    setInterval: (fn, ms) => add(fn, ms, true),
    clearTimeout: (id) => tasks.delete(id),
    clearInterval: (id) => tasks.delete(id),
    tasks,
    pending: () => tasks.size,
    run(id) {
      const task = tasks.get(id)
      if (task === undefined) return false
      if (!task.repeat) tasks.delete(id)
      task.fn()
      return true
    },
    runAll() {
      for (const [id, task] of [...tasks.entries()]) {
        if (!task.repeat) tasks.delete(id)
        task.fn()
      }
    },
  }
}

/**
 * Create one recording `fetch` stub.
 * @param {(call: { url: string, init: any, method: string, json: any }) => any | Promise<any>} handler -
 *   returns `{ status?, body? }` or throws/rejects.
 * @returns {any} fetch implementation with a `calls` array.
 */
export function createFetchStub(handler) {
  /** @type {Array<{ url: string, init: any, method: string, json: any }>} */
  const calls = []
  async function fetchImpl(url, init = {}) {
    let json
    if (typeof init.body === 'string' && init.body.length > 0) {
      try {
        json = JSON.parse(init.body)
      } catch {
        json = undefined
      }
    }
    const call = { url: String(url), init, method: init.method ?? 'GET', json }
    calls.push(call)
    const result = await handler(call)
    if (result instanceof Error) throw result
    const status = typeof result?.status === 'number' ? result.status : 200
    const text = result?.body === undefined ? '' : JSON.stringify(result.body)
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        return result?.body === undefined ? null : JSON.parse(text)
      },
      async text() {
        return text
      },
    }
  }
  fetchImpl.calls = calls
  return fetchImpl
}

/**
 * Load one classic browser entry and call its module factory.
 * @param {{
 *   file: string,
 *   react: ReturnType<typeof createReactRuntime>,
 *   document: any,
 *   fetch: any,
 *   timers: ReturnType<typeof createFakeTimers>,
 * }} options - browser environment.
 * @returns {{ module: any, plugin: any, source: string, require: (name: string) => any }} loaded module
 *   (the module object registered with the shell, the plugin it returns and its source text).
 */
export function loadClientModule(options) {
  const { file, react, document, fetch: fetchImpl, timers } = options
  const source = readFileSync(file, 'utf8')
  /** @type {any} */
  let registered = null
  const window = {
    __ModuleLoader__: {
      load(module) {
        registered = module
      },
    },
  }
  const sandbox = {
    window,
    document,
    fetch: fetchImpl,
    AbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    console,
    queueMicrotask,
  }
  const context = vm.createContext(sandbox)
  const script = new vm.Script(source, { filename: file })
  script.runInContext(context)
  if (registered === null) throw new Error(`${file} did not call window.__ModuleLoader__.load({...})`)
  const require = (name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require(${JSON.stringify(name)}): browser entries may only require "react"`)
  }
  const plugin = registered.factory(require)
  return { module: registered, plugin, source, require }
}

/**
 * @param {string} source - classic client source.
 * @returns {string[]} every module specifier the source calls `require()` with, unique.
 */
export function requiredModules(source) {
  /** @type {string[]} */
  const names = []
  const pattern = /\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/gu
  let match
  while ((match = pattern.exec(source)) !== null) {
    if (!names.includes(match[2])) names.push(match[2])
  }
  return names
}

/**
 * Evaluate the registration static contract of a classic client module.
 * @param {{ source: string, module: any, plugin: any }} loaded - result of `loadClientModule`.
 * @returns {{ id: string, requires: string[], pluginName: string, inject: string[] }} facts for assertions.
 */
export function staticContract(loaded) {
  return {
    id: loaded.module.id,
    requires: requiredModules(loaded.source),
    pluginName: loaded.plugin.name,
    inject: Array.isArray(loaded.plugin.inject) ? Array.from(loaded.plugin.inject) : [],
  }
}

/**
 * Compare the key sets of the zh and en dictionaries of one client module test hook.
 * @param {{ zh: Record<string, string>, en: Record<string, string> }} dictionaries - both dictionaries.
 * @returns {{ zh: string[], en: string[], missingInZh: string[], missingInEn: string[] }} parity facts.
 */
export function dictionaryParity(dictionaries) {
  const zh = Object.keys(dictionaries.zh).sort()
  const en = Object.keys(dictionaries.en).sort()
  return {
    zh,
    en,
    missingInZh: en.filter((key) => !zh.includes(key)),
    missingInEn: zh.filter((key) => !en.includes(key)),
  }
}
