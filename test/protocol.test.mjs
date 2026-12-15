import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startClient } from './helpers/lsp-client.mjs'
import { positionOf } from './helpers/positions.mjs'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const bin = join(packageRoot, 'bin', 'dsh-lsp-kotlin.mjs')
const fixtureRoot = join(packageRoot, 'test', 'fixtures', 'workspace')
const prefix = 'src/main/kotlin/com/example/'
const example = (name) => join(fixtureRoot, prefix, name)

/** 工作区快照：相对路径 → mtime:size:sha256。 */
async function snapshot(root) {
  const result = new Map()
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(absolute)
        continue
      }
      if (!entry.isFile()) continue
      const info = await stat(absolute)
      const hash = createHash('sha256').update(await readFile(absolute)).digest('hex')
      result.set(relative(root, absolute), `${info.mtimeMs}:${info.size}:${hash}`)
    }
  }
  await walk(root)
  return result
}

test('stdio 协议：握手、能力、定义/悬停/引用/实现/大纲、索引落盘、工作区零写入', async (t) => {
  const indexDir = await mkdtemp(join(tmpdir(), 'dsh-lsp-kotlin-index-'))
  t.after(() => rm(indexDir, { recursive: true, force: true }))

  const before = await snapshot(fixtureRoot)
  const client = await startClient({ bin, cwd: packageRoot })
  t.after(() => client.kill())

  const rootUri = pathToFileURL(fixtureRoot).href
  const initialized = await client.request('initialize', {
    processId: null,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
    capabilities: {
      general: { positionEncodings: ['utf-16'] },
      workspace: { workspaceFolders: true, configuration: true },
    },
    initializationOptions: { indexDir },
  })

  assert.equal(initialized.capabilities.positionEncoding, 'utf-16')
  assert.equal(initialized.capabilities.textDocumentSync.openClose, true)
  assert.equal(initialized.capabilities.textDocumentSync.change, 1)
  assert.equal(initialized.capabilities.definitionProvider, true)
  assert.equal(initialized.capabilities.referencesProvider, true)
  assert.equal(initialized.capabilities.implementationProvider, true)
  assert.equal(initialized.capabilities.hoverProvider, true)
  assert.equal(initialized.capabilities.documentSymbolProvider, true)
  assert.equal(initialized.serverInfo.name, 'dsh-lsp-kotlin')

  client.notify('initialized', {})

  const callerPath = example('Caller.kt')
  const callerText = await readFile(callerPath, 'utf8')
  const callerUri = pathToFileURL(callerPath).href
  const position = positionOf(callerText, 'api.detail(1L)', 'detail')
  const positionOfDefinition = positionOf(callerText, 'api.detail(1L)', 'detail')
  assert.deepEqual(positionOfDefinition, position)

  client.notify('textDocument/didOpen', {
    textDocument: { uri: callerUri, languageId: 'kotlin', version: 1, text: callerText },
  })

  const definition = await client.request('textDocument/definition', { textDocument: { uri: callerUri }, position })
  assert.equal(Array.isArray(definition), true)
  assert.equal(definition.length, 1)
  assert.match(definition[0].uri, /Api\.kt$/)
  const apiText = await readFile(example('Api.kt'), 'utf8')
  assert.equal(definition[0].range.start.line, apiText.split('\n').findIndex((line) => line.includes('fun detail')))

  const hover = await client.request('textDocument/hover', { textDocument: { uri: callerUri }, position })
  assert.equal(hover.contents.kind, 'markdown')
  assert.match(hover.contents.value, /fun detail\(id: Long\): String/)
  assert.match(hover.contents.value, /返回订单详情。/)

  // dsh-lsp-stdio 是「临时打开」：didOpen → 查询 → didClose；关掉之后要能落回磁盘。
  client.notify('textDocument/didClose', { textDocument: { uri: callerUri } })
  const definitionAfterClose = await client.request('textDocument/definition', { textDocument: { uri: callerUri }, position })
  assert.equal(definitionAfterClose.length, 1)
  assert.match(definitionAfterClose[0].uri, /Api\.kt$/)
  client.notify('textDocument/didOpen', {
    textDocument: { uri: callerUri, languageId: 'kotlin', version: 2, text: callerText },
  })

  const references = await client.request('textDocument/references', {
    textDocument: { uri: callerUri },
    position,
    context: { includeDeclaration: true },
  })
  assert.ok(references.length >= 4)
  assert.ok(references.some((location) => location.uri.endsWith('ApiImpl.kt')))

  const implementation = await client.request('textDocument/implementation', {
    textDocument: { uri: callerUri },
    position,
  })
  assert.equal(implementation.length, 1)
  assert.match(implementation[0].uri, /ApiImpl\.kt$/)

  const orderPath = example('Order.kt')
  const orderText = await readFile(orderPath, 'utf8')
  const orderUri = pathToFileURL(orderPath).href
  client.notify('textDocument/didOpen', {
    textDocument: { uri: orderUri, languageId: 'kotlin', version: 1, text: orderText },
  })
  const symbols = await client.request('textDocument/documentSymbol', { textDocument: { uri: orderUri } })
  assert.equal(symbols[0].name, 'Order')
  assert.equal(symbols[0].kind, 'class')
  assert.ok(symbols[0].children.some((child) => child.name === 'title'))
  assert.ok(symbols[0].children.some((child) => child.name === 'Companion'))

  await client.shutdown()
  assert.equal(client.exitCode, 0)
  assert.match(client.stderr, /indexed 7 Kotlin files/)

  const after = await snapshot(fixtureRoot)
  assert.deepEqual(after, before, 'server must not write anything under the workspace')
  const indexEntries = await readdir(indexDir)
  assert.equal(indexEntries.length, 1, 'one index directory per workspace')
  const indexFiles = await readdir(join(indexDir, indexEntries[0]))
  assert.equal(indexFiles.includes('index.json.gz'), true)
  assert.equal(indexFiles.includes('manifest.json'), true)
})
