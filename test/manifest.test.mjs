/** Repository manifest contract: the bundle patch, workspace packages and locales agree. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SCHEMA, Type, load } from 'js-yaml'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'))

/**
 * The loader patch dialect evaluates `!!js` expressions; the manifest test only
 * needs their source text, so the tag resolves to the scalar it annotates.
 */
const JsExpression = new Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (source) => source })
const patchSchema = DEFAULT_SCHEMA.extend([JsExpression])

const bundle = readJson('package.json')
const patch = load(readFileSync(join(root, bundle.dsh.bundle.patch), 'utf8'), { schema: patchSchema })
const rows = patch[0].insert

const workspacePackages = ['core', 'service', 'cloud', 'local', 'input']
  .map((name) => ({ dir: `packages/${name}`, manifest: readJson(`packages/${name}/package.json`) }))
const byName = new Map(workspacePackages.map((pkg) => [pkg.manifest.name, pkg]))

test('bundle manifest declares its four component rows and the shared library', () => {
  assert.equal(bundle.name, '@ds-hu/dsh-better-voice-input')
  assert.equal(bundle.type, 'module')
  assert.equal(bundle.publishConfig.access, 'public')
  assert.equal(typeof bundle.dsh.bundle.patch, 'string')
  assert.deepEqual(bundle.workspaces, ['packages/*'])
  for (const name of byName.keys()) assert.equal(bundle.dependencies[name], bundle.version, name)
})

test('cordis.patch.yml inserts exactly the four rows, named after workspace packages', () => {
  assert.ok(Array.isArray(rows))
  assert.deepEqual(rows.map((row) => row.id), ['bvi-service', 'bvi-cloud', 'bvi-local', 'bvi-input'])
  for (const row of rows) assert.ok(byName.has(row.name), row.name)
  assert.equal(rows[0].config.dataRoot, "dshHomePath('better-voice-input')")
  assert.equal(rows[2].config.dataRoot, "dshHomePath('better-voice-input', 'models')")
})

test('every package pins one version and no package is a second bundle', () => {
  assert.equal(bundle.main, 'lib/index.js')
  for (const { dir, manifest } of workspacePackages) {
    assert.equal(manifest.version, bundle.version, dir)
    assert.match(manifest.name, /^@ds-hu\/dsh-bvi-/, dir)
    assert.equal(manifest.dsh?.bundle, undefined, `${manifest.name} must not declare dsh.bundle`)
    assert.equal(manifest.license, 'MIT', manifest.name)
    assert.ok(manifest.files.length > 0, dir)
    // Only Loader rows get an icon: the shared library is never listed in the panel.
    if (manifest.icon !== undefined) assert.ok(existsSync(join(root, dir, 'icon.svg')), `${dir}/icon.svg`)
  }
  assert.equal(readJson('packages/core/package.json').dsh, undefined, 'core is a library without rows')
})

test('client entries are declared only where a browser half exists', () => {
  for (const { dir, manifest } of workspacePackages) {
    const client = manifest.dsh?.client
    const entry = join(root, dir, 'lib/client.js')
    if (manifest.name === '@ds-hu/dsh-bvi-service' || manifest.name === '@ds-hu/dsh-bvi-input') {
      assert.deepEqual(client?.platform, 'web', manifest.name)
      assert.ok(Array.isArray(client.inject) && client.inject.length > 0, manifest.name)
      assert.equal(manifest.exports['./client'], './lib/client.js', manifest.name)
      assert.ok(existsSync(entry), `${dir}/lib/client.js`)
    } else {
      assert.equal(client, undefined, `${manifest.name} must not declare dsh.client`)
      assert.equal(manifest.exports['./client'], undefined, manifest.name)
    }
  }
})

test('the bundle and every row ship bilingual display metadata', () => {
  const locales = [
    'locale/zh.json',
    'locale/en.json',
    ...workspacePackages.filter(({ manifest }) => manifest.exports['./locale/*.json'])
      .flatMap(({ dir }) => [`${dir}/locale/zh.json`, `${dir}/locale/en.json`]),
  ]
  for (const path of locales) {
    const meta = readJson(path).meta
    assert.equal(typeof meta.title, 'string', path)
    assert.ok(meta.title.length > 0 && meta.title.length <= 80, path)
    assert.equal(typeof meta.description, 'string', path)
    assert.ok(meta.description.length > 0, path)
  }
  for (const [path, expected] of [['locale/zh.json', 'docs/DETAIL.zh.md'], ['locale/en.json', 'docs/DETAIL.md']]) {
    assert.equal(readJson(path).meta.detail, expected, path)
    assert.ok(existsSync(join(root, expected)), expected)
  }
})
