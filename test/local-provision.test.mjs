/**
 * Provisioning tests: verified downloads, the dependency-free ZIP reader, the variant installation
 * state machine and in-place imports of an existing model directory.
 *
 * Everything runs against a local `node:http` server and synthetic ZIP fixtures built in this
 * file, so no real network, GitHub/HuggingFace access or native library is involved. The tests pin
 * the guarantees the official preparation UI depends on: source fallback, `.part` cleanup, SHA-256
 * enforcement, atomic publication, cancellation, archive whitelisting and traversal rejection,
 * single-flight installation, cached-file reuse, and the read-only verification of imported
 * directories (including the shared-VAD-only write into the model root).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'

import {
  DownloadError,
  candidateUrls,
  downloadAsset,
  sha256File,
  verifyAsset,
} from '../packages/local/lib/provision/download.js'
import {
  ArchiveError,
  extractArchive,
  isIgnoredEntry,
  readZipEntries,
  safeEntryName,
} from '../packages/local/lib/provision/archive.js'
import {
  InstallError,
  archiveCachePath,
  downloadSourcesForVariant,
  ensureSharedAsset,
  ensureVariantInstalled,
  installedFilePaths,
  sharedAssetPath,
  variantDirectory,
  verifyVariant,
} from '../packages/local/lib/provision/install.js'
import { verifyImportedVariant } from '../packages/local/lib/provision/import.js'
import { scratch, sendBytes, sha256, startServer } from './fixtures/harness.mjs'

/* ------------------------------------------------------------------------------------------------
 * ZIP fixture builder
 * ---------------------------------------------------------------------------------------------- */

/**
 * @param {Buffer} buffer - input bytes.
 * @returns {number} CRC-32 as an unsigned 32-bit number.
 */
function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Build a small single-volume ZIP archive.
 * @param {Array<{ name: string, data: Buffer, method?: 'store'|'deflate', flags?: number, externalAttributes?: number }>} entries - members to write.
 * @returns {Buffer} archive bytes.
 */
function buildZip(entries) {
  /** @type {Buffer[]} */
  const localParts = []
  /** @type {Buffer[]} */
  const centralParts = []
  let offset = 0
  for (const entry of entries) {
    const method = entry.method === 'store' ? 0 : 8
    const compressed = method === 8 ? deflateRawSync(entry.data) : entry.data
    const name = Buffer.from(entry.name, 'utf8')
    const flags = entry.flags ?? 0x0800
    const externalAttributes = entry.externalAttributes ?? 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc32(entry.data), 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc32(entry.data), 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(externalAttributes, 38)
    central.writeUInt32LE(offset, 42)
    localParts.push(local, name, compressed)
    centralParts.push(central, name)
    offset += local.length + name.length + compressed.length
  }
  const centralStart = offset
  const centralDirectory = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(centralStart, 16)
  return Buffer.concat([...localParts, centralDirectory, eocd])
}

/**
 * Wait until a directory is empty (or absent).
 *
 * Cancelling an installation rejects the waiter as soon as the abort signal fires; the shared task
 * still removes its `.part` file afterwards, so tests poll briefly instead of observing the
 * intermediate state.
 * @param {string} directory - directory created by an installation attempt.
 * @param {number} [timeoutMs] - polling budget.
 * @returns {Promise<void>} resolves once no partial file remains.
 */
async function waitForEmpty(directory, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const names = await readdir(directory).catch(() => [])
    if (names.length === 0) return
    if (Date.now() > deadline) {
      assert.deepEqual(names, [])
      return
    }
    await delay(10)
  }
}

/* ------------------------------------------------------------------------------------------------
 * Downloads
 * ---------------------------------------------------------------------------------------------- */

test('downloadAsset falls back from the primary source to the mirror and verifies the file', async (t) => {
  const payload = Buffer.from('model-bytes-'.repeat(1_000))
  const harness = await startServer((request, response) => {
    if (request.url === '/v1/file') {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('not here')
      return
    }
    if (request.url === '/mirror/file') {
      sendBytes(response, payload)
      return
    }
    response.writeHead(500)
    response.end()
  })
  t.after(() => harness.close())
  const directory = await scratch(t)
  const destination = join(directory, 'model.bin')
  /** @type {Array<Record<string, number|string>>} */
  const progress = []
  const result = await downloadAsset({
    asset: { bytes: payload.length, sha256: sha256(payload), url: `${harness.origin}/v1/file`, mirrorURL: `${harness.origin}/mirror/file` },
    destination,
    onProgress: (entry) => progress.push(entry),
  })
  assert.equal(result.skipped, false)
  assert.equal(result.source, `${harness.origin}/mirror/file`)
  assert.deepEqual(harness.hits, ['/v1/file', '/mirror/file'])
  assert.deepEqual(await readFile(destination), payload)
  const last = progress[progress.length - 1]
  assert.equal(last.completedBytes, payload.length)
  assert.equal(last.totalBytes, payload.length)
  assert.deepEqual((await readdir(directory)).filter((name) => name.includes('.part')), [])
})

