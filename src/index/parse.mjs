/**
 * tree-sitter Kotlin 解析与声明抽取。
 *
 * 生成「文件记录」：package、imports、类型/成员声明、顶层函数与属性，以及该文件
 * 出现过的标识符集合。位置直接用 tree-sitter 的 `startPosition`/`endPosition`——
 * web-tree-sitter 的列已经是 UTF-16，和 LSP 的 `character` 单位一致。
 *
 * 语法是 tree-sitter-kotlin（`tree-sitter-wasms@0.1.13` 的 wasm）。它很多声明没有
 * 命名子字段，所以这里按子节点类型与位置关系取名字、参数和返回类型，不依赖字段名。
 */

import { readFile } from 'node:fs/promises'
import { Parser, Language } from 'web-tree-sitter'

/** 语言 id，用于 LSP 文档同步。 */
export const KOTLIN_LANGUAGE_ID = 'kotlin'

/** 一个类型声明的节点类型。接口在语法里也是 class_declaration（带 interface 记号）。 */
export const TYPE_NODE_TYPES = new Set([
  'class_declaration',
  'object_declaration',
  'companion_object',
])

/** 参数类型 / 返回类型的节点类型集合。 */
const TYPE_LIKE = new Set([
  'user_type',
  'nullable_type',
  'function_type',
  'parenthesized_type',
  'dynamic_type',
  'not_nullable_type',
])

let parser
let parserPromise

/** 初始化 wasm 解析器（只做一次）。 */
async function parserInstance() {
  if (parser !== undefined) return parser
  if (parserPromise === undefined) {
    parserPromise = (async () => {
      await Parser.init()
      const wasm = new URL('../../vendor/tree-sitter-kotlin.wasm', import.meta.url)
      const language = await Language.load(await readFile(wasm))
      const instance = new Parser()
      instance.setLanguage(language)
      parser = instance
      return instance
    })()
  }
  return parserPromise
}

/** 预热解析器（外部源码用同步 API 前必须先调用）。 */
export async function ensureParser() {
  await parserInstance()
}

/** 同步解析；解析器已预热时可用。 */
export function parseSourceSync(text) {
  if (parser === undefined) throw new Error('parser is not initialized; call ensureParser() first')
  return parser.parse(text)
}

/** 两个树节点是否是同一个（web-tree-sitter 的包装对象不一定同一引用，必须用 equals）。 */
export function sameNode(left, right) {
  if (left === right) return true
  if (left === undefined || left === null || right === undefined || right === null) return false
  return typeof left.equals === 'function' ? left.equals(right) : false
}

/** `{row,column}` → LSP `{line,character}`。 */
export function pointOf(position) {
  return { line: position.row, character: position.column }
}

/** 节点范围 → LSP Range。 */
export function rangeOf(node) {
  return { start: pointOf(node.startPosition), end: pointOf(node.endPosition) }
}

/** 取指定类型的第一个直接命名子节点。 */
export function childOfType(node, type) {
  return node?.namedChildren?.find((child) => child.type === type)
}

/** 取指定类型的全部直接命名子节点。 */
export function childrenOfType(node, type) {
  return (node?.namedChildren ?? []).filter((child) => child.type === type)
}

/** 节点下第一个 `simple_identifier`。 */
function firstSimpleIdentifier(node) {
  return node?.namedChildren?.find((child) => child.type === 'simple_identifier')
}

/** 一个参数（`parameter` / `class_parameter`）的 `{ name, type, varargs }`。 */
function parameterOf(node, varargs) {
  const nameNode = firstSimpleIdentifier(node)
  if (nameNode === undefined) return undefined
  let type = ''
  const children = node.children
  const colon = children.findIndex((child) => child.type === ':')
  if (colon >= 0) {
    const typeNode = children.slice(colon + 1).find((child) => child.isNamed && TYPE_LIKE.has(child.type))
    type = typeNode?.text.trim() ?? ''
  }
  const hasDefault = children.some((child) => child.type === '=')
  return {
    name: nameNode.text,
    type,
    varargs: varargs === true,
    hasDefault,
    nameRange: rangeOf(nameNode),
    range: rangeOf(node),
  }
}

/** `function_value_parameters` → 参数数组（含 vararg 标记）。 */
function parametersOf(node) {
  const parameters = childOfType(node, 'function_value_parameters')
  if (parameters === undefined) return []
  const result = []
  let varargs = false
  for (const child of parameters.namedChildren) {
    if (child.type === 'parameter_modifiers') {
      varargs = /vararg/.test(child.text)
      continue
    }
    if (child.type !== 'parameter' && child.type !== 'parameter_with_optional_type') continue
    const parameter = parameterOf(child, varargs)
    varargs = false
    if (parameter !== undefined) result.push(parameter)
  }
  return result
}

