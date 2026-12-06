/**
 * Unified-language mapping helpers.
 *
 * The settings page exposes the official seam's language codes (`auto, zh, yue, en, ...`)
 * and the official registry validates `language ∈ provider.info.languages` before
 * `transcribe` runs. Each vendor adapter still maps the code to its own parameter value:
 * a mapper returns `undefined` when the parameter must be omitted (which usually means
 * "auto-detect" for that API) and throws for a language the vendor cannot express.
 *
 * Vendors whose request has no language field at all, or whose hint list is narrower
 * than the languages the model recognizes, document their mapper in their own module.
 */
import { providerError } from './_http.js'

/**
 * Strict mapper for vendors that accept every unified code they advertise.
 *
 * @param {string} provider vendor id used in error messages
 * @param {Record<string, string>} table unified code -> vendor value
 * @returns {(language: string | undefined) => string | undefined}
 */
export function strictLanguageMapper(provider, table) {
  return (language) => {
    if (language === undefined || language === null || language === 'auto') return undefined
    const mapped = table[language]
    if (mapped === undefined) throw providerError('unsupported', `${provider}: does not support language "${language}"`)
    return mapped
  }
}

/**
 * Strict mapper for APIs that already take ISO-639-1 codes.
 *
 * @param {string} provider
 * @param {readonly string[]} codes supported codes, `auto` excluded
 * @returns {(language: string | undefined) => string | undefined}
 */
export function identityLanguageMapper(provider, codes) {
  return strictLanguageMapper(provider, Object.fromEntries(codes.map((code) => [code, code])))
}
