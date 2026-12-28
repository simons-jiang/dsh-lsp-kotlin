import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildIndex } from '../src/index/build.mjs'
import { normalizeOptions } from '../src/config.mjs'
import { createService } from '../src/service.mjs'
import { arityMatches } from '../src/resolve/resolve.mjs'
import { positionOf } from './helpers/positions.mjs'

const rootPath = fileURLToPath(new URL('./fixtures/workspace', import.meta.url))
const rootUri = pathToFileURL(rootPath).href
const prefix = 'src/main/kotlin/com/example/'
let base
let service
const texts = new Map()

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'dsh-lsp-kotlin-resolver-'))
  const config = normalizeOptions({ indexDir: base })
  service = createService({ rootPath, rootUri, indexDir: join(base, 'index'), config, documents: undefined })
  await service.warmUp()
})

after(async () => {
  service?.dispose()
  await rm(base, { recursive: true, force: true })
})

async function textOf(rel) {
  if (!texts.has(rel)) texts.set(rel, await readFile(join(rootPath, rel), 'utf8'))
  return texts.get(rel)
}

async function locate(rel, lineSnippet, token) {
  const text = await textOf(`${prefix}${rel}`)
  return {
    uri: pathToFileURL(join(rootPath, `${prefix}${rel}`)).href,
    position: positionOf(text, lineSnippet, token),
  }
}

function lineOf(text, snippet) {
  const line = text.split('\n').findIndex((entry) => entry.includes(snippet))
  assert.ok(line >= 0, `line containing ${snippet} must exist`)
  return line
}

async function expectDefinition(rel, lineSnippet, token, targetFile, targetSnippet) {
  const { uri, position } = await locate(rel, lineSnippet, token)
  const locations = await service.definition({ textDocument: { uri }, position })
  assert.ok(Array.isArray(locations) && locations.length > 0, `definition for ${lineSnippet} / ${token}`)
  assert.equal(locations.length, 1)
  assert.ok(locations[0].uri.endsWith(targetFile), `${locations[0].uri} should end with ${targetFile}`)
  const targetText = await textOf(`${prefix}${targetFile}`)
  assert.equal(locations[0].range.start.line, lineOf(targetText, targetSnippet))
  return { uri, position, location: locations[0] }
}

test('接口方法调用 → 接口声明；具体实现接收者 → 实现类的方法', async () => {
  await expectDefinition('Caller.kt', 'api.detail(1L)', 'detail', 'Api.kt', 'fun detail')
  // `val impl: Api = ApiImpl()` 的静态类型是接口，因此仍解析到接口方法。
  await expectDefinition('Caller.kt', 'impl.detail(2L)', 'detail', 'Api.kt', 'fun detail')
  await expectDefinition('Caller.kt', 'impl.detail(3L)', 'detail', 'ApiImpl.kt', 'override fun detail')
})

test('构造器、属性、枚举项、伴生对象函数与对象调用', async () => {
  await expectDefinition('Features.kt', 'PurchaseOrder(1, "book")', 'PurchaseOrder', 'Order.kt', 'data class Order')
  await expectDefinition('Features.kt', 'kind.label', 'label', 'Kind.kt', 'val label')
  await expectDefinition('Features.kt', 'Kind.SPECIAL', 'SPECIAL', 'Kind.kt', 'SPECIAL(')
  await expectDefinition('Features.kt', 'Kind.SIMPLE.matches(kind)', 'matches', 'Kind.kt', 'fun matches')
  await expectDefinition('Features.kt', 'PurchaseOrder.empty()', 'empty', 'Order.kt', 'fun empty')
  await expectDefinition('Features.kt', 'empty.summary()', 'summary', 'Order.kt', 'fun summary')
  await expectDefinition('Features.kt', 'Helper.tag(description)', 'tag', 'util/Helper.kt', 'fun tag')
  await expectDefinition('Features.kt', 'topHelper()', 'topHelper', 'util/Helper.kt', 'fun topHelper')
})

test('尾随 lambda 的调用按实际参数个数解析，链式调用的返回类型也能接上', async () => {
  await expectDefinition('Features.kt', 'withCallback("a") { println(it) }', 'withCallback', 'Features.kt', 'fun withCallback')
  await expectDefinition('Features.kt', 'withCallback("b", { println(it) })', 'withCallback', 'Features.kt', 'fun withCallback')
  await expectDefinition('Features.kt', 'Chain().first { println(it) }', 'first', 'Features.kt', 'fun first')
  await expectDefinition('Features.kt', '.first { println(it) }.second()', 'second', 'Features.kt', 'fun second')
})

test('赋值左侧的属性访问也解析到属性声明', async () => {
  await expectDefinition('Features.kt', 'order.title = "renamed"', 'title', 'Order.kt', 'var title')
  await expectDefinition('Features.kt', 'val copy = order.title', 'title', 'Order.kt', 'var title')
})

test('lambda 的隐式 it 按集合元素类型解析（含 Page.records）', async () => {
  await expectDefinition('Features.kt', 'orders.map { it.title }', 'title', 'Order.kt', 'var title')
  await expectDefinition('Features.kt', 'page.records.map { it.title }', 'title', 'Order.kt', 'var title')
})