test('downloadAsset reuses a file that already matches its pinned identity', async (t) => {
  const payload = Buffer.from('already-there')
  const directory = await scratch(t)
  const destination = join(directory, 'model.bin')
  await writeFile(destination, payload)
  const asset = { bytes: payload.length, sha256: sha256(payload), url: 'http://127.0.0.1:1/unreachable' }
  const result = await downloadAsset({
    asset,
    destination,
    fetchImpl: () => { throw new Error('the network must not be used for a verified file') },
  })
  assert.deepEqual(result, { path: destination, source: 'cache', skipped: true })
})

test('downloadAsset rejects a SHA-256 mismatch without publishing a file', async (t) => {
  const payload = Buffer.from('corrupted-model-bytes')
  const harness = await startServer((_request, response) => { sendBytes(response, payload) })
  t.after(() => harness.close())
  const directory = await scratch(t)
  const destination = join(directory, 'model.bin')
  await assert.rejects(
    downloadAsset({ asset: { bytes: payload.length, sha256: '0'.repeat(64), url: `${harness.origin}/file` }, destination }),
    (error) => error instanceof DownloadError && error.code === 'integrity',
  )
  await assert.rejects(stat(destination), { code: 'ENOENT' })
  assert.deepEqual((await readdir(directory)).filter((name) => name.includes('.part')), [])
  assert.deepEqual(harness.hits, ['/file'])
})

test('downloadAsset rejects an HTML error page from a captive portal', async (t) => {
  const harness = await startServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<html>login</html>')
  })
  t.after(() => harness.close())
  const directory = await scratch(t)
  const destination = join(directory, 'model.bin')
  await assert.rejects(
    downloadAsset({ asset: { bytes: 100, sha256: '0'.repeat(64), url: `${harness.origin}/file` }, destination }),
    (error) => error instanceof DownloadError && error.code === 'http' && /HTML page/.test(error.message),
  )
  await assert.rejects(stat(destination), { code: 'ENOENT' })
})

test('downloadAsset retries once when the declared content length is wrong, then fails', async (t) => {
  const payload = Buffer.from('short')
  const harness = await startServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(payload.length + 50) })
    response.end(payload)
  })
  t.after(() => harness.close())
  const directory = await scratch(t)
  await assert.rejects(
    downloadAsset({ asset: { bytes: payload.length, sha256: sha256(payload), url: `${harness.origin}/file` }, destination: join(directory, 'model.bin') }),
    (error) => error instanceof DownloadError && error.code === 'size',
  )
  assert.equal(harness.hits.length, 2)
})

test('downloadAsset accepts a missing content length (chunked response)', async (t) => {
  const payload = Buffer.from('chunked-response-body')
  const harness = await startServer((_request, response) => {
    // No `content-length` header: Node falls back to chunked transfer encoding, exactly what
    // HuggingFace's CDN does after some redirects. A missing header must mean "unknown size",
    // not zero bytes.
    response.writeHead(200, { 'content-type': 'application/octet-stream' })
    response.write(payload.subarray(0, 5))
    response.end(payload.subarray(5))
  })
  t.after(() => harness.close())
  const directory = await scratch(t)
  const destination = join(directory, 'model.bin')
  const result = await downloadAsset({
    asset: { bytes: payload.length, sha256: sha256(payload), url: `${harness.origin}/file` },
    destination,
  })
  assert.equal(result.skipped, false)
  assert.deepEqual(await readFile(destination), payload)
  assert.deepEqual(harness.hits, ['/file'])
})

test('downloadAsset aborts cleanly and removes the .part file', async (t) => {
  const total = 4 * 1024 * 1024
  const harness = await startServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(total) })
    response.write(Buffer.alloc(1024))
    // Keep the response open until the client aborts.
  })
  t.after(() => harness.close())
  const directory = await scratch(t)
  const destination = join(directory, 'model.bin')
  const controller = new AbortController()
  const pending = downloadAsset({
    asset: { bytes: total, sha256: '0'.repeat(64), url: `${harness.origin}/file` },
    destination,
    signal: controller.signal,
  })
  await delay(30)
  controller.abort(new Error('cancelled by test'))
  await assert.rejects(pending, /cancelled by test/)
  await assert.rejects(stat(destination), { code: 'ENOENT' })
  assert.deepEqual((await readdir(directory)).filter((name) => name.includes('.part')), [])
})

