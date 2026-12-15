import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildIndex } from '../src/index/build.mjs'
import { saveIndex } from '../src/index/store.mjs'
import { normalizeOptions, workspaceIdOf } from '../src/config.mjs'
import { createService } from '../src/service.mjs'
import { positionOf } from './helpers/positions.mjs'

const rootPath = fileURLToPath(new URL('./fixtures/workspace', import.meta.url))
const rootUri = pathToFileURL(rootPath).href
const source = 'src/main/kotlin/com/example/'
let base

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'dsh-lsp-kotlin-service-'))
})

after(async () => {
  await rm(base, { recursive: true, force: true })
})

async function cachedService() {
  const config = normalizeOptions({ indexDir: base })
  const indexDir = join(base, workspaceIdOf(rootUri))
  const index = await buildIndex({ rootPath, rootUri, config })
  await saveIndex(indexDir, index)
  const service = createService({ rootPath, rootUri, indexDir, config, documents: undefined })
  await service.warmUp()
  return service
}

test('暖启动命中缓存并返回四个操作', async () => {
  const service = await cachedService()
  try {
    assert.equal(service.index.stats.cached, true)

    const text = await readFile(join(rootPath, source, 'Caller.kt'), 'utf8')
    const uri = pathToFileURL(join(rootPath, source, 'Caller.kt')).href
    const position = positionOf(text, 'api.detail(1L)', 'detail')

    const definitions = await service.definition({ textDocument: { uri }, position })
    assert.equal(definitions.length, 1)
    assert.match(definitions[0].uri, /Api\.kt$/)

    const hover = await service.hover({ textDocument: { uri }, position })
    assert.match(hover.contents.value, /fun detail\(id: Long\): String/)

    const references = await service.references({ textDocument: { uri }, position })
    assert.ok(references.length >= 4)

    const implementations = await service.implementation({ textDocument: { uri }, position })
    assert.equal(implementations.length, 1)
    assert.match(implementations[0].uri, /ApiImpl\.kt$/)
  } finally {
    service.dispose()
  }
})
