/**
 * `initializationOptions`、工作区根与索引目录。
 *
 * 所有生成物都必须落在工作区之外：默认根是 `${DSH_HOME:-~/.dsh}/lsp-data/dsh-lsp-kotlin`，
 * 每个工作区再按根 URI 的 sha1 前缀隔离。配置指向工作区内时回退到默认根并告警，
 * 这是「不要把索引写进源码」的硬保证。
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { logWarn } from './log.mjs'

/** 任何深度都跳过的目录名。 */
export const DEFAULT_EXCLUDES = [
  '.git',
  '.idea',
  '.gradle',
  '.mvn',
  '.vscode',
  '.kls',
  'target',
  'build',
  'out',
  'node_modules',
  'dist',
]

/** DSH 的 home；测试实例通过 `DSH_HOME` 隔离。 */
export function dshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return configured === '' ? join(homedir(), '.dsh') : configured
}

/** 默认索引根，不含工作区 id。 */
export function defaultIndexRoot() {
  return join(dshHome(), 'lsp-data', 'dsh-lsp-kotlin')
}

/** 把一个值收成有限正整数，非法时回退。 */
function positiveInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  const integer = Math.floor(number)
  if (integer < min || integer > max) return fallback
  return integer
}

/**
 * 解析 `initializationOptions`，任何非法值都回退而不是抛错。
 *
 * @param {unknown} raw - LSP initialize 的 initializationOptions。
 * @returns 归一化后的配置。
 */
export function normalizeOptions(raw) {
  const options = raw !== null && typeof raw === 'object' ? raw : {}
  const configuredIndexDir = typeof options.indexDir === 'string' ? options.indexDir.trim() : ''
  const indexDir = configuredIndexDir !== '' && isAbsolute(configuredIndexDir)
    ? resolve(configuredIndexDir)
    : defaultIndexRoot()
  if (configuredIndexDir !== '' && !isAbsolute(configuredIndexDir)) {
    logWarn(`indexDir must be absolute, using ${indexDir}`)
  }
  const extraExcludes = Array.isArray(options.excludes)
    ? options.excludes.filter((name) => typeof name === 'string' && name.trim() !== '').map((name) => name.trim())
    : []
  return {
    indexDir,
    maxResults: positiveInt(options.maxResults, 1000, 1, 100000),
    maxFileBytes: positiveInt(options.maxFileBytes, 2000000, 1024, 100 * 1024 * 1024),
    excludes: new Set([...DEFAULT_EXCLUDES, ...extraExcludes]),
  }
}

/** 取 initialize 里的工作区 URI：优先 rootUri，其次第一个 workspaceFolders。 */
export function workspaceFolderUri(params) {
  if (typeof params?.rootUri === 'string' && params.rootUri !== '') return params.rootUri
  const folder = Array.isArray(params?.workspaceFolders) ? params.workspaceFolders[0] : undefined
  return typeof folder?.uri === 'string' ? folder.uri : ''
}

/** `file:` URI → 本机绝对路径；非 file 或坏 URI 返回空串。 */
export function rootPathOf(uri) {
  if (typeof uri !== 'string' || uri === '') return ''
  try {
    const path = fileURLToPath(uri)
    return isAbsolute(path) ? resolve(path) : ''
  } catch {
    return ''
  }
}

/** 工作区身份：根 URI 的 sha1 前 16 位。 */
export function workspaceIdOf(rootUri) {
  return createHash('sha1').update(String(rootUri ?? ''), 'utf8').digest('hex').slice(0, 16)
}

/** `child` 是否在 `parent` 内（含相等返回 false）。 */
export function isInside(parent, child) {
  if (parent === '' || child === '') return false
  const rel = relative(resolve(parent), resolve(child))
  if (rel === '') return false
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 该工作区的索引目录。
 *
 * 配置目录若落在工作区内，回退到默认根，避免把索引写进源码树。
 */
export function indexDirFor(config, rootPath, rootUri) {
  const id = workspaceIdOf(rootUri)
  const preferred = join(config.indexDir, id)
  if (isInside(rootPath, preferred)) {
    const fallback = join(defaultIndexRoot(), id)
    logWarn(`indexDir ${config.indexDir} is inside the workspace; using ${fallback}`)
    return fallback
  }
  return preferred
}
