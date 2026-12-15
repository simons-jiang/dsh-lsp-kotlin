import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import {
  defaultIndexRoot,
  indexDirFor,
  normalizeOptions,
  rootPathOf,
  workspaceFolderUri,
  workspaceIdOf,
} from '../src/config.mjs'
import { listKotlinFiles } from '../src/workspace.mjs'

test('initializationOptions 的默认值、夹取与非法值回退', () => {
  const defaults = normalizeOptions(undefined)
  assert.equal(defaults.maxResults, 1000)
  assert.equal(defaults.maxFileBytes, 2000000)
  assert.equal(defaults.excludes.has('node_modules'), true)
  assert.equal(defaults.excludes.has('.kls'), true)

  const custom = normalizeOptions({ indexDir: '/tmp/kt-index', maxResults: 42, excludes: ['generated'] })
  assert.equal(custom.maxResults, 42)
  assert.equal(custom.excludes.has('generated'), true)

  const invalid = normalizeOptions({ maxResults: -1, maxFileBytes: 'nope', indexDir: 'relative/path' })
  assert.equal(invalid.maxResults, 1000)
  assert.equal(invalid.maxFileBytes, 2000000)
  assert.equal(invalid.indexDir, defaultIndexRoot())
})

test('未指定 indexDir 时落到 DSH_HOME/lsp-data/dsh-lsp-kotlin', () => {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-home-for-kotlin-test'
  try {
    assert.equal(defaultIndexRoot(), join('/tmp/dsh-home-for-kotlin-test', 'lsp-data', 'dsh-lsp-kotlin'))
    assert.equal(normalizeOptions(undefined).indexDir, defaultIndexRoot())
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

test('indexDir 落在工作区内时回退到默认根', async () => {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-home-for-kotlin-test'
  const root = await mkdtemp(join(tmpdir(), 'dsh-lsp-kotlin-config-'))
  try {
    const config = normalizeOptions({ indexDir: join(root, 'index') })
    const chosen = indexDirFor(config, root, pathToFileURL(root).href)
    assert.ok(chosen.startsWith(defaultIndexRoot()))
    assert.equal(chosen.endsWith(workspaceIdOf(pathToFileURL(root).href)), true)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(root, { recursive: true, force: true })
  }
})

test('工作区 URI → 路径，以及根 URI 优先于 workspaceFolders', () => {
  const path = '/tmp/some-kotlin-workspace'
  assert.equal(rootPathOf(pathToFileURL(path).href), path)
  assert.equal(rootPathOf('not a file uri'), '')
  assert.equal(workspaceFolderUri({ rootUri: 'file:///a', workspaceFolders: [{ uri: 'file:///b' }] }), 'file:///a')
  assert.equal(workspaceFolderUri({ workspaceFolders: [{ uri: 'file:///b' }] }), 'file:///b')
})

test('listKotlinFiles 只收 .kt/.kts，跳过隐藏目录与排除目录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lsp-kotlin-list-'))
  try {
    await mkdir(join(root, 'src', 'main', 'kotlin'), { recursive: true })
    await mkdir(join(root, '.hidden'), { recursive: true })
    await mkdir(join(root, 'node_modules'), { recursive: true })
    await writeFile(join(root, 'src', 'main', 'kotlin', 'Main.kt'), 'fun main() {}')
    await writeFile(join(root, 'src', 'main', 'kotlin', 'build.gradle.kts'), 'plugins {}')
    await writeFile(join(root, '.hidden', 'Hidden.kt'), 'class Hidden')
    await writeFile(join(root, 'node_modules', 'Dep.kt'), 'class Dep')
    const files = await listKotlinFiles(root, new Set(['node_modules']))
    const relative = files.map((file) => file.slice(root.length + 1).split('\\').join('/'))
    assert.deepEqual(relative, ['src/main/kotlin/Main.kt', 'src/main/kotlin/build.gradle.kts'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