test('candidateUrls honours an explicit download source and rejects invalid origins', () => {
  const asset = {
    url: 'https://huggingface.co/org/repo/resolve/0123456789abcdef0123456789abcdef01234567/model.onnx',
    mirrorURL: 'https://hf-mirror.com/org/repo/resolve/0123456789abcdef0123456789abcdef01234567/model.onnx',
  }
  assert.deepEqual(candidateUrls(asset), [asset.url, asset.mirrorURL])
  assert.deepEqual(candidateUrls(asset, ['https://hf-mirror.com']), [asset.mirrorURL])
  assert.deepEqual(candidateUrls(asset, ['https://example.org']), [
    'https://example.org/org/repo/resolve/0123456789abcdef0123456789abcdef01234567/model.onnx',
  ])
  assert.throws(() => candidateUrls(asset, ['not a url']), (error) => error instanceof DownloadError && error.code === 'source')
})

test('sha256File and verifyAsset agree on identity', async (t) => {
  const payload = Buffer.from('identity-check')
  const directory = await scratch(t)
  const path = join(directory, 'file.bin')
  await writeFile(path, payload)
  assert.equal(await sha256File(path), sha256(payload))
  const asset = { bytes: payload.length, sha256: sha256(payload) }
  assert.equal(await verifyAsset(path, asset), true)
  assert.equal(await verifyAsset(path, { ...asset, bytes: payload.length + 1 }), false)
  assert.equal(await verifyAsset(path, { ...asset, sha256: 'f'.repeat(64) }), false)
  assert.equal(await verifyAsset(join(directory, 'missing.bin'), asset), false)
})

/* ------------------------------------------------------------------------------------------------
 * ZIP reader
 * ---------------------------------------------------------------------------------------------- */

test('readZipEntries ignores directories and packaging noise', async (t) => {
  const directory = await scratch(t)
  const archivePath = join(directory, 'fixture.zip')
  await writeFile(archivePath, buildZip([
    { name: 'root/', data: Buffer.alloc(0), method: 'store' },
    { name: '__MACOSX/root/._model.onnx', data: Buffer.from('junk') },
    { name: 'root/model.onnx', data: Buffer.from('model') },
    { name: 'root/tokens.txt', data: Buffer.from('tokens') },
  ]))
  const { entries } = await readZipEntries(archivePath)
  assert.deepEqual(entries.map((entry) => entry.name), ['root/model.onnx', 'root/tokens.txt'])
  assert.equal(entries[0].method, 8)
  assert.equal(entries[0].bytes, 5)
  assert.equal(isIgnoredEntry('root/'), true)
  assert.equal(isIgnoredEntry('__MACOSX/root/x'), true)
  assert.equal(isIgnoredEntry('root/.DS_Store'), true)
  assert.equal(isIgnoredEntry('root/model.onnx'), false)
})

test('extractArchive publishes only whitelisted members and verifies their hashes', async (t) => {
  const model = Buffer.from('model-bytes-for-extraction')
  const tokens = Buffer.from('tokens-json')
  const directory = await scratch(t)
  const archivePath = join(directory, 'fixture.zip')
  await writeFile(archivePath, buildZip([
    { name: 'root/model.onnx', data: model },
    { name: 'root/tokenizer/tokens.txt', data: tokens, method: 'store' },
    { name: 'root/README.md', data: Buffer.from('ignore me') },
    { name: '__MACOSX/root/._model.onnx', data: Buffer.from('ignore me too') },
  ]))
  const destination = join(directory, 'variant')
  const files = [
    { relativePath: 'model.onnx', bytes: model.length, sha256: sha256(model) },
    { relativePath: 'tokenizer/tokens.txt', bytes: tokens.length, sha256: sha256(tokens) },
  ]
  /** @type {Array<Record<string, number|string>>} */
  const progress = []
  await extractArchive({
    archivePath,
    files,
    innerLayout: { 'model.onnx': 'root/model.onnx', 'tokenizer/tokens.txt': 'root/tokenizer/tokens.txt' },
    destination,
    onProgress: (entry) => progress.push(entry),
  })
  assert.deepEqual(await readFile(join(destination, 'model.onnx')), model)
  assert.deepEqual(await readFile(join(destination, 'tokenizer', 'tokens.txt')), tokens)
  assert.equal(progress.length, 2)
  assert.equal(progress[1].completedBytes, model.length + tokens.length)
  const leftovers = (await readdir(directory)).filter((name) => name.includes('.extract-'))
  assert.deepEqual(leftovers, [])
})

