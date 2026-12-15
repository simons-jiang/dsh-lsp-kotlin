/**
 * 类型名解析与类型层级。
 *
 * 解析顺序：同文件 → 单类型 import → 同包 → 通配 import → 全局唯一。
 * 只做语法层解析，不加载 classpath；Kotlin 标准库与 Java 基础类型视为外部类型。
 */

/** Kotlin 标准库/Java 基础类型：语法层拿不到声明，不当作工作区类型。 */
const BUILTINS = new Set([
  'Int', 'Long', 'Short', 'Byte', 'Double', 'Float', 'Boolean', 'Char', 'Unit', 'Any', 'Nothing',
  'String', 'CharSequence', 'Number', 'Comparable', 'Throwable', 'Exception', 'RuntimeException',
  'Array', 'IntArray', 'LongArray', 'BooleanArray', 'ByteArray', 'CharArray', 'DoubleArray', 'FloatArray',
  'List', 'MutableList', 'ArrayList', 'Set', 'MutableSet', 'HashSet', 'Map', 'MutableMap', 'HashMap',
  'Collection', 'MutableCollection', 'Iterable', 'Sequence', 'Pair', 'Triple', 'Lazy', 'Result',
  'Function', 'Void', 'Enum',
])

/** 去掉类型上的注解。 */
export function stripAnnotations(text) {
  return String(text ?? '').replace(/@[\w$.]+(?:\([^)]*\))?/g, ' ').trim()
}

/** 类型文本 → 不含泛型/可空标记/注解的基类型。 */
export function baseTypeText(text) {
  let value = stripAnnotations(text)
  const angle = value.indexOf('<')
  if (angle >= 0) value = value.slice(0, angle)
  value = value.replace(/\?$/, '').trim()
  // 函数类型 `(Int) -> String` 没有可供查找的类型名。
  if (value.startsWith('(')) return ''
  return value.trim()
}

/** 类型的简单名（`Outer.Inner` → `Inner`）。 */
export function simpleTypeName(text) {
  const base = baseTypeText(text)
  const segments = base.split('.')
  return segments[segments.length - 1] ?? ''
}

/** 顶层泛型实参；没有泛型时返回空数组。 */
export function typeArguments(text) {
  const value = String(text ?? '')
  const start = value.indexOf('<')
  if (start < 0) return []
  let depth = 0
  let current = ''
  const result = []
  for (let index = start; index < value.length; index += 1) {
    const character = value[index]
    if (character === '<') {
      depth += 1
      if (depth === 1) continue
    } else if (character === '>') {
      depth -= 1
      if (depth === 0) {
        if (current.trim() !== '') result.push(current.trim())
        break
      }
    } else if (character === ',' && depth === 1) {
      result.push(current.trim())
      current = ''
      continue
    }
    if (depth >= 1) current += character
  }
  return result
}

/** 是否基础类型（不参与工作区解析）。 */
export function isBuiltin(name) {
  return BUILTINS.has(baseTypeText(name).split('.').pop() ?? '')
}

/** 文件记录 → 仅类型解析所需的轻量上下文。 */
export function lightContext(record) {
  return {
    package: record?.package ?? '',
    imports: record?.imports ?? [],
    record,
  }
}

/** 把一个候选加入结果，按 FQN 去重。 */
function pushCandidate(candidates, type) {
  if (type === undefined) return
  if (candidates.some((candidate) => candidate.fqn === type.fqn)) return
  candidates.push(type)
}

/**
 * 解析类型名。
 *
 * @param {object} index - `{ maps }` 索引。
 * @param {object} context - FileContext 或 lightContext。
 * @param {string} text - 类型文本，如 `List<Order>`。
 * @returns {{ raw: string, candidates: object[] }}
 */
