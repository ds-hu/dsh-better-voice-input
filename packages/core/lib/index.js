/**
 * `@ds-hu/dsh-bvi-core` — the shared host library of the better-voice-input bundle.
 *
 * The library carries the pieces every host half needs and none of the DSH integration: the
 * configuration document, WAV intake/conversion, the cloud HTTP helpers and the vendor-neutral
 * cloud provider factory. It is never a Loader row.
 *
 * The two catalogs (`CLOUD_CATALOG` in `./catalog/cloud.js`, assembled into runtime descriptors by
 * `@ds-hu/dsh-bvi-cloud`; `LOCAL_MODELS` in `./catalog/local.js`, owned by `@ds-hu/dsh-bvi-local`)
 * are data modules shipped by their owning components. Consumers may import them from the package
 * subpath (`@ds-hu/dsh-bvi-core/catalog/cloud.js`, `.../catalog/local.js`); the service loads them
 * tolerantly so it can boot while a component package is absent.
 *
 * @module @ds-hu/dsh-bvi-core
 */
export {
  CONFIG_VERSION,
  ConfigError,
  defaultConfig,
  resolveDataRoot,
  readConfig,
  writeConfig,
  updateConfig,
  defaultPreferences,
  sanitizePreferences,
  maskSecret,
} from './config-store.js'
export {
  WavError,
  parseWav,
  validateWav,
  wavToFloat32,
  wavToPcm16,
  encodeWav,
  resampleLinear,
  MAX_WAV_BYTES,
} from './wav.js'
export {
  PROVIDER_ERROR_CODES,
  ProviderError,
  fetchJson,
  postJson,
  postMultipart,
  timeoutSignal,
} from './http.js'
export { createCloudProvider, readProviderSettings, resolveProviderSettings } from './cloud-provider.js'
export { CLOUD_CATALOG } from './catalog/cloud.js'
export { LOCAL_MODELS, SHARED_ASSETS } from './catalog/local.js'