test('extractArchive rejects an archive that does not match the catalog layout', async (t) => {
  const directory = await scratch(t)
  const archivePath = join(directory, 'fixture.zip')
  await writeFile(archivePath, buildZip([{ name: 'root/model.onnx', data: Buffer.from('model') }]))
  await assert.rejects(
    extractArchive({
      archivePath,
      files: [{ relativePath: 'model.onnx', bytes: 5, sha256: sha256(Buffer.from('model')) }],
      innerLayout: { 'model.onnx': 'root/missing.onnx' },
      destination: join(directory, 'variant'),
    }),
    (error) => error instanceof ArchiveError && error.code === 'layout',
  )
})

test('extractArchive rejects a member whose hash does not match the catalog', async (t) => {
  const data = Buffer.from('archive-bytes')
  const directory = await scratch(t)
  const archivePath = join(directory, 'fixture.zip')
  await writeFile(archivePath, buildZip([{ name: 'root/model.onnx', data }]))
  const destination = join(directory, 'variant')
  await assert.rejects(
    extractArchive({
      archivePath,
      files: [{ relativePath: 'model.onnx', bytes: data.length, sha256: '0'.repeat(64) }],
      innerLayout: { 'model.onnx': 'root/model.onnx' },
      destination,
    }),
    (error) => error instanceof ArchiveError && error.code === 'integrity',
  )
  await assert.rejects(stat(destination), { code: 'ENOENT' })
})

test('unsafe zip members are rejected before anything is extracted', async (t) => {
  const directory = await scratch(t)
  /** @type {Array<[string, Array<Record<string, any>>, RegExp]>} */
  const cases = [
    ['traversal', [{ name: '../evil.txt', data: Buffer.from('x') }], /traversal/],
    ['absolute', [{ name: '/etc/evil', data: Buffer.from('x') }], /absolute/],
    ['backslash', [{ name: 'root\\\\evil.txt', data: Buffer.from('x') }], /backslash/],
    ['symlink', [{ name: 'root/link', data: Buffer.from('x'), externalAttributes: (0o120777 << 16) >>> 0 }], /symbolic links/],
    ['encrypted', [{ name: 'root/secret', data: Buffer.from('x'), flags: 0x0801 }], /encrypted/],
  ]
  let index = 0
  for (const [label, entries, pattern] of cases) {
    const archivePath = join(directory, `unsafe-${index}.zip`)
    index += 1
    await writeFile(archivePath, buildZip(entries))
    await assert.rejects(readZipEntries(archivePath), (error) => error instanceof ArchiveError && error.code === 'unsafe-entry' && pattern.test(error.message), label)
  }
  assert.throws(() => safeEntryName('a/../../b'), ArchiveError)
  assert.throws(() => safeEntryName('C:/evil'), ArchiveError)
  assert.throws(() => safeEntryName('dir//file'), ArchiveError)
  assert.equal(safeEntryName('dir/file.txt'), 'dir/file.txt')
})

test('a file that is not a zip archive is rejected', async (t) => {
  const directory = await scratch(t)
  const archivePath = join(directory, 'not-a.zip')
  await writeFile(archivePath, Buffer.from('plain text, definitely not a zip'))
  await assert.rejects(readZipEntries(archivePath), (error) => error instanceof ArchiveError && error.code === 'format')
})

/* ------------------------------------------------------------------------------------------------
 * Installation
 * ---------------------------------------------------------------------------------------------- */

/**
 * Build a per-file catalog variant served by one fake server.
 * @param {string} origin - fake server origin.
 * @param {Array<{ relativePath: string, payload: Buffer, path: string }>} parts - files.
 * @returns {{ model: Record<string, any>, variant: Record<string, any> }} catalog fixtures.
 */
function perFileFixture(origin, parts) {
  const files = parts.map((part) => ({
    name: part.relativePath.split('/').pop(),
    relativePath: part.relativePath,
    bytes: part.payload.length,
    sha256: sha256(part.payload),
    url: `${origin}${part.path}`,
  }))
  const variant = { id: 'tiny-int8', label: { zh: 'tiny', en: 'tiny' }, bytes: files.reduce((sum, file) => sum + file.bytes, 0), files }
  const model = {
    id: 'bvi-local-test',
    family: 'sensevoice',
    name: { zh: 'test', en: 'test' },
    downloadSources: [origin],
    defaultVariant: variant.id,
    variants: [variant],
  }
  return { model, variant }
}

