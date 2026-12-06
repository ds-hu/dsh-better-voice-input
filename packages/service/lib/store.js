/**
 * The configuration document handle the service passes around.
 *
 * It is deliberately tiny: the API only needs "read the current config" and "apply one mutation
 * atomically", while tests can inject a temporary data root without touching the host.
 *
 * @module @ds-hu/dsh-bvi-service/lib/store
 */
import { readConfig, updateConfig } from '@ds-hu/dsh-bvi-core'

/**
 * @param {{ dataRoot: string }} options - explicit data root.
 * @returns {{
 *   dataRoot: string,
 *   read: () => Promise<Record<string, any>>,
 *   update: (mutate: (config: Record<string, any>) => unknown | Promise<unknown>) => Promise<Record<string, any>>,
 * }} configuration store handle.
 */
export function createConfigStore({ dataRoot }) {
  return {
    dataRoot,
    read: () => readConfig(dataRoot),
    update: (mutate) => updateConfig(dataRoot, mutate),
  }
}
