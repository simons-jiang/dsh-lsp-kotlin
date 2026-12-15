/**
 * 一个可以直接跑的 Kotlin 小 demo：
 * 起 dsh-lsp-kotlin → initialize → 在同一份 Greeter.kt / Demo.kt 上查询
 * 定义 / 悬停 / 引用 / 实现 / 文件大纲，并把结果打印出来。
 *
 *   node demo/run-demo.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startClient } from '../test/helpers/lsp-client.mjs'

const demoRoot = fileURLToPath(new URL('.', import.meta.url))
const packageRoot = join(demoRoot, '..')
const bin = join(packageRoot, 'bin', 'dsh-lsp-kotlin.mjs')
const sourceRoot = join(demoRoot, 'src', 'main', 'kotlin', 'demo')
const indexDir = await mkdtemp(join(tmpdir(), 'dsh-lsp-kotlin-demo-'))
const client = await startClient({ bin, cwd: packageRoot })

/** 在某一行找到一个 token 的真实 LSP 位置（0 基行、UTF-16 列）；按标识符边界找。 */
function tokenIndex(text, token, from = 0) {
  let index = text.indexOf(token, from)
  while (index >= 0) {
    const before = index === 0 ? '' : text[index - 1]
    const after = text[index + token.length] ?? ''
    if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) return index
    index = text.indexOf(token, index + 1)
  }
  return -1
}

function positionOf(text, lineSnippet, token) {
  const lines = text.split('\n')
  const line = lines.findIndex((entry) => entry.includes(lineSnippet))
  assert.ok(line >= 0, `找不到行：${lineSnippet}`)
  const base = lines[line].indexOf(lineSnippet)
  let at = tokenIndex(lineSnippet, token)
  if (at >= 0) at += base
  else at = tokenIndex(lines[line], token, base + lineSnippet.length)
  assert.ok(at >= 0, `找不到 token：${token}`)
  return { line, character: at + 1 }
}

const locationText = (location) => `${location.uri.split('/').pop()}:${location.range.start.line + 1}`

try {
  const rootUri = pathToFileURL(demoRoot).href
  const initialized = await client.request('initialize', {
    processId: null,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: 'dsh-lsp-kotlin-demo' }],
    capabilities: {
      general: { positionEncodings: ['utf-16'] },
      textDocument: {
        hover: { contentFormat: ['markdown'] },
        definition: { linkSupport: true },
        implementation: { linkSupport: true },
        references: {},
      },
    },
    initializationOptions: { indexDir },
  })
  assert.equal(initialized.serverInfo.name, 'dsh-lsp-kotlin')
  client.notify('initialized', {})

  const greeterPath = join(sourceRoot, 'Greeter.kt')
  const greeterText = await readFile(greeterPath, 'utf8')
  const greeterUri = pathToFileURL(greeterPath).href
  client.notify('textDocument/didOpen', {
    textDocument: { uri: greeterUri, languageId: 'kotlin', version: 1, text: greeterText },
  })

  const demoPath = join(sourceRoot, 'Demo.kt')
  const demoText = await readFile(demoPath, 'utf8')
  const demoUri = pathToFileURL(demoPath).href
  const callPosition = positionOf(demoText, 'greeter.greet("world")', 'greet')

  const definition = await client.request('textDocument/definition', { textDocument: { uri: demoUri }, position: callPosition })
  assert.equal(definition.length, 1)
  assert.match(definition[0].uri, /Greeter\.kt$/)
  assert.equal(definition[0].range.start.line, positionOf(greeterText, 'fun greet(name', 'greet').line)
  console.log('definition  greeter.greet →', locationText(definition[0]))

  const hover = await client.request('textDocument/hover', { textDocument: { uri: demoUri }, position: callPosition })
  assert.match(hover.contents.value, /fun greet\(name: String\): String/)
  console.log('hover       →', hover.contents.value.split('\n').filter((line) => line !== '```kotlin' && line !== '```').join(' / '))

  const references = await client.request('textDocument/references', {
    textDocument: { uri: demoUri },
    position: callPosition,
    context: { includeDeclaration: true },
  })
  assert.ok(references.length >= 4)
  console.log('references  →', references.map(locationText).join(', '))

  const implementation = await client.request('textDocument/implementation', { textDocument: { uri: demoUri }, position: callPosition })
  assert.equal(implementation.length, 1)
  assert.match(implementation[0].uri, /Greeter\.kt$/)
  console.log('implementation →', locationText(implementation[0]))

  const symbols = await client.request('textDocument/documentSymbol', { textDocument: { uri: greeterUri } })
  assert.ok(symbols.some((symbol) => symbol.name === 'Greeter'))
  assert.ok(symbols.some((symbol) => symbol.name === 'DefaultGreeter'))
  console.log('documentSymbol →', symbols.map((symbol) => `${symbol.kind} ${symbol.name}`).join(', '))

  await client.shutdown()
  assert.equal(client.exitCode, 0)
  console.log('\nDEMO OK')
} catch (error) {
  console.error('DEMO FAILED:', error)
  client.kill()
  process.exitCode = 1
} finally {
  await rm(indexDir, { recursive: true, force: true })
}
