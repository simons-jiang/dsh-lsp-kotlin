import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { extractFile } from '../src/index/parse.mjs'

const prefix = 'src/main/kotlin/com/example/'
const pathOf = (name) => `${prefix}${name}`
const read = (name) => readFile(new URL(`./fixtures/workspace/${pathOf(name)}`, import.meta.url), 'utf8')
const extract = async (name) => extractFile(await read(name), pathOf(name))

test('解析 package 与 import（含别名和通配符）', async () => {
  const record = await extract('Features.kt')
  assert.equal(record.package, 'com.example')
  assert.deepEqual(
    record.imports.map((entry) => [entry.fqn, entry.simple, entry.alias ?? '', entry.wildcard]),
    [
      ['com.example.Order', 'PurchaseOrder', 'PurchaseOrder', false],
      ['com.example.util.Helper', 'Helper', '', false],
      ['com.example.util.topHelper', 'topHelper', '', false],
    ],
  )
})

test('data class：主构造属性、KDoc、成员与伴生对象', async () => {
  const record = await extract('Order.kt')
  const order = record.types.find((type) => type.fqn === 'com.example.Order')
  assert.ok(order !== undefined)
  assert.equal(order.kind, 'class')
  assert.equal(order.isData, true)
  assert.equal(order.kdoc, '订单。')
  assert.deepEqual(order.constructorParams.map((param) => param.name), ['id', 'title'])
  assert.equal(order.constructorParams.find((param) => param.name === 'title').mutable, true)

  const members = Object.fromEntries(order.members.map((member) => [`${member.kind}:${member.name}`, member]))
  assert.equal(members['property:id'].type, 'Long')
  assert.equal(members['property:title'].type, 'String')
  assert.equal(members['property:label'].type, 'String')
  assert.equal(members['function:summary'].type, 'String')
  assert.equal(members['function:summary'].arity, 0)

  const companion = record.types.find((type) => type.fqn === 'com.example.Order.Companion')
  assert.ok(companion !== undefined)
  assert.equal(companion.isCompanion, true)
  assert.equal(companion.ownerFqn, 'com.example.Order')
  const names = companion.members.map((member) => `${member.kind}:${member.name}`)
  assert.ok(names.includes('property:PREFIX'))
  assert.ok(names.includes('function:empty'))
})

test('interface：方法是 function，带 KDoc 和参数', async () => {
  const record = await extract('Api.kt')
  const api = record.types.find((type) => type.fqn === 'com.example.Api')
  assert.equal(api.kind, 'interface')
  assert.equal(api.kdoc, '订单接口。')
  const detail = api.members.find((member) => member.name === 'detail')
  assert.equal(detail.kind, 'function')
  assert.equal(detail.kdoc, '返回订单详情。')
  assert.equal(detail.type, 'String')
  assert.equal(detail.arity, 1)
  assert.deepEqual(detail.params.map((param) => [param.name, param.type]), [['id', 'Long']])
  assert.equal(detail.hasBody, false)
  const defaultName = api.members.find((member) => member.name === 'defaultName')
  assert.equal(defaultName.hasBody, true)
  assert.equal(defaultName.type, 'String')
})

test('enum class：枚举项与成员', async () => {
  const record = await extract('Kind.kt')
  const kind = record.types.find((type) => type.fqn === 'com.example.Kind')
  assert.equal(kind.kind, 'enum')
  assert.deepEqual(kind.members.filter((member) => member.kind === 'enumEntry').map((member) => member.name), ['SIMPLE', 'SPECIAL'])
  assert.equal(kind.members.find((member) => member.name === 'label').type, 'String')
  const matches = kind.members.find((member) => member.name === 'matches')
  assert.equal(matches.kind, 'function')
  assert.equal(matches.params[0].type, 'Kind')
})

test('扩展函数带接收者类型', async () => {
  const record = await extract('Features.kt')
  const describe = record.functions.find((fn) => fn.name === 'describe')
  assert.ok(describe !== undefined)
  assert.equal(describe.extension, true)
  assert.equal(describe.receiverType, 'Order')
  assert.equal(describe.type, 'String')
  const use = record.functions.find((fn) => fn.name === 'use')
  assert.equal(use.extension, false)
})

test('同一行里的 emoji 之后，nameRange 用 UTF-16 列', async () => {
  const text = 'val emoji = "😀"; fun greet(name: String) = name\n'
  const record = await extractFile(text, 'Emoji.kt')
  const fn = record.functions.find((entry) => entry.name === 'greet')
  assert.ok(fn !== undefined)
  assert.equal(fn.nameRange.start.character, text.split('\n')[0].indexOf('greet'))
})
