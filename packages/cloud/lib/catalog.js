/**
 * Runtime cloud descriptors: the shared metadata catalog joined with this package's vendor
 * adapters.
 *
 * `@ds-hu/dsh-bvi-core` carries the metadata (`CLOUD_CATALOG`) because the service row renders
 * the settings form from it and core must not depend on a row package. The request/response
 * code lives here because a published core tarball cannot resolve sibling workspace paths and
 * an inverse dependency would create a package cycle. This module is the only join point.
 *
 * @module @ds-hu/dsh-bvi-cloud/catalog
 */
import { CLOUD_CATALOG } from '@ds-hu/dsh-bvi-core/catalog/cloud.js'

import * as cohere from './adapters/cohere.js'
import * as dashscope from './adapters/dashscope.js'
import * as deepseek from './adapters/deepseek.js'
import * as elevenlabs from './adapters/elevenlabs.js'
import * as gemini from './adapters/gemini.js'
import * as mimo from './adapters/mimo.js'
import * as openai from './adapters/openai.js'
import * as openrouter from './adapters/openrouter.js'
import * as siliconflow from './adapters/siliconflow.js'
import * as soniox from './adapters/soniox.js'
import * as stepaudio from './adapters/stepaudio.js'
import * as tencent from './adapters/tencent.js'
import * as volc from './adapters/volc.js'
import * as zhipu from './adapters/zhipu.js'
import * as dashscopeStream from './streaming/dashscope.js'
import * as elevenlabsStream from './streaming/elevenlabs.js'
import * as openaiStream from './streaming/openai.js'
import * as sonioxStream from './streaming/soniox.js'
import * as tencentStream from './streaming/tencent.js'
import * as volcStream from './streaming/volc.js'

/** Catalog `vendor` id -> realtime protocol module for the six vendors with a live websocket. */
const STREAMING_ADAPTERS = new Map(
  Object.entries({
    elevenlabs: elevenlabsStream,
    soniox: sonioxStream,
    dashscope: dashscopeStream,
    openai: openaiStream,
    volc: volcStream,
    tencent: tencentStream,
  }),
)

/** Catalog `vendor` id -> adapter module; keys must match `CLOUD_CATALOG[*].vendor`. */
const ADAPTERS = new Map(
  Object.entries({
    siliconflow,
    volc,
    elevenlabs,
    openai,
    openrouter,
    dashscope,
    deepseek,
    gemini,
    mimo,
    tencent,
    soniox,
    stepaudio,
    zhipu,
    cohere,
  }),
)

/**
 * Join every catalog record with its adapter.
 *
 * @returns {Array<Record<string, any>>} runtime descriptors consumed by `createCloudProvider`:
 *   the metadata record plus `buildRequest` + `parseResponse` (13 single-request vendors) or
 *   `execute` (Soniox, whose upload/create/poll/transcript sequence spans several requests).
 *   Records with `streaming: true` also carry `streamingAdapter`, the vendor's realtime websocket
 *   protocol module consumed by `createCloudStreaming`.
 * @throws {Error} when a catalog vendor has no adapter, or an adapter is incomplete.
 */
export function createCloudDescriptors() {
  return CLOUD_CATALOG.map((record) => {
    const adapter = ADAPTERS.get(record.vendor)
    if (adapter === undefined) throw new Error(`@ds-hu/dsh-bvi-cloud: no adapter registered for vendor "${record.vendor}"`)
    /** @type {Record<string, any>} */
    const descriptor = { ...record }
    if (record.streaming === true) {
      const streamModule = STREAMING_ADAPTERS.get(record.vendor)
      if (streamModule === undefined || typeof streamModule.createStreamSession !== 'function') {
        throw new Error(`@ds-hu/dsh-bvi-cloud: vendor "${record.vendor}" declares streaming but has no streaming adapter`)
      }
      descriptor.streamingAdapter = streamModule
    }
    if (typeof adapter.execute === 'function') {
      descriptor.execute = adapter.execute
    } else {
      if (typeof adapter.buildRequest !== 'function' || typeof adapter.parseResponse !== 'function') {
        throw new Error(`@ds-hu/dsh-bvi-cloud: adapter "${record.vendor}" needs execute() or buildRequest()+parseResponse()`)
      }
      descriptor.buildRequest = adapter.buildRequest
      descriptor.parseResponse = adapter.parseResponse
    }
    return descriptor
  })
}

/** Runtime descriptors, resolved once: a vendor/catalog mismatch fails at load time. */
export const CLOUD_DESCRIPTORS = createCloudDescriptors()

/**
 * @param {string} id provider id (`bvi-cloud-<vendor>`)
 * @returns {Record<string, any> | undefined} the runtime descriptor, if the id is known
 */
export function getCloudDescriptor(id) {
  return CLOUD_DESCRIPTORS.find((descriptor) => descriptor.id === id)
}