/** `class_parameter` 列表。 */
function classParametersOf(node) {
  const constructor = childOfType(node, 'primary_constructor')
  if (constructor === undefined) return []
  const result = []
  for (const parameter of constructor.namedChildren) {
    if (parameter.type !== 'class_parameter') continue
    const parsed = parameterOf(parameter, false)
    if (parsed === undefined) continue
    const binding = childOfType(parameter, 'binding_pattern_kind')
    parsed.property = binding !== undefined
    parsed.mutable = binding?.text === 'var'
    result.push(parsed)
  }
  return result
}

/** 声明前的 KDoc；只认 `/**` 块注释。 */
export function kdocOf(node) {
  const previous = node.previousNamedSibling
  if (previous === null || previous === undefined) return ''
  if (previous.type === 'multiline_comment') {
    return previous.text.startsWith('/**') ? cleanKdoc(previous.text) : ''
  }
  // tree-sitter-kotlin 会把顶层声明前的 KDoc 收进前一个节点（package_header /
  // import_list）的末尾；成员声明的 KDoc 才是普通兄弟节点。两种都认。
  const comments = previous.descendantsOfType('multiline_comment')
  const last = comments[comments.length - 1]
  return last !== undefined && last.text.startsWith('/**') ? cleanKdoc(last.text) : ''
}

/** 把 `/** ... *\/` 收成可读文本。 */
export function cleanKdoc(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/**')) return ''
  const body = raw.replace(/^\/\*\*/, '').replace(/\*\/$/, '')
  return body.split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
    .join('\n')
    .trim()
}

/** 修饰符文本列表（不含注解）。 */
export function modifiersOfNode(node) {
  const modifiers = childOfType(node, 'modifiers')
  if (modifiers === undefined) return []
  const result = []
  for (const child of modifiers.namedChildren) {
    if (child.type === 'annotation') continue
    const text = child.text.trim().replace(/\s+/g, ' ')
    if (text !== '') result.push(text)
  }
  return result
}

/** 类型声明的种类：class / interface / enum / annotation / object。 */
export function typeKindOfNode(node) {
  if (node.type === 'object_declaration' || node.type === 'companion_object') return 'object'
  const tokens = node.children.map((child) => child.type)
  if (tokens.includes('interface')) return 'interface'
  if (tokens.includes('enum')) return 'enum'
  const mods = modifiersOfNode(node)
  if (mods.includes('annotation')) return 'annotation'
  return 'class'
}

/** 类型声明的名字（companion object 没名字时叫 Companion）。 */
export function typeNameOfNode(node) {
  const name = node.namedChildren.find((child) => child.type === 'type_identifier')
  return name?.text ?? 'Companion'
}

/** 类型声明的名字节点（可能为 undefined，例如匿名 companion object）。 */
export function typeNameNodeOf(node) {
  return node.namedChildren.find((child) => child.type === 'type_identifier')
}

/** 类型参数的简单名。 */
function typeParamsOf(node) {
  const parameters = childOfType(node, 'type_parameters')
  if (parameters === undefined) return []
  return childrenOfType(parameters, 'type_parameter')
    .map((parameter) => parameter.namedChildren.find((child) => (
      child.type === 'type_identifier' || child.type === 'simple_identifier'
    ))?.text ?? '')
    .filter((name) => name !== '')
}

/** 父类型文本：`delegation_specifier` 里的 user_type。 */
function superTypesOf(node) {
  const result = []
  const seen = new Set()
  for (const specifier of node.namedChildren) {
    if (specifier.type !== 'delegation_specifier') continue
    const type = specifier.namedChildren.find((child) => child.type === 'user_type')
      ?? specifier.namedChildren.find((child) => child.type === 'constructor_invocation')?.namedChildren.find((child) => child.type === 'user_type')
    if (type === undefined) continue
    const text = type.text.trim()
    if (text === '' || seen.has(text)) continue
    seen.add(text)
    result.push({ relation: 'extends', text })
  }
  return result
}

/** 函数/属性声明里，名字前面的扩展接收者类型（`fun Foo.bar()` 的 Foo）。 */
function extensionReceiverOf(node, nameNode) {
  if (nameNode === undefined) return ''
  for (const child of node.namedChildren) {
    if (sameNode(child, nameNode)) break
    if (child.type === 'user_type' || child.type === 'nullable_type') return child.text.trim()
  }
  return ''
}

/** 函数返回类型（显式注解）；没有注解返回空串。 */
function returnTypeOf(node, parameters) {
  let after = false
  for (const child of node.namedChildren) {
    if (sameNode(child, parameters)) {
      after = true
      continue
    }
    if (!after) continue
    if (child.type === 'function_body') break
    if (TYPE_LIKE.has(child.type)) return child.text.trim()
  }
  return ''
}

