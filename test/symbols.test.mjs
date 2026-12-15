import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { documentSymbols, flatSymbolsOfSource, prepareSymbols, symbolsOfSource } from '../src/symbols.mjs'

await prepareSymbols()

const prefix = 'src/main/kotlin/com/example/'
const textOf = (name) => readFile(new URL(`./fixtures/workspace/${prefix}${name}`, import.meta.url), 'utf8')
const flatOf = async (name) => flatSymbolsOfSource(await textOf(name))

test('data class 大纲：构造属性、成员与伴生对象', async () => {
  const symbols = symbolsOfSource(await textOf('Order.kt'))
  assert.equal(symbols.length, 1)
  const order = symbols[0]
  assert.equal(order.name, 'Order')
  assert.equal(order.kind, 'class')
  assert.equal(order.detail, '')

  const children = Object.fromEntries(order.children.map((child) => [`${child.kind}:${child.name}`, child]))
  assert.equal(children['field:id'].detail, 'Long')
  assert.equal(children['field:title'].detail, 'String')
  assert.equal(children['field:label'].detail, 'String')
  assert.equal(children['method:summary'].detail, 'summary()')
  assert.ok(children['object:Companion'] !== undefined)

  const companion = children['object:Companion']
  const companionNames = companion.children.map((child) => `${child.kind}:${child.name}`)
  assert.ok(companionNames.includes('field:PREFIX'))
  assert.ok(companionNames.includes('method:empty'))
})

test('接口方法与顶层函数的大纲', async () => {
  const api = symbolsOfSource(await textOf('Api.kt'))[0]
  assert.equal(api.kind, 'interface')
  const detail = api.children.find((child) => child.name === 'detail')
  assert.equal(detail.kind, 'method')
  assert.equal(detail.detail, 'detail(Long)')

  const caller = symbolsOfSource(await textOf('Caller.kt'))
  assert.deepEqual(caller.map((symbol) => `${symbol.kind}:${symbol.name}`), [
    'function:call',
    'function:localScope',
    'function:greet',
    'function:concrete',
  ])
})

test('枚举项与匹配方法', async () => {
  const kind = symbolsOfSource(await textOf('Kind.kt'))[0]
  assert.equal(kind.kind, 'enum')
  assert.deepEqual(kind.children.filter((child) => child.kind === 'enumEntry').map((child) => child.name), ['SIMPLE', 'SPECIAL'])
  const matches = kind.children.find((child) => child.name === 'matches')
  assert.equal(matches.kind, 'method')
  assert.equal(matches.detail, 'matches(Kind)')
})

test('扁平大纲带 parent 与 selectionLine', async () => {
  const flat = await flatOf('Order.kt')
  const empty = flat.find((symbol) => symbol.name === 'empty')
  assert.ok(empty !== undefined)
  assert.equal(empty.parent, 'Order.Companion')
  assert.equal(empty.kind, 'method')
  const title = flat.find((symbol) => symbol.name === 'title')
  assert.equal(title.kind, 'field')
  assert.equal(title.parent, 'Order')
  assert.equal(title.startLine, title.selectionLine)
})

test('包含某一行的最小符号就是它所属的方法', async () => {
  const text = await textOf('Order.kt')
  const flat = flatSymbolsOfSource(text)
  const target = text.split('\n').findIndex((line) => line.includes('fun summary(): String = title'))
  const found = flat.filter((symbol) => target >= symbol.startLine && target <= symbol.endLine)
  found.sort((left, right) => (left.endLine - left.startLine) - (right.endLine - right.startLine))
  assert.equal(found[0].name, 'summary')
})

test('documentSymbols 异步入口与同步入口一致', async () => {
  const source = await textOf('Kind.kt')
  assert.deepEqual(await documentSymbols(source), symbolsOfSource(source))
})
