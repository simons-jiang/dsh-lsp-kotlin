import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildIndex } from '../src/index/build.mjs'
import { loadIndex, saveIndex } from '../src/index/store.mjs'
import { normalizeOptions, workspaceIdOf } from '../src/config.mjs'
import { createService } from '../src/service.mjs'
import { positionOf } from './helpers/positions.mjs'

const fixtureRoot = fileURLToPath(new URL('./fixtures/workspace', import.meta.url))
const source = 'src/main/kotlin/com/example/'

/** 搭一个带磁盘索引的临时工作区，模拟服务已经暖启动。 */
async function setup(t) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-lsp-kotlin-refresh-'))
  const rootPath = join(base, 'workspace')
  await cp(fixtureRoot, rootPath, { recursive: true })
  const rootUri = pathToFileURL(rootPath).href
  const config = normalizeOptions({ indexDir: join(base, 'index') })
  const indexDir = join(base, 'index', workspaceIdOf(rootUri))
  await saveIndex(indexDir, await buildIndex({ rootPath, rootUri, config }))
  const service = createService({ rootPath, rootUri, indexDir, config, documents: undefined })
  await service.warmUp()
  t.after(async () => {
    service.dispose()
    await rm(base, { recursive: true, force: true })
  })
  return { service, rootPath, rootUri, indexDir }
}

/** Caller.kt 里 `api.detail(1L)` 的位置。 */
async function callPosition(rootPath) {
  const path = join(rootPath, `${source}Caller.kt`)
  const text = await readFile(path, 'utf8')
  return { uri: pathToFileURL(path).href, position: positionOf(text, 'api.detail(1L)', 'detail') }
}

test('切分支导致文件行号变化后，定义和引用都使用刷新后的行号', async (t) => {
  const { service, rootPath, rootUri, indexDir } = await setup(t)
  const caller = await callPosition(rootPath)
  const apiPath = join(rootPath, `${source}Api.kt`)
  const apiUri = pathToFileURL(apiPath).href
  const oldLine = (await readFile(apiPath, 'utf8')).split('\n').findIndex((line) => line.includes('fun detail('))
  assert.notEqual(oldLine, -1)

  const before = await service.definition({ textDocument: { uri: caller.uri }, position: caller.position })
  assert.equal(before[0].range.start.line, oldLine)
  assert.equal(before[0].uri, apiUri)
  const mapsBefore = service.index.maps
  await service.definition({ textDocument: { uri: caller.uri }, position: caller.position })
  assert.equal(service.index.maps, mapsBefore, '未变化的查询不重建索引映射')

  // 行号前插入注释，模拟切分支后同一方法被挪到另一个位置。
  const original = await readFile(apiPath, 'utf8')
  const oldInfo = await stat(apiPath)
  await writeFile(apiPath, '// shifted by a branch switch\n'.repeat(5) + original)
  const newTime = new Date(oldInfo.mtimeMs + 2000)
  await utimes(apiPath, newTime, newTime)
  const newLine = oldLine + 5

  const [definition, references] = await Promise.all([
    service.definition({ textDocument: { uri: caller.uri }, position: caller.position }),
    service.references({ textDocument: { uri: caller.uri }, position: caller.position }),
  ])
  assert.equal(definition[0].range.start.line, newLine, '定义跳到新分支的真正行号')
  assert.equal(definition[0].uri, apiUri)
  assert.ok(references.some((entry) => entry.uri === apiUri && entry.range.start.line === newLine),
    '引用结果里的声明位置也更新')
  assert.ok(!references.some((entry) => entry.uri === apiUri && entry.range.start.line === oldLine),
    '不再返回旧分支的声明行')

  const saved = await loadIndex(indexDir, rootUri)
  const savedApi = saved.files[`${source}Api.kt`]
  const detail = savedApi.types.find((type) => type.fqn === 'com.example.Api').members.find((member) => member.name === 'detail')
  assert.equal(detail.nameRange.start.line, newLine, '刷新后的索引也落盘')
})

test('索引增量刷新：新增和删除 Kotlin 文件同步到内存索引', async (t) => {
  const { service, rootPath } = await setup(t)
  const caller = await callPosition(rootPath)
  const addedPath = join(rootPath, `${source}Added.kt`)
  const addedKey = `${source}Added.kt`
  await writeFile(addedPath, 'package com.example\n\nclass Added {\n    fun ping(): String = "pong"\n}\n')
  await service.definition({ textDocument: { uri: caller.uri }, position: caller.position })
  assert.ok(service.index.files[addedKey] !== undefined, '新文件进入索引')

  await rm(addedPath)
  await service.definition({ textDocument: { uri: caller.uri }, position: caller.position })
  assert.equal(service.index.files[addedKey], undefined, '删除的文件离开索引')
  assert.equal(service.index.stats.fileCount, 7)
})
