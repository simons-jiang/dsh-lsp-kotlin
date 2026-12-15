/**
 * 服务层：索引生命周期 + 四个操作 + 文件大纲。
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { buildIndex, buildMaps } from './index/build.mjs'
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

  async function locate(uri, position) {
    const context = await contextFor(uri)
    if (context === undefined) return { context: undefined, symbol: undefined }
    return { context, symbol: symbolAt(context, position) }
  }

  async function definition(params) {
    const { context, symbol } = await locate(params?.textDocument?.uri, params?.position)
    if (context === undefined || symbol === undefined) return null
    const locations = resolveDefinition(index, context, symbol, params.position)
    return locations.length === 0 ? null : locations
  }

  async function hover(params) {
    const { context, symbol } = await locate(params?.textDocument?.uri, params?.position)
    if (context === undefined || symbol === undefined) return null
    return hoverAt(index, context, symbol, params.position) ?? null
  }

  async function references(params) {
    const { context, symbol } = await locate(params?.textDocument?.uri, params?.position)
    if (context === undefined || symbol === undefined) return null
    const locations = await resolveReferences(index, context, symbol, params.position, contexts, {
      timeoutMs: 5000,
      maxResults: config.maxResults,
    })
    return locations.length === 0 ? null : locations
  }

  async function implementation(params) {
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