test('ensureVariantInstalled downloads, verifies and reuses a variant', async (t) => {
  const parts = [
    { relativePath: 'model.int8.onnx', payload: Buffer.from('model-'.repeat(50)), path: '/model.int8.onnx' },
    { relativePath: 'tokens.txt', payload: Buffer.from('tokens'), path: '/tokens.txt' },
  ]
  const harness = await startServer((request, response) => {
    const part = parts.find((entry) => entry.path === request.url)
    if (part === undefined) {
      response.writeHead(404)
      response.end()
      return
    }
    sendBytes(response, part.payload)
  })
  t.after(() => harness.close())
  const root = await scratch(t)
  const { model, variant } = perFileFixture(harness.origin, parts)
  /** @type {Array<Record<string, any>>} */
  const progress = []
  const installed = await ensureVariantInstalled({ root, model, variant, onProgress: (entry) => progress.push(entry) })
  assert.equal(installed.variantDir, variantDirectory(root, model, variant))
  assert.equal(installed.vadPath, undefined)
  const paths = installedFilePaths(root, model, variant)
  assert.deepEqual(await readFile(paths.get('model.int8.onnx')), parts[0].payload)
  assert.deepEqual(await readFile(paths.get('tokens.txt')), parts[1].payload)
  assert.deepEqual(harness.hits.slice().sort(), ['/model.int8.onnx', '/tokens.txt'])
  assert.ok(progress.some((entry) => entry.phase === 'downloading'))
  assert.ok(progress.some((entry) => entry.phase === 'verifying'))
  assert.equal((await verifyVariant({ root, model, variant })).complete, true)

  const before = harness.hits.length
  const again = await ensureVariantInstalled({
    root,
    model,
    variant,
    fetchImpl: () => { throw new Error('verified files must not be downloaded again') },
  })
  assert.equal(again.variantDir, installed.variantDir)
  assert.equal(harness.hits.length, before)
})

test('ensureVariantInstalled joins concurrent installations of the same variant', async (t) => {
  const payload = Buffer.from('shared-download-payload')
  const harness = await startServer((_request, response) => {
    setTimeout(() => { sendBytes(response, payload) }, 100)
  })
  t.after(() => harness.close())
  const root = await scratch(t)
  const { model, variant } = perFileFixture(harness.origin, [{ relativePath: 'model.onnx', payload, path: '/slow-model.onnx' }])
  const [first, second] = await Promise.all([
    ensureVariantInstalled({ root, model, variant }),
    ensureVariantInstalled({ root, model, variant }),
  ])
  assert.equal(first.variantDir, second.variantDir)
  assert.deepEqual(harness.hits, ['/slow-model.onnx'])
})

test('ensureVariantInstalled installs and shares the Silero VAD asset', async (t) => {
  const vad = Buffer.from('silero-vad-bytes')
  const parts = [{ relativePath: 'model.int8.onnx', payload: Buffer.from('sensevoice-model'), path: '/model.int8.onnx' }]
  const payloads = new Map(parts.map((part) => [part.path, part.payload]))
  payloads.set('/vad.onnx', vad)
  payloads.set('/second-model.onnx', Buffer.from('second-model'))
  const harness = await startServer((request, response) => {
    const payload = payloads.get(request.url ?? '')
    if (payload === undefined) {
      response.writeHead(404)
      response.end()
      return
    }
    sendBytes(response, payload)
  })
  t.after(() => harness.close())
  const root = await scratch(t)
  const { model, variant } = perFileFixture(harness.origin, parts)
  const vadAsset = { name: 'silero_vad.onnx', bytes: vad.length, sha256: sha256(vad), url: `${harness.origin}/vad.onnx` }
  const installed = await ensureVariantInstalled({ root, model, variant, vadAsset })
  assert.equal(installed.vadPath, sharedAssetPath(root, vadAsset))
  assert.deepEqual(await readFile(installed.vadPath), vad)
  assert.deepEqual(harness.hits.filter((hit) => hit === '/vad.onnx'), ['/vad.onnx'])

  // A second variant of the same family reuses the already verified shared VAD model.
  const secondParts = [{ relativePath: 'model.int8.onnx', payload: Buffer.from('second-model'), path: '/second-model.onnx' }]
  const second = { id: 'second-int8', label: { zh: 's', en: 's' }, bytes: secondParts[0].payload.length, files: [{ name: 'model.int8.onnx', relativePath: 'model.int8.onnx', bytes: secondParts[0].payload.length, sha256: sha256(secondParts[0].payload), url: `${harness.origin}/second-model.onnx` }] }
  const secondInstall = await ensureVariantInstalled({ root, model, variant: second, vadAsset })
  assert.equal(secondInstall.vadPath, installed.vadPath)
  assert.equal(harness.hits.filter((hit) => hit === '/vad.onnx').length, 1)
})