/** 方法/函数声明。 */
function functionMember(node, file) {
  const parametersNode = childOfType(node, 'function_value_parameters')
  if (parametersNode === undefined) return undefined
  const nameNode = parametersNode.previousNamedSibling
  if (nameNode === undefined || nameNode.type !== 'simple_identifier') return undefined
  const params = parametersOf(node)
  return {
    kind: 'function',
    name: nameNode.text,
    file,
    mods: modifiersOfNode(node),
    kdoc: kdocOf(node),
    range: rangeOf(node),
    nameRange: rangeOf(nameNode),
    type: returnTypeOf(node, parametersNode),
    params,
    arity: params.length,
    varargs: params.some((parameter) => parameter.varargs),
    hasBody: childOfType(node, 'function_body') !== undefined,
    typeParams: typeParamsOf(node),
    receiverType: extensionReceiverOf(node, nameNode),
    extension: extensionReceiverOf(node, nameNode) !== '',
  }
}

/** 属性声明（顶层/类成员）。局部变量也会被解析，由调用方决定是否收录。 */
function propertyMember(node, file) {
  const declaration = childOfType(node, 'variable_declaration')
  if (declaration === undefined) return undefined
  const nameNode = firstSimpleIdentifier(declaration)
  if (nameNode === undefined) return undefined
  let type = ''
  const children = declaration.children
  const colon = children.findIndex((child) => child.type === ':')
  if (colon >= 0) {
    const typeNode = children.slice(colon + 1).find((child) => child.isNamed && TYPE_LIKE.has(child.type))
    type = typeNode?.text.trim() ?? ''
  }
  const binding = childOfType(node, 'binding_pattern_kind')
  return {
    kind: 'property',
    name: nameNode.text,
    file,
    mods: modifiersOfNode(node),
    kdoc: kdocOf(node),
    range: rangeOf(node),
    nameRange: rangeOf(nameNode),
    type,
    mutable: binding?.text === 'var',
    params: [],
    arity: 0,
    hasBody: false,
    typeParams: typeParamsOf(node),
    receiverType: extensionReceiverOf(node, nameNode),
    extension: extensionReceiverOf(node, nameNode) !== '',
  }
}

/** 枚举项。 */
function enumEntryMember(node, file, typeFqn) {
  const nameNode = firstSimpleIdentifier(node)
  if (nameNode === undefined) return undefined
  return {
    kind: 'enumEntry',
    name: nameNode.text,
    file,
    mods: modifiersOfNode(node),
    kdoc: kdocOf(node),
    range: rangeOf(node),
    nameRange: rangeOf(nameNode),
    type: typeFqn,
    params: [],
    arity: 0,
    hasBody: childOfType(node, 'class_body') !== undefined,
    typeParams: [],
    extension: false,
  }
}

/** 一个类型声明的全部直接成员（含嵌套类型）。 */
function collectMembers(node, file, type, nested, packageName) {
  const body = childOfType(node, 'class_body') ?? childOfType(node, 'enum_class_body')
  if (body === undefined) return
  for (const child of body.namedChildren) {
    if (TYPE_NODE_TYPES.has(child.type)) {
      nested.push(extractType(child, file, type.fqn, packageName))
      continue
    }
    if (child.type === 'function_declaration') {
      const member = functionMember(child, file)
      if (member !== undefined) type.members.push(member)
      continue
    }
    if (child.type === 'property_declaration') {
      const member = propertyMember(child, file)
      if (member !== undefined) type.members.push(member)
      continue
    }
    if (child.type === 'secondary_constructor') {
      const params = parametersOf(child)
      const keyword = child.children.find((candidate) => candidate.type === 'constructor')
      type.members.push({
        kind: 'constructor',
        name: type.name,
        file,
        mods: modifiersOfNode(child),
        kdoc: kdocOf(child),
        range: rangeOf(child),
        nameRange: keyword === undefined ? rangeOf(child) : { start: pointOf(keyword.startPosition), end: pointOf(keyword.endPosition) },
        type: '',
        params,
        arity: params.length,
        varargs: params.some((parameter) => parameter.varargs),
        hasBody: true,
        typeParams: [],
        extension: false,
      })
      continue
    }
    if (child.type === 'enum_entry') {
      const member = enumEntryMember(child, file, type.fqn)
      if (member !== undefined) type.members.push(member)
    }
  }
}

