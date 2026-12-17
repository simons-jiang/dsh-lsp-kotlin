/**
 * 服务层：索引生命周期 + 四个操作 + 文件大纲。
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { buildIndex, buildMaps, refreshIndex } from './index/build.mjs'
import { loadIndex, saveIndex } from './index/store.mjs'
import { ContextStore } from './resolve/context.mjs'
import { symbolAt } from './resolve/symbol.mjs'
import { resolveDefinition, resolveImplementation, resolveReferences } from './resolve/resolve.mjs'
import { hoverAt } from './resolve/hover.mjs'
import { documentSymbols } from './symbols.mjs'
import { logInfo } from './log.mjs'

/**
 * @param {{ rootPath: string, rootUri: string, indexDir: string, config: object, documents: object }} options
 */
export function createService({ rootPath, rootUri, indexDir, config, documents }) {
  const contexts = new ContextStore({ rootPath, maxFileBytes: config.maxFileBytes })
  let index
  let ready
  let refreshing

  async function warmUp() {
    if (rootPath === '' || indexDir === '') {
      logInfo('no workspace root; navigation is empty')
      return
    }
    const cached = await loadIndex(indexDir, rootUri)
    if (cached !== undefined) {
      index = {
        version: cached.version,
        rootUri: cached.rootUri,
        files: cached.files,
        maps: buildMaps(cached.files),
        stats: { fileCount: Object.keys(cached.files).length, cached: true },
      }
      logInfo(`loaded index: ${index.stats.fileCount} Kotlin files from ${indexDir}`)
      return
    }
    index = await buildIndex({ rootPath, rootUri, config })
    try {
      await saveIndex(indexDir, index)
      logInfo(`saved index to ${indexDir}`)
    } catch (error) {
      // 索引落盘失败不影响本次会话的查询。
      logInfo(`cannot save index: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function contextFor(uri) {
    if (rootPath === '' || uri === undefined || uri === null) return undefined
    return contexts.getByUri(uri, undefined, documents)
  }

  /**
   * 查询前把索引与磁盘对齐。
   *
   * 切分支后文件 mtime 变了，但常驻进程里的索引不会自己更新：不刷新就会
   * 继续返回旧分支的行号。并发请求共享一次刷新，未变化时只做 stat
   * 扫描，不重建 maps / 不写盘。有变化时派生缓存也必须一起失效。
   */
  async function refreshFromDisk() {
    if (rootPath === '' || index === undefined) return
    if (refreshing !== undefined) return refreshing
    refreshing = (async () => {
      const result = await refreshIndex({ rootPath, index, config })
      if (!result.changed) return
      index.files = result.files
      index.maps = result.maps
      index.stats = { ...index.stats, ...result.stats }
      delete index.supertypeCache
      delete index.subtypeCache
      logInfo(`refreshed index: ${result.stats.fileCount} Kotlin files (${result.stats.added} added, ${result.stats.updated} updated, ${result.stats.removed} removed)`)
      try {
        await saveIndex(indexDir, index)
      } catch (error) {
        // 刷新后的内存索引仍然可用；落盘失败不影响本次查询。
        logInfo(`cannot save index: ${error instanceof Error ? error.message : String(error)}`)
      }
    })().finally(() => {
      refreshing = undefined
    })
    return refreshing
  }

  async function locate(uri, position) {
    const context = await contextFor(uri)
    if (context === undefined) return { context: undefined, symbol: undefined }
    return { context, symbol: symbolAt(context, position) }
  }

  async function definition(params) {
    await refreshFromDisk()
    const { context, symbol } = await locate(params?.textDocument?.uri, params?.position)
    if (context === undefined || symbol === undefined) return null
    const locations = resolveDefinition(index, context, symbol, params.position)
    return locations.length === 0 ? null : locations
  }

  async function hover(params) {
    await refreshFromDisk()
    const { context, symbol } = await locate(params?.textDocument?.uri, params?.position)
    if (context === undefined || symbol === undefined) return null
    return hoverAt(index, context, symbol, params.position) ?? null
  }

  async function references(params) {
    await refreshFromDisk()
    const { context, symbol } = await locate(params?.textDocument?.uri, params?.position)
    if (context === undefined || symbol === undefined) return null
    const locations = await resolveReferences(index, context, symbol, params.position, contexts, {
      timeoutMs: 5000,
      maxResults: config.maxResults,
    })
    return locations.length === 0 ? null : locations
  }

  async function implementation(params) {
    await refreshFromDisk()
    const { context, symbol } = await locate(params?.textDocument?.uri, params?.position)
    if (context === undefined || symbol === undefined) return null
    const locations = resolveImplementation(index, context, symbol, params.position)
    return locations.length === 0 ? null : locations
  }

  /** 文件大纲：优先用当前打开的文本，只解析这一个文件，不等工作区索引。 */
  async function documentSymbol(params) {
    const uri = params?.textDocument?.uri
    if (typeof uri !== 'string' || uri === '') return null
    let text = documents?.get?.(uri)?.getText?.()
    if (text === undefined) {
      try {
        text = await readFile(fileURLToPath(uri), 'utf8')
      } catch {
        return null
      }
    }
    return documentSymbols(text)
  }

  function dispose() {
    contexts.dispose()
  }

  return {
    warmUp,
    definition,
    hover,
    references,
    implementation,
    documentSymbol,
    dispose,
    get index() {
      return index
    },
  }
}