test('ensureVariantInstalled unpacks an archive-only variant and removes the cached archive', async (t) => {
  const archiveModelBytes = Buffer.from('mlt-model-bytes')
  const tokens = Buffer.from('mlt-tokens')
  const archive = buildZip([
    { name: 'sherpa-onnx-funasr-mlt-nano-int8-2026-03-21/model.int8.onnx', data: archiveModelBytes },
    { name: 'sherpa-onnx-funasr-mlt-nano-int8-2026-03-21/tokens.txt', data: tokens, method: 'store' },
    { name: 'sherpa-onnx-funasr-mlt-nano-int8-2026-03-21/README.md', data: Buffer.from('ignore') },
  ])
  const harness = await startServer((request, response) => {
    if (request.url === '/mlt.zip') sendBytes(response, archive)
    else {
      response.writeHead(404)
      response.end()
    }
  })
  t.after(() => harness.close())
  const root = await scratch(t)
  const files = [
    { name: 'model.int8.onnx', relativePath: 'model.int8.onnx', bytes: archiveModelBytes.length, sha256: sha256(archiveModelBytes) },
    { name: 'tokens.txt', relativePath: 'tokens.txt', bytes: tokens.length, sha256: sha256(tokens) },
  ]
  const variant = {
    id: 'mlt-int8',
    label: { zh: 'mlt', en: 'mlt' },
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    files,
    archive: {
      url: `${harness.origin}/mlt.zip`,
      bytes: archive.length,
      sha256: sha256(archive),
      innerLayout: {
        'model.int8.onnx': 'sherpa-onnx-funasr-mlt-nano-int8-2026-03-21/model.int8.onnx',
        'tokens.txt': 'sherpa-onnx-funasr-mlt-nano-int8-2026-03-21/tokens.txt',
      },
    },
  }
  const variantModel = { ...perFileFixture(harness.origin, []).model, downloadSources: [harness.origin], variants: [variant], defaultVariant: variant.id }
  /** @type {Array<Record<string, any>>} */
  const progress = []
  const installed = await ensureVariantInstalled({ root, model: variantModel, variant, onProgress: (entry) => progress.push(entry) })
  assert.deepEqual(await readFile(join(installed.variantDir, 'model.int8.onnx')), archiveModelBytes)
  assert.deepEqual(await readFile(join(installed.variantDir, 'tokens.txt')), tokens)
  await assert.rejects(stat(archiveCachePath(root, variant.archive)), { code: 'ENOENT' })
  assert.ok(progress.some((entry) => entry.phase === 'extracting'))
  assert.equal((await verifyVariant({ root, model: variantModel, variant })).complete, true)
})

test('ensureVariantInstalled uses only the explicitly chosen download source', async (t) => {
  const payload = Buffer.from('model')
  const harness = await startServer((_request, response) => { sendBytes(response, payload) })
  const unreachable = await startServer((_request, response) => {
    response.writeHead(404, { 'content-type': 'text/plain' })
    response.end('this source has no model')
  })
  t.after(() => unreachable.close())
  t.after(() => harness.close())
  const root = await scratch(t)
  const { model, variant } = perFileFixture(harness.origin, [{ relativePath: 'model.onnx', payload, path: '/model.onnx' }])
  await assert.rejects(
    ensureVariantInstalled({ root, model, variant, downloadSource: unreachable.origin }),
    (error) => error instanceof DownloadError && error.code === 'http' && error.status === 404,
  )
  assert.deepEqual(unreachable.hits, ['/model.onnx'])
  assert.deepEqual(harness.hits, [])
})

test('ensureVariantInstalled is cancellable and leaves no partial files', async (t) => {
  const total = 4 * 1024 * 1024
  const harness = await startServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(total) })
    response.write(Buffer.alloc(1024))
  })
  t.after(() => harness.close())
  const root = await scratch(t)
  const payloadHash = '0'.repeat(64)
  const variant = {
    id: 'slow-int8',
    label: { zh: 'slow', en: 'slow' },
    bytes: total,
    files: [{ name: 'model.onnx', relativePath: 'model.onnx', bytes: total, sha256: payloadHash, url: `${harness.origin}/slow.onnx` }],
  }
  const model = { id: 'bvi-local-test', family: 'sensevoice', name: { zh: 't', en: 't' }, downloadSources: [harness.origin], defaultVariant: variant.id, variants: [variant] }
  const controller = new AbortController()
  const pending = ensureVariantInstalled({ root, model, variant, signal: controller.signal })
  await delay(30)
  controller.abort(new Error('installation cancelled by test'))
  await assert.rejects(pending, /cancelled by test/)
  const directory = variantDirectory(root, model, variant)
  await assert.rejects(stat(join(directory, 'model.onnx')), { code: 'ENOENT' })
  await waitForEmpty(directory)
})

