/**
 * 工作区索引构建。
 *
 * 输入：工作区根 + 排除规则；输出：`files` 记录与查询用的派生映射。
 */

import { readFile, stat } from 'node:fs/promises'
import { relative } from 'node:path'
import { toPosix } from '../paths.mjs'
import { logError, logInfo, logWarn } from '../log.mjs'
import { extractFile } from './parse.mjs'
import { listKotlinFiles } from '../workspace.mjs'

/** 把数组成员加进 Map 的数组里（不重复）。 */
function pushMap(map, key, value) {
  let list = map.get(key)
  if (list === undefined) {
    list = []
    map.set(key, list)
  }
  list.push(value)
}

/** 构建派生映射：FQN、简单名、包、名称 → 文件、文件路径。 */
export function buildMaps(files) {
  const typesByFqn = new Map()
  const typesByName = new Map()
  const typesByPackage = new Map()
  const filesByName = new Map()
  const fileByPath = new Map()
  const allTypes = []
  const memberFunctionsByName = new Map()
  const topFunctionsByName = new Map()
  const memberPropertiesByName = new Map()
  const topPropertiesByName = new Map()
  const recordsByPackage = new Map()
  const companionByOwner = new Map()

  for (const record of Object.values(files)) {
    fileByPath.set(record.path, record)
    for (const name of record.names ?? []) {
      let paths = filesByName.get(name)
      if (paths === undefined) {
        paths = new Set()
        filesByName.set(name, paths)
      }
      paths.add(record.path)
    }
    if (record.package !== '') {
      let records = recordsByPackage.get(record.package)
      if (records === undefined) {
        records = []
        recordsByPackage.set(record.package, records)
      }
      records.push(record)
    }
    for (const type of record.types ?? []) {
      allTypes.push(type)
      if (type.isCompanion === true) companionByOwner.set(type.ownerFqn, type)
      pushMap(typesByFqn, type.fqn, type)
      let byName = typesByName.get(type.name)
      if (byName === undefined) {
        byName = new Set()
        typesByName.set(type.name, byName)
      }
      byName.add(type.fqn)
      if (record.package !== '') {
        let byPackage = typesByPackage.get(record.package)
        if (byPackage === undefined) {
          byPackage = new Set()
          typesByPackage.set(record.package, byPackage)
        }
        byPackage.add(type.fqn)
      }
      for (const member of type.members ?? []) {
        if (member.kind === 'function') {
          pushMap(memberFunctionsByName, member.name, { type, member })
        } else if (member.kind === 'property' || member.kind === 'enumEntry') {
          pushMap(memberPropertiesByName, member.name, { type, member })
        }
      }
    }
    for (const fn of record.functions ?? []) pushMap(topFunctionsByName, fn.name, fn)
    for (const property of record.properties ?? []) pushMap(topPropertiesByName, property.name, property)
  }

  return {
    typesByFqn,
    typesByName,
    typesByPackage,
    filesByName,
    fileByPath,
    allTypes,
    memberFunctionsByName,
    topFunctionsByName,
    memberPropertiesByName,
    topPropertiesByName,
    recordsByPackage,
    companionByOwner,
  }
}

/**
 * 全量构建索引。
 *
 * @param {{ rootPath: string, rootUri: string, config: object, onProgress?: (done: number, total: number) => void }} options
 */
export async function buildIndex({ rootPath, rootUri, config, onProgress }) {
  const absolutePaths = await listKotlinFiles(rootPath, config.excludes)
  const files = {}
  let parsed = 0
  let failed = 0
  let skipped = 0
  let totalBytes = 0

  for (const absolutePath of absolutePaths) {
    const filePath = toPosix(relative(rootPath, absolutePath))
    try {
      const info = await stat(absolutePath)
      if (info.size > config.maxFileBytes) {
        skipped += 1
        logWarn(`skip ${filePath}: ${info.size} bytes > maxFileBytes ${config.maxFileBytes}`)
        continue
      }
      const text = await readFile(absolutePath, 'utf8')
      totalBytes += info.size
      const record = await extractFile(text, filePath)
      files[filePath] = {
        ...record,
        mtimeMs: info.mtimeMs,
        size: info.size,
      }
      parsed += 1
    } catch (error) {
      failed += 1
      logError(`cannot index ${filePath}`, error)
    }
    if (onProgress !== undefined && (parsed + failed) % 200 === 0) onProgress(parsed + failed, absolutePaths.length)
  }

  logInfo(`indexed ${parsed} Kotlin files (${failed} failed, ${skipped} skipped, ${Math.round(totalBytes / 1024)} KB)`)
  return {
    version: 1,
    rootUri,
    files,
    maps: buildMaps(files),
    stats: { fileCount: Object.keys(files).length, parsed, failed, skipped, totalBytes },
  }
}

/**
 * 把已有索引与磁盘对齐：只重读新增或 mtime/size 变化的 Kotlin 文件，
 * 消失的文件从索引删除，有变化时重建派生映射。
 *
 * 切分支会改工作区文件但不会改常驻的索引对象；每次查询前调用这里，
 * 避免仍用旧分支的行号返回定义和引用。无变化时不重建 maps，也不改写磁盘。
 *
 * @param {{ rootPath: string, index: { files?: Record<string, object>, maps?: object }, config: object }} options
 * @returns {Promise<{
 *   changed: boolean,
 *   files: Record<string, object>,
 *   maps: object,
 *   stats: { fileCount: number, parsed: number, failed: number, skipped: number, added: number, updated: number, removed: number }
 * }>}
 */
export async function refreshIndex({ rootPath, index, config }) {
  const previous = index.files ?? {}
  const files = {}
  const absolutePaths = await listKotlinFiles(rootPath, config.excludes)
  let parsed = 0
  let failed = 0
  let skipped = 0
  let added = 0
  let updated = 0

  for (const absolutePath of absolutePaths) {
    const filePath = toPosix(relative(rootPath, absolutePath))
    const old = previous[filePath]
    try {
      const info = await stat(absolutePath)
      if (info.size > config.maxFileBytes) {
        skipped += 1
        logWarn(`skip ${filePath}: ${info.size} bytes > maxFileBytes ${config.maxFileBytes}`)
        continue
      }
      if (old !== undefined && old.mtimeMs === info.mtimeMs && old.size === info.size) {
        files[filePath] = old
        continue
      }
      const text = await readFile(absolutePath, 'utf8')
      const record = await extractFile(text, filePath)
      files[filePath] = { ...record, mtimeMs: info.mtimeMs, size: info.size }
      parsed += 1
      if (old === undefined) added += 1
      else updated += 1
    } catch (error) {
      failed += 1
      logError(`cannot index ${filePath}`, error)
    }
  }

  let removed = 0
  for (const filePath of Object.keys(previous)) {
    if (files[filePath] === undefined) removed += 1
  }
  const changed = added > 0 || updated > 0 || removed > 0
  const stats = { fileCount: Object.keys(files).length, parsed, failed, skipped, added, updated, removed }
  return {
    changed,
    files: changed ? files : previous,
    maps: changed ? buildMaps(files) : index.maps,
    stats,
  }
}