test('lambda 显式形参、groupBy 的 Map 值类型与 apply 的 this 接收者', async () => {
  await expectDefinition('Features.kt', 'grouped["x"]?.map { item -> item.title }', 'title', 'Order.kt', 'var title')
  await expectDefinition('Features.kt', 'val name = item.title', 'title', 'Order.kt', 'var title')
  await expectDefinition('Features.kt', 'this.label = "nested"', 'label', 'Features.kt', 'var label')
})

test('扩展函数：调用与隐式接收者成员', async () => {
  await expectDefinition('Features.kt', 'order.describe()', 'describe', 'Features.kt', 'fun Order.describe')
  await expectDefinition('Features.kt', 'fun Order.describe', 'title', 'Order.kt', 'var title')
  await expectDefinition('Features.kt', 'fun Order.describe', 'label', 'Order.kt', 'val label')
})

test('局部变量与参数', async () => {
  await expectDefinition('Caller.kt', 'val message = greet(greeting)', 'greet', 'Caller.kt', 'fun greet')
  await expectDefinition('Caller.kt', 'val message = greet(greeting)', 'greeting', 'Caller.kt', 'val greeting')
  await expectDefinition('Caller.kt', 'return other + name', 'name', 'Caller.kt', 'val name')
  await expectDefinition('Caller.kt', 'val name = api.detail', 'api', 'Caller.kt', 'fun call(api: Api)')
})

test('类型引用（同文件、同包、import 别名）', async () => {
  const alias = await locate('Features.kt', 'val order = PurchaseOrder', 'PurchaseOrder')
  const definition = await service.definition({ textDocument: { uri: alias.uri }, position: alias.position })
  assert.equal(definition.length, 1)
  assert.ok(definition[0].uri.endsWith('Order.kt'))
  assert.equal(definition[0].range.start.line, lineOf(await textOf(`${prefix}Order.kt`), 'data class Order'))
})

test('hover：签名 + owner + KDoc', async () => {
  {
    const { uri, position } = await locate('Caller.kt', 'api.detail(1L)', 'detail')
    const hover = await service.hover({ textDocument: { uri }, position })
    assert.equal(hover.contents.kind, 'markdown')
    assert.match(hover.contents.value, /fun detail\(id: Long\): String/)
    assert.match(hover.contents.value, /com\.example\.Api#detail/)
    assert.match(hover.contents.value, /返回订单详情。/)
  }
  {
    const { uri, position } = await locate('Features.kt', 'Kind.SPECIAL', 'Kind')
    const hover = await service.hover({ textDocument: { uri }, position })
    assert.match(hover.contents.value, /enum class com\.example\.Kind/)
  }
  {
    const { uri, position } = await locate('Caller.kt', 'val message = greet(greeting)', 'greeting')
    const hover = await service.hover({ textDocument: { uri }, position })
    assert.match(hover.contents.value, /String greeting/)
  }
  {
    const { uri, position } = await locate('Features.kt', 'order.describe()', 'describe')
    const hover = await service.hover({ textDocument: { uri }, position })
    assert.match(hover.contents.value, /fun Order\.describe\(\): String/)
  }
})

test('引用：override 契约、调用点与声明，且恒含声明', async () => {
  const { uri, position } = await locate('Api.kt', 'fun detail', 'detail')
  const references = await service.references({ textDocument: { uri }, position, context: { includeDeclaration: true } })
  const files = references.map((location) => location.uri.split('/').pop())
  assert.ok(references.length >= 4, `expected at least 4 references, got ${references.length}`)
  assert.ok(files.includes('Api.kt'))
  assert.ok(files.includes('ApiImpl.kt'))
  assert.ok(files.filter((file) => file === 'Caller.kt').length >= 2)

  const greeting = await locate('Caller.kt', 'val greeting = "hello"', 'greeting')
  const localRefs = await service.references({ textDocument: { uri: greeting.uri }, position: greeting.position })
  assert.equal(localRefs.length, 2)
})

test('实现：接口 → 实现类；接口方法 → override', async () => {
  const api = await locate('Api.kt', 'interface Api', 'Api')
  const typeImpls = await service.implementation({ textDocument: { uri: api.uri }, position: api.position })
  assert.equal(typeImpls.length, 1)
  assert.ok(typeImpls[0].uri.endsWith('ApiImpl.kt'))

  const method = await locate('Api.kt', 'fun detail', 'detail')
  const methodImpls = await service.implementation({ textDocument: { uri: method.uri }, position: method.position })
  assert.equal(methodImpls.length, 1)
  assert.ok(methodImpls[0].uri.endsWith('ApiImpl.kt'))
  assert.equal(methodImpls[0].range.start.line, lineOf(await textOf(`${prefix}ApiImpl.kt`), 'override fun detail'))
})

test('arityMatches：默认参数与 vararg', () => {
  const optional = { params: [{ hasDefault: true }, { hasDefault: false }], varargs: false }
  assert.equal(arityMatches(optional, 1), true)
  assert.equal(arityMatches(optional, 2), true)
  assert.equal(arityMatches(optional, 0), false)
  assert.equal(arityMatches({ params: [{}, {}], varargs: true }, 1), true)
  assert.equal(arityMatches({ params: [{}, {}], varargs: true }, 2), true)
})
