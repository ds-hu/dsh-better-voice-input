#!/usr/bin/env node
/**
 * Verify what `npm publish` would actually ship, before a tag does it for real.
 *
 * `npm publish` silently omits files that are missing from a manifest's `files` list; a published
 * package that lost its LICENSE, locale dictionary or browser entry is not fixable after the fact
 * (npm forbids republishing a version). This script asks npm for the dry-run tarball contents of
 * the bundle and every workspace package and asserts the important paths are present.
 *
 * Runs in CI after `npm ci`; it never builds or installs anything itself.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')

/** Paths every package must publish. */
const COMMON = ['LICENSE', 'NOTICE', 'package.json']

/** Per-package requirements, keyed by directory relative to the repository root. */
const REQUIREMENTS = new Map([
  ['.', [
    'lib/index.js',
    'cordis.patch.yml',
    'icon.svg',
    'locale/zh.json',
    'locale/en.json',
    'README.md',
    'README.en.md',
    'docs/DETAIL.md',
    'docs/DETAIL.zh.md',
    'docs/ARCHITECTURE.md',
    'docs/VERIFICATION.md',
    'docs/preview-settings.svg',
    'docs/preview-settings-en.svg',
    'docs/CONTRACTS.md',
  ]],
  ['packages/core', ['lib/index.js', 'lib/catalog/cloud.js', 'lib/catalog/local.js']],
  ['packages/service', ['lib/index.js', 'lib/client.js', 'icon.svg', 'locale/zh.json', 'locale/en.json']],
  ['packages/cloud', ['lib/index.js', 'icon.svg', 'locale/zh.json', 'locale/en.json']],
  ['packages/local', ['lib/index.js', 'icon.svg', 'locale/zh.json', 'locale/en.json']],
  ['packages/input', ['lib/index.js', 'lib/client.js', 'icon.svg', 'locale/zh.json', 'locale/en.json']],
])

/**
 * @param {string} directory - package directory relative to the repository root.
 * @returns {{ manifest: Record<string, any>, files: string[] }} manifest and shipped paths.
 */
function packDryRun(directory) {
  const cwd = path.join(REPO_ROOT, directory)
  const manifest = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'))
  const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_loglevel: 'error' },
  })
  const report = JSON.parse(output)
  const entry = Array.isArray(report) ? report[0] : report
  const files = (entry.files ?? []).map((file) => file.path)
  return { manifest, files }
}

let failures = 0
const rootVersion = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version

for (const [directory, extra] of REQUIREMENTS) {
  const label = directory === '.' ? '@ds-hu/dsh-better-voice-input' : directory
  const { manifest, files } = packDryRun(directory)
  const required = [...COMMON, ...extra]
  const missing = required.filter((file) => !files.includes(file))
  if (missing.length > 0) {
    failures += 1
    console.error(`✗ ${label}: missing from the tarball: ${missing.join(', ')}`)
  }
  if (manifest.version !== rootVersion) {
    failures += 1
    console.error(`✗ ${label}: version ${manifest.version} does not match the bundle ${rootVersion}`)
  }
  for (const forbidden of files.filter((file) => file.startsWith('test/') || file.includes('node_modules/'))) {
    failures += 1
    console.error(`✗ ${label}: must not publish ${forbidden}`)
  }
  const leak = files.find((file) => file.startsWith('docs/research/'))
  if (leak !== undefined) {
    failures += 1
    console.error(`✗ ${label}: internal research notes must not be published (${leak})`)
  }
  if (missing.length === 0 && manifest.version === rootVersion) {
    console.log(`✓ ${label}: ${files.length} files, version ${manifest.version}`)
  }
}

if (failures > 0) {
  console.error(`\n${failures} packaging problem(s) found`)
  process.exit(1)
}
console.log('\nAll package payloads match their manifest contract')