export function resolveTypeName(index, context, text) {
  const raw = baseTypeText(text)
  const empty = { raw, candidates: [] }
  if (raw === '') return empty
  if (isBuiltin(raw)) return { raw, candidates: [] }

  const record = context.record
  const types = record?.types ?? []
  const typeParam = types.some((type) => (type.typeParams ?? []).includes(raw))
  if (typeParam) return { raw, candidates: [] }

  const candidates = []
  const add = (fqn) => {
    for (const type of index.maps.typesByFqn.get(fqn) ?? []) pushCandidate(candidates, type)
  }

  if (raw.includes('.')) {
    add(raw)
    if (context.package !== '') add(`${context.package}.${raw}`)
    const dot = raw.indexOf('.')
    const head = raw.slice(0, dot)
    const tail = raw.slice(dot + 1)
    const headCandidates = []
    for (const type of types) if (type.name === head) headCandidates.push(type)
    for (const entry of context.imports ?? []) {
      if (!entry.wildcard && entry.simple === head) {
        for (const type of index.maps.typesByFqn.get(entry.fqn) ?? []) headCandidates.push(type)
      }
    }
    for (const fqn of index.maps.typesByName.get(head) ?? []) {
      for (const type of index.maps.typesByFqn.get(fqn) ?? []) headCandidates.push(type)
    }
    for (const headType of headCandidates) add(`${headType.fqn}.${tail}`)
    for (const entry of context.imports ?? []) {
      if (entry.wildcard) add(`${entry.fqn}.${raw}`)
    }
  } else {
    for (const type of types) {
      if (type.name === raw) pushCandidate(candidates, type)
    }
    for (const entry of context.imports ?? []) {
      if (entry.wildcard) continue
      if (entry.simple === raw) add(entry.fqn)
    }
    if (candidates.length === 0 && context.package !== '') add(`${context.package}.${raw}`)
    if (candidates.length === 0) {
      for (const entry of context.imports ?? []) {
        if (entry.wildcard) add(`${entry.fqn}.${raw}`)
      }
    }
    if (candidates.length === 0) {
      for (const fqn of index.maps.typesByName.get(raw) ?? []) add(fqn)
    }
  }

  return { raw, candidates }
}

/** 取第一个候选类型声明。 */
export function resolveFirst(index, context, text) {
  return resolveTypeName(index, context, text).candidates[0]
}

/** 类型声明的父类型列表。 */
export function supertypesOf(index, typeDecl) {
  if (index.supertypeCache === undefined) index.supertypeCache = new Map()
  const cached = index.supertypeCache.get(typeDecl.fqn)
  if (cached !== undefined) return cached
  const record = typeDecl.record ?? index.maps.fileByPath.get(typeDecl.file)
  const context = lightContext(record)
  const result = []
  const seen = new Set()
  for (const entry of typeDecl.superTypes ?? []) {
    for (const type of resolveTypeName(index, context, entry.text).candidates) {
      if (seen.has(type.fqn)) continue
      seen.add(type.fqn)
      result.push(type)
    }
  }
  index.supertypeCache.set(typeDecl.fqn, result)
  return result
}

/** 直接子类型：父 FQN → 子 FQN 集合。 */
export function directSubtypes(index) {
  if (index.subtypeCache !== undefined) return index.subtypeCache
  const map = new Map()
  for (const type of index.maps.allTypes) {
    for (const parent of supertypesOf(index, type)) {
      let children = map.get(parent.fqn)
      if (children === undefined) {
        children = new Set()
        map.set(parent.fqn, children)
      }
      children.add(type.fqn)
    }
  }
  index.subtypeCache = map
  return map
}

/** 一个类型的所有后代 FQN。 */
export function subtypeClosure(index, fqn) {
  const map = directSubtypes(index)
  const result = new Set()
  const queue = [...(map.get(fqn) ?? [])]
  while (queue.length > 0) {
    const current = queue.shift()
    if (result.has(current)) continue
    result.add(current)
    for (const child of map.get(current) ?? []) queue.push(child)
  }
  return result
}

/** candidate 是否是 base 的子类型（含相等）。 */
export function isSubtype(index, candidate, base) {
  if (candidate === base) return true
  const seen = new Set([candidate])
  const queue = [candidate]
  while (queue.length > 0) {
    const current = queue.shift()
    const type = (index.maps.typesByFqn.get(current) ?? [])[0]
    if (type === undefined) continue
    for (const parent of supertypesOf(index, type)) {
      if (parent.fqn === base) return true
      if (seen.has(parent.fqn)) continue
      seen.add(parent.fqn)
      queue.push(parent.fqn)
    }
  }
  return false
}
