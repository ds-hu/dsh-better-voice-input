/**
 * `bvi-local` — the local half of "more speech models".
 *
 * Registers one official `ctx.speechToText` provider per local sherpa-onnx family (7 in total)
 * when the row is active. The row declares `speechToText` as a hard injection, so it stays
 * inactive while the official experimental speech-to-text row is disabled — Cordis handles that,
 * the plugin must not swallow registration errors.
 *
 * Model files live under the row's `dataRoot` (cordis.patch.yml points it at
 * `<DSH_HOME>/better-voice-input/models`). The selected variant is normally passed by the service
 * as `prepare({ variant })`; as a fallback the provider reads the bundle configuration document
 * (`<DSH_HOME>/better-voice-input/config.json`, the service row's default data root) so a
 * non-default variant also works when the provider is driven directly.
 *
 * @module @ds-hu/dsh-bvi-local
 */
import { readConfig, resolveDataRoot } from '@ds-hu/dsh-bvi-core'
import { LOCAL_MODELS } from '@ds-hu/dsh-bvi-core/catalog/local.js'

import { createLocalProvider } from './provider.js'

export const name = 'bvi-local'
export const inject = ['speechToText']

/**
 * @param {any} ctx cordis context of the row.
 * @returns {((...segments: string[]) => string)|undefined} the `dshHomePath` helper when available.
 */
function dshHomePathOf(ctx) {
  const helper = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : undefined
  return typeof helper === 'function' ? helper : undefined
}

/**
 * Resolve the absolute model directory.
 *
 * `config.dataRoot` wins (the patch supplies `<DSH_HOME>/better-voice-input/models`); otherwise the
 * runtime `dshHomePath` service is the authoritative source. A guessed home directory is never
 * used, because the host process does not necessarily export `DSH_HOME`.
 * @param {any} ctx cordis context of the row.
 * @param {{ dataRoot?: string } | undefined} config row config.
 * @returns {string} absolute model root.
 * @throws {Error} when neither the row config nor `dshHomePath` provides a directory.
 */
function resolveModelsRoot(ctx, config) {
  if (typeof config?.dataRoot === 'string' && config.dataRoot.trim() !== '') return resolveDataRoot(config.dataRoot)
  const dshHomePath = dshHomePathOf(ctx)
  if (dshHomePath === undefined) {
    throw new Error('bvi-local: cannot resolve the model directory (set the row dataRoot or provide the dshHomePath service)')
  }
  return resolveDataRoot(dshHomePath('better-voice-input', 'models'))
}

/**
 * Resolve the bundle state directory that holds `config.json` (the service row's default root).
 * @param {any} ctx cordis context of the row.
 * @returns {string|undefined} absolute state root, or undefined when only a custom model root exists.
 */
function resolveStateRoot(ctx) {
  const dshHomePath = dshHomePathOf(ctx)
  if (dshHomePath === undefined) return undefined
  try {
    return resolveDataRoot(dshHomePath('better-voice-input'))
  } catch {
    return undefined
  }
}

/**
 * Register the seven local providers into the official speech registry.
 *
 * Registration comes first and cleanup last (unregister → dispose provider → await removal), the
 * order the official seam documents. Every provider owns its worker process; unloading the row
 * aborts an in-flight download and stops every worker.
 * @param {any} ctx cordis context of the row.
 * @param {{ dataRoot?: string } | undefined} config row config from cordis.patch.yml.
 * @returns {void}
 */
export function apply(ctx, config) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('bvi-local') : undefined
  const dataRoot = resolveModelsRoot(ctx, config)
  const stateRoot = resolveStateRoot(ctx)
  /**
   * @param {string} message - diagnostic text.
   * @returns {void}
   */
  const log = (message) => { logger?.debug?.(message) }
  /**
   * Read the variant selected in the bundle configuration document. The service normally passes it
   * through `prepare({ variant })`; this fallback keeps direct provider use working.
   * @param {string} providerId - local provider id.
   * @returns {Promise<string|undefined>} configured variant id, when one is saved.
   */
  const readSelectedVariant = async (providerId) => {
    if (stateRoot === undefined) return undefined
    const document = await readConfig(stateRoot)
    const variant = document.local?.[providerId]?.variant
    return typeof variant === 'string' && variant !== '' ? variant : undefined
  }

  for (const model of LOCAL_MODELS) {
    ctx.effect(() => {
      const provider = createLocalProvider({ model, dataRoot, readSelectedVariant, logger: log })
      const unregister = ctx.speechToText.register(provider)
      return async () => {
        const removing = unregister()
        await provider.dispose()
        await removing
      }
    })
  }
}
