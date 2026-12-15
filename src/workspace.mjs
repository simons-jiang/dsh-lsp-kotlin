/**
 * 工作区文件发现。
 *
 * 只读：不落盘、不跟随目录符号链接。排除规则按目录名匹配；以 `.` 开头的目录一律跳过，
 * 避免把 `.cache`、`.history` 这类工具目录也扫进来。
 */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { logWarn } from './log.mjs'

/** 该文件是不是 Kotlin 源码（`.kt` / `.kts`）。 */
export function isKotlinFile(name) {
  return name.endsWith('.kt') || name.endsWith('.kts')
}

/**
 * 列出工作区内全部 Kotlin 源文件的绝对路径，按字典序稳定排序。
 *
 * @param {string} rootPath - 工作区绝对路径。
 * @param {Set<string>} excludes - 目录名集合。
 * @returns {Promise<string[]>}
 */
export async function listKotlinFiles(rootPath, excludes) {
  const found = []
  async function walk(directory) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      logWarn(`cannot read directory ${directory}: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    for (const entry of entries) {
      // Dirent 来自 lstat：符号链接既不是目录也不是文件，这里直接跳过，防止环。
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || excludes.has(entry.name)) continue
        await walk(join(directory, entry.name))
        continue
      }
      if (entry.isFile() && isKotlinFile(entry.name)) found.push(join(directory, entry.name))
    }
  }
  await walk(rootPath)
  found.sort()
  return found
}
