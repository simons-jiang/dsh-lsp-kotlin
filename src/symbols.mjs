/**
 * 文件大纲：把 Kotlin 树投影成目录符号。
 *
 * 两个用途：
 * 1. `textDocument/documentSymbol` 的标准实现；
 * 2. 以纯函数导出（`symbolsOfSource` / `flatSymbolsOfSource`），宿主回答
 *    「这个调用点属于哪个方法」时可以直接按文件解析，不必再起语言服务器。
 *
 * 形状与 `dsh-lsp-java` 对齐：`kind` 是字符串（class / interface / method / field …），
 * 位置是 0 基行 + UTF-16 列（web-tree-sitter 的列就是 UTF-16）。
 */

import { ensureParser, parseSourceSync, extractFileSync, pointOf } from './index/parse.mjs'
import { childOfType, childrenOfType, typeKindOfNode, typeNameOfNode, typeNameNodeOf, rangeOf } from './index/parse.mjs'

/** 记号种类 → LSP SymbolKind 的数值（仅作参考导出，与 Java 实现同形）。 */
const KIND_ID = {
  class: 5,
  interface: 11,
  enum: 10,
  annotation: 11,
  object: 19,
  method: 6,
  function: 12,
  constructor: 9,
  field: 8,
  enumEntry: 22,
  initializer: 12,
}

/** 取函数名：`function_value_parameters` 前面紧挨着的 simple_identifier。 */
function functionNameNodeOf(node) {
  const parameters = childOfType(node, 'function_value_parameters')
  if (parameters === undefined) return undefined
  const previous = parameters.previousNamedSibling
  return previous?.type === 'simple_identifier' ? previous : undefined
}

/** 形参类型列表；detail 里显示 `greet(String, Int)`。 */
function parameterTypesOf(node) {
  const parameters = childOfType(node, 'function_value_parameters')
  if (parameters === undefined) return []
  const types = []
  let varargs = false
  for (const child of parameters.namedChildren) {
    if (child.type === 'parameter_modifiers') {
      varargs = /vararg/.test(child.text)
      continue
    }
    if (child.type !== 'parameter' && child.type !== 'parameter_with_optional_type') continue
    const colon = child.children.findIndex((entry) => entry.type === ':')
    const type = colon < 0
      ? ''
      : child.children.slice(colon + 1).find((entry) => entry.isNamed)?.text.trim() ?? ''
    types.push(`${varargs ? 'vararg ' : ''}${type}`)
    varargs = false
  }
  return types
}

/** 属性名节点（variable_declaration 的第一个 simple_identifier）。 */
function propertyNameNodeOf(node) {
  const declaration = childOfType(node, 'variable_declaration')
  if (declaration === undefined) return undefined
  return declaration.namedChildren.find((child) => child.type === 'simple_identifier')
}

/** 属性类型。 */
function propertyTypeOf(node) {
  const declaration = childOfType(node, 'variable_declaration')
  if (declaration === undefined) return ''
  const colon = declaration.children.findIndex((child) => child.type === ':')
  if (colon < 0) return ''
  return declaration.children.slice(colon + 1).find((child) => child.isNamed)?.text.trim() ?? ''
}

function makeSymbol(node, kind, name, detail, selectionNode) {
  return {
    name,
    kind,
    detail,
    range: rangeOf(node),
    selectionRange: selectionNode === undefined ? rangeOf(node) : rangeOf(selectionNode),
    children: [],
  }
}

function functionSymbol(node, kind = 'method') {
  const nameNode = functionNameNodeOf(node)
  const name = nameNode?.text ?? ''
  return makeSymbol(node, kind, name, `${name}(${parameterTypesOf(node).join(', ')})`, nameNode)
}

/** 主构造器里带 val/var 的参数：既是构造参数，也是属性。 */
function constructorPropertySymbols(node) {
  const constructor = childOfType(node, 'primary_constructor')
  if (constructor === undefined) return []
  const symbols = []
  for (const parameter of constructor.namedChildren) {
    if (parameter.type !== 'class_parameter') continue
    if (childOfType(parameter, 'binding_pattern_kind') === undefined) continue
    const nameNode = parameter.namedChildren.find((child) => child.type === 'simple_identifier')
    if (nameNode === undefined) continue
    const colon = parameter.children.findIndex((child) => child.type === ':')
    const type = colon < 0 ? '' : parameter.children.slice(colon + 1).find((child) => child.isNamed)?.text.trim() ?? ''
    symbols.push(makeSymbol(parameter, 'field', nameNode.text, type, nameNode))
  }
  return symbols
}