/** 抽取一个类型声明。 */
function extractType(node, file, ownerFqn, packageName) {
  const name = typeNameOfNode(node)
  const prefix = ownerFqn !== '' ? ownerFqn : packageName
  const fqn = prefix === '' ? name : `${prefix}.${name}`
  const nameNode = typeNameNodeOf(node)
  const mods = modifiersOfNode(node)
  const type = {
    fqn,
    name,
    kind: typeKindOfNode(node),
    file,
    ownerFqn,
    isCompanion: node.type === 'companion_object',
    mods,
    isData: mods.includes('data'),
    typeParams: typeParamsOf(node),
    superTypes: superTypesOf(node),
    kdoc: kdocOf(node),
    range: rangeOf(node),
    nameRange: nameNode === undefined ? rangeOf(node) : rangeOf(nameNode),
    members: [],
    // 主构造器的全部参数：既用来判定 `User(x)` 的参数个数，也决定哪些是属性。
    constructorParams: classParametersOf(node),
  }
  // 主构造器里带 val/var 的是属性；data class 也依赖它们。
  for (const parameter of type.constructorParams) {
    if (!parameter.property) continue
    type.members.push({
      kind: 'property',
      name: parameter.name,
      file,
      mods: [],
      kdoc: '',
      range: parameter.range,
      nameRange: parameter.nameRange,
      type: parameter.type,
      mutable: parameter.mutable === true,
      params: [],
      arity: 0,
      hasBody: false,
      typeParams: [],
      extension: false,
      fromConstructor: true,
    })
  }
  const nested = []
  collectMembers(node, file, type, nested, packageName)
  return { type, nested }
}

/** 收集文件内全部标识符，用于「名称 → 文件」候选集。 */
function collectNames(root) {
  const names = new Set()
  const stack = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node.type === 'simple_identifier' || node.type === 'type_identifier') {
      if (node.text !== '') names.add(node.text)
    }
    for (const child of node.children) stack.push(child)
  }
  return [...names].sort()
}

/** package_header → 包名。 */
function packageOf(root) {
  const header = childOfType(root, 'package_header')
  if (header === undefined) return ''
  const identifier = childOfType(header, 'identifier')
  return identifier?.text.trim() ?? ''
}

/** import_header → `{ fqn, simple, alias?, wildcard }`。 */
export function parseImport(header) {
  const text = header.text.replace(/^\s*import\s+/, '').trim()
  if (text === '') return undefined
  let wildcard = false
  let body = text
  if (body.endsWith('.*')) {
    wildcard = true
    body = body.slice(0, -2)
  }
  let alias
  const aliasMatch = /\s+as\s+([A-Za-z_`][\w$]*)\s*$/.exec(body)
  if (aliasMatch !== null) {
    alias = aliasMatch[1]
    body = body.slice(0, aliasMatch.index)
  }
  const fqn = body.trim()
  if (fqn === '') return undefined
  const segments = fqn.split('.')
  const last = segments[segments.length - 1] ?? ''
  return {
    fqn,
    simple: alias ?? last,
    alias,
    wildcard,
  }
}

/** 从语法树抽取文件记录。 */
function extractRecordFromTree(root, filePath) {
  const packageName = packageOf(root)
  const imports = []
  for (const child of root.namedChildren) {
    if (child.type !== 'import_list') continue
    for (const header of child.namedChildren) {
      if (header.type !== 'import_header') continue
      const entry = parseImport(header)
      if (entry !== undefined) imports.push(entry)
    }
  }

  const types = []
  const functions = []
  const properties = []
  const pending = []
  for (const child of root.namedChildren) {
    if (TYPE_NODE_TYPES.has(child.type)) {
      pending.push(extractType(child, filePath, '', packageName))
      continue
    }
    if (child.type === 'function_declaration') {
      const member = functionMember(child, filePath)
      if (member !== undefined) functions.push(member)
      continue
    }
    if (child.type === 'property_declaration') {
      const member = propertyMember(child, filePath)
      if (member !== undefined) properties.push(member)
    }
  }
  while (pending.length > 0) {
    const current = pending.shift()
    types.push(current.type)
    for (const nested of current.nested) pending.push(nested)
  }

  return {
    path: filePath,
    package: packageName,
    imports,
    types,
    functions,
    properties,
    names: collectNames(root),
  }
}

/** 解析一段 Kotlin 源码，返回语法树。 */
export async function parseSource(text) {
  const instance = await parserInstance()
  return instance.parse(text)
}

/**
 * 抽取一个文件的记录。
 *
 * @param {string} text - 源码。
 * @param {string} filePath - 工作区相对 POSIX 路径。
 * @param {{ tree?: object }} [options] - 传入已解析的树可避免重复解析。
 */
export async function extractFile(text, filePath, options = {}) {
  const tree = options.tree ?? await parseSource(text)
  const record = extractRecordFromTree(tree.rootNode, filePath)
  if (options.tree === undefined) tree.delete()
  return record
}

/** 同步抽取；已预热的解析器可用。 */
export function extractFileSync(text, filePath) {
  const tree = parseSourceSync(text)
  try {
    return extractRecordFromTree(tree.rootNode, filePath)
  } finally {
    tree.delete()
  }
}