test('ensureSharedAsset installs once and downloadSourcesForVariant filters origins', async (t) => {
  const payload = Buffer.from('vad-asset')
  const harness = await startServer((_request, response) => {
    setTimeout(() => { sendBytes(response, payload) }, 50)
  })
  t.after(() => harness.close())
  const root = await scratch(t)
  const asset = { name: 'silero_vad.onnx', bytes: payload.length, sha256: sha256(payload), url: `${harness.origin}/vad.onnx` }
  const [first, second] = await Promise.all([
    ensureSharedAsset({ root, asset }),
    ensureSharedAsset({ root, asset }),
  ])
  assert.equal(first, second)
  assert.deepEqual(await readFile(first), payload)
  assert.equal(harness.hits.length, 1)

  const hfModel = {
    downloadSources: ['https://huggingface.co', 'https://hf-mirror.com', 'https://github.com'],
  }
  const hfVariant = {
    files: [
      { url: 'https://huggingface.co/org/repo/resolve/0123456789abcdef0123456789abcdef01234567/a.onnx' },
      { url: 'https://huggingface.co/org/repo/resolve/0123456789abcdef0123456789abcdef01234567/b.onnx' },
    ],
  }
  assert.deepEqual(downloadSourcesForVariant(hfModel, hfVariant), ['https://huggingface.co', 'https://hf-mirror.com'])
  const archiveVariant = { files: [], archive: { url: 'https://github.com/org/repo/releases/download/models/x.zip' } }
  assert.deepEqual(downloadSourcesForVariant(hfModel, archiveVariant), ['https://github.com'])
})

/* ------------------------------------------------------------------------------------------------
 * Imported model directories
 * ---------------------------------------------------------------------------------------------- */

/**
 * Write one catalog variant into a directory the user owns, exactly as an import would see it.
 * @param {import('node:test').TestContext} t - test context.
 * @param {Array<{ relativePath: string, payload: Buffer }>} parts - catalog-relative payloads.
 * @returns {Promise<string>} absolute imported directory.
 */