function propertySymbol(node) {
  const nameNode = propertyNameNodeOf(node)
  const name = nameNode?.text ?? ''
  return makeSymbol(node, 'field', name, propertyTypeOf(node), nameNode)
}

function enumEntrySymbol(node) {
  const nameNode = node.namedChildren.find((child) => child.type === 'simple_identifier')
  return makeSymbol(node, 'enumEntry', nameNode?.text ?? '', '', nameNode)
}

/** 一个类体里的成员符号。 */
function memberSymbols(node) {
  const symbols = []
  const body = childOfType(node, 'class_body') ?? childOfType(node, 'enum_class_body')
  if (body === undefined) return symbols
  for (const child of body.namedChildren) {
    if (child.type === 'class_declaration' || child.type === 'object_declaration' || child.type === 'companion_object') {
      symbols.push(typeSymbol(child))
    } else if (child.type === 'function_declaration') {
      symbols.push(functionSymbol(child))
    } else if (child.type === 'property_declaration') {
      const symbol = propertySymbol(child)
      if (symbol.name !== '') symbols.push(symbol)
    } else if (child.type === 'secondary_constructor') {
      symbols.push(makeSymbol(child, 'constructor', typeNameOfNode(node), `constructor(${parameterTypesOf(child).join(', ')})`, undefined))
    } else if (child.type === 'enum_entry') {
      symbols.push(enumEntrySymbol(child))
    } else if (child.type === 'anonymous_initializer') {
      symbols.push(makeSymbol(child, 'initializer', 'init {}', '', undefined))
    }
  }
  symbols.sort((left, right) => left.range.start.line - right.range.start.line || left.range.start.character - right.range.start.character)
  return symbols
}

function typeSymbol(node) {
  const nameNode = typeNameNodeOf(node)
  const symbol = makeSymbol(node, typeKindOfNode(node), typeNameOfNode(node), '', nameNode ?? undefined)
  const constructorProperties = constructorPropertySymbols(node)
  symbol.children = [...constructorProperties, ...memberSymbols(node)]
  symbol.children.sort((left, right) => left.range.start.line - right.range.start.line || left.range.start.character - right.range.start.character)
  return symbol
}

/**
 * 源码 → 目录符号。
 *
 * @param {string} text - Kotlin 源码。
 * @returns {object[]} `DocumentSymbol[]` 形状。
 */
export function symbolsOfSource(text) {
  const tree = parseSourceSync(text)
  try {
    const symbols = []
    for (const child of tree.rootNode.namedChildren) {
      if (child.type === 'class_declaration' || child.type === 'object_declaration' || child.type === 'companion_object') {
        symbols.push(typeSymbol(child))
      } else if (child.type === 'function_declaration') {
        symbols.push(functionSymbol(child, 'function'))
      } else if (child.type === 'property_declaration') {
        const symbol = propertySymbol(child)
        if (symbol.name !== '') symbols.push(symbol)
      }
    }
    return symbols
  } finally {
    tree.delete()
  }
}

/**
 * 源码 → 扁平大纲，每个符号带父级限定名。
 *
 * @returns {{ name: string, kind: string, detail: string, parent: string,
 *   startLine: number, endLine: number, startCharacter: number, endCharacter: number,
 *   selectionLine: number, selectionCharacter: number }[]}
 */
export function flatSymbolsOfSource(text) {
  const flat = []
  const walk = (symbols, parent) => {
    for (const symbol of symbols) {
      const qualified = parent === '' ? symbol.name : `${parent}.${symbol.name}`
      flat.push({
        name: symbol.name,
        kind: symbol.kind,
        detail: symbol.detail,
        parent,
        startLine: symbol.range.start.line,
        endLine: symbol.range.end.line,
        startCharacter: symbol.range.start.character,
        endCharacter: symbol.range.end.character,
        selectionLine: symbol.selectionRange.start.line,
        selectionCharacter: symbol.selectionRange.start.character,
      })
      walk(symbol.children, qualified)
    }
  }
  walk(symbolsOfSource(text), '')
  return flat
}

/** 预热解析器（wasm 加载一次）。 */
export async function prepareSymbols() {
  await ensureParser()
}

/** 源码 → 目录符号（异步入口，自己预热解析器）。 */
export async function documentSymbols(text) {
  await ensureParser()
  return symbolsOfSource(text)
}

/** 源码 → 扁平大纲（异步入口，自己预热解析器）。 */
export async function flatSymbols(text) {
  await ensureParser()
  return flatSymbolsOfSource(text)
}

export { KIND_ID }
