/**
 * `bvi-cloud` — the cloud half of "more speech models".
 *
 * Registers one official `ctx.speechToText` provider per cloud vendor (14 in total) when the
 * row is active. The row declares `speechToText` as a hard injection, so it stays inactive
 * while the official experimental speech-to-text row is disabled — Cordis handles that, the
 * plugin must not swallow registration errors.
 *
 * Providers read the shared `config.json` on every transcription (`readConfig`), so key/model
 * changes apply to the next recording without reloading the plugin. Environment variables are
 * a read-only fallback handled by the core factory through `descriptor.fields[].env`.
 *
 * @module @ds-hu/dsh-bvi-cloud
 */
import { createCloudProvider, readConfig } from '@ds-hu/dsh-bvi-core'

import { createCloudStreaming } from './streaming/session.js'

import { CLOUD_DESCRIPTORS } from './catalog.js'

export const name = 'bvi-cloud'
export const inject = ['speechToText']

/**
 * Resolve the directory holding `config.json`.
 *
 * The `bvi-cloud` row has no `dataRoot` config of its own (see cordis.patch.yml): it shares
 * the service row's root. The runtime `dshHomePath` service is the authoritative source —
 * a synthesized `$DSH_HOME` is not guaranteed to exist in the host process, and the core
 * library deliberately does not guess a home directory.
 *
 * @param {any} ctx cordis context of the row
 * @param {{ dataRoot?: string } | undefined} config row config, if any
 * @returns {string} absolute data root
 */
function resolveCloudDataRoot(ctx, config) {
  if (typeof config?.dataRoot === 'string' && config.dataRoot !== '') return config.dataRoot
  const dshHomePath = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : undefined
  if (typeof dshHomePath !== 'function') {
    throw new Error('bvi-cloud: cannot resolve the config directory (the dshHomePath service is unavailable)')
  }
  return dshHomePath('better-voice-input')
}

/**
 * Register the 14 cloud providers into the official speech registry.
 *
 * @param {any} ctx cordis context of the row
 * @param {{ dataRoot?: string } | undefined} config row config from cordis.patch.yml (unused by default)
 */
export function apply(ctx, config) {
  const log = ctx.logger('bvi-cloud')
  const dataRoot = resolveCloudDataRoot(ctx, config)
  const readConfigForProvider = () => readConfig(dataRoot)

  for (const descriptor of CLOUD_DESCRIPTORS) {
    ctx.effect(() => {
      const provider = createCloudProvider(descriptor, {
        readConfig: readConfigForProvider,
        env: process.env,
      })
      // The realtime extension is our own key on the provider object; official consumers ignore
      // it and the service only offers `/stream/*` when it exists. Batch-only vendors never get
      // one, which keeps "live text" honest in the settings page.
      if (descriptor.streaming === true) {
        provider.bviStreaming = createCloudStreaming(descriptor, {
          readConfig: readConfigForProvider,
          env: process.env,
        })
      }
      // Register first, then hand the disposer to Cordis: registration is synchronous and a
      // duplicate id throws here instead of leaving a half-initialized row behind.
      const unregister = ctx.speechToText.register(provider)
      log.info('registered speech provider %s', provider.info.id)
      return async () => {
        await unregister()
        log.info('unregistered speech provider %s', provider.info.id)
      }
    }, `bvi-cloud: ${descriptor.id}`)
  }
}