async function importedDirectory(t, parts) {
  const directory = await scratch(t)
  for (const part of parts) {
    const path = join(directory, ...part.relativePath.split('/'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, part.payload)
  }
  return directory
}

/**
 * @param {string} directory - directory to list recursively.
 * @returns {Promise<string[]>} sorted relative entries.
 */
async function directoryEntries(directory) {
  return (await readdir(directory, { recursive: true })).sort()
}

test('verifyImportedVariant accepts an intact directory without downloading or writing', async (t) => {
  const parts = [
    { relativePath: 'model.int8.onnx', payload: Buffer.from('imported-model-'.repeat(20)), path: '/model.int8.onnx' },
    { relativePath: 'tokenizer/tokens.txt', payload: Buffer.from('imported-tokens'), path: '/tokens.txt' },
  ]
  const { model, variant } = perFileFixture('http://127.0.0.1:1', parts)
  const directory = await importedDirectory(t, parts)
  const entries = await directoryEntries(directory)
  const root = await scratch(t)
  /** @type {Array<Record<string, any>>} */
  const progress = []
  const imported = await verifyImportedVariant({
    root,
    model,
    variant,
    directory,
    onProgress: (entry) => progress.push(entry),
    fetchImpl: () => { throw new Error('an intact imported directory must not use the network') },
  })
  assert.equal(imported.variantDir, directory)
  assert.equal(imported.vadPath, undefined)
  assert.deepEqual([...imported.files.keys()], parts.map((part) => part.relativePath))
  for (const part of parts) {
    assert.deepEqual(await readFile(/** @type {string} */ (imported.files.get(part.relativePath))), part.payload)
  }
  assert.ok(progress.some((entry) => entry.phase === 'verifying' && entry.step === 'verify'))
  assert.deepEqual(await directoryEntries(directory), entries)
  // Without a VAD asset the plugin data root is not touched either.
  assert.deepEqual(await readdir(root), [])
})

test('verifyImportedVariant rejects a missing directory with a layout error', async (t) => {
  const { model, variant } = perFileFixture('http://127.0.0.1:1', [])
  const directory = join(await scratch(t), 'missing-model')
  await assert.rejects(
    verifyImportedVariant({ root: await scratch(t), model, variant, directory }),
    (error) => error instanceof InstallError && error.code === 'layout' && /does not exist/.test(error.message),
  )
})

test('verifyImportedVariant rejects a path that is not a directory', async (t) => {
  const { model, variant } = perFileFixture('http://127.0.0.1:1', [])
  const directory = join(await scratch(t), 'model.bin')
  await writeFile(directory, Buffer.from('not a directory'))
  await assert.rejects(
    verifyImportedVariant({ root: await scratch(t), model, variant, directory }),
    (error) => error instanceof InstallError && error.code === 'layout' && /not a directory/.test(error.message),
  )
})

test('verifyImportedVariant rejects a directory with a missing file', async (t) => {
  const parts = [
    { relativePath: 'model.int8.onnx', payload: Buffer.from('model'), path: '/model.int8.onnx' },
    { relativePath: 'tokens.txt', payload: Buffer.from('tokens'), path: '/tokens.txt' },
  ]
  const { model, variant } = perFileFixture('http://127.0.0.1:1', parts)
  const directory = await importedDirectory(t, [parts[0]])
  await assert.rejects(
    verifyImportedVariant({ root: await scratch(t), model, variant, directory }),
    (error) => error instanceof InstallError && error.code === 'verify' && /tokens\.txt: missing/.test(error.message),
  )
})

test('verifyImportedVariant rejects a file with the wrong size', async (t) => {
  const expected = Buffer.from('expected-model-bytes')
  const { model, variant } = perFileFixture('http://127.0.0.1:1', [
    { relativePath: 'model.int8.onnx', payload: expected, path: '/model.int8.onnx' },
  ])
  const directory = await importedDirectory(t, [{ relativePath: 'model.int8.onnx', payload: Buffer.from('short') }])
  await assert.rejects(
    verifyImportedVariant({ root: await scratch(t), model, variant, directory }),
    (error) => error instanceof InstallError && error.code === 'verify'
      && error.message.includes('model.int8.onnx')
      && error.message.includes(`expected ${expected.length} bytes`),
  )
})

test('verifyImportedVariant rejects a file with the wrong SHA-256 digest', async (t) => {
  const expected = Buffer.from('expected-model-bytes')
  const { model, variant } = perFileFixture('http://127.0.0.1:1', [
    { relativePath: 'model.int8.onnx', payload: expected, path: '/model.int8.onnx' },
  ])
  const directory = await importedDirectory(t, [{ relativePath: 'model.int8.onnx', payload: Buffer.from('tampered-model-bytes') }])
  await assert.rejects(
    verifyImportedVariant({ root: await scratch(t), model, variant, directory }),
    (error) => error instanceof InstallError && error.code === 'verify'
      && /SHA-256/.test(error.message)
      && error.message.includes(variant.files[0].sha256),
  )
})

test('verifyImportedVariant installs the shared VAD in the model root and reuses it', async (t) => {
  const vad = Buffer.from('silero-vad-bytes')
  const harness = await startServer((request, response) => {
    if (request.url === '/vad.onnx') {
      sendBytes(response, vad)
      return
    }
    response.writeHead(404)
    response.end()
  })
  t.after(() => harness.close())
  const parts = [{ relativePath: 'model.int8.onnx', payload: Buffer.from('imported-model'), path: '/model.int8.onnx' }]
  const { model, variant } = perFileFixture(harness.origin, parts)
  const directory = await importedDirectory(t, parts)
  const entries = await directoryEntries(directory)
  const root = await scratch(t)
  const vadAsset = { name: 'silero_vad.onnx', bytes: vad.length, sha256: sha256(vad), url: `${harness.origin}/vad.onnx` }
  const imported = await verifyImportedVariant({ root, model, variant, vadAsset, directory })
  assert.equal(imported.vadPath, sharedAssetPath(root, vadAsset))
  assert.deepEqual(await readFile(/** @type {string} */ (imported.vadPath)), vad)
  assert.deepEqual(harness.hits, ['/vad.onnx'])
  // The imported directory is untouched: the shared asset lives under the plugin data root.
  assert.deepEqual(await directoryEntries(directory), entries)
  const second = await verifyImportedVariant({
    root,
    model,
    variant,
    vadAsset,
    directory,
    fetchImpl: () => { throw new Error('a verified shared VAD must not be downloaded again') },
  })
  assert.equal(second.vadPath, imported.vadPath)
  assert.equal(harness.hits.length, 1)
})

test('verifyImportedVariant aborts hashing when the signal is cancelled', async (t) => {
  const parts = [{ relativePath: 'model.onnx', payload: Buffer.alloc(32 * 1024 * 1024, 7), path: '/model.onnx' }]
  const { model, variant } = perFileFixture('http://127.0.0.1:1', parts)
  const directory = await importedDirectory(t, parts)
  const controller = new AbortController()
  const pending = verifyImportedVariant({
    root: await scratch(t),
    model,
    variant,
    directory,
    signal: controller.signal,
  })
  await delay(2)
  controller.abort(new Error('verification cancelled by test'))
  await assert.rejects(pending, /verification cancelled by test/)
})
