/**
 * 光标处符号识别：把 LSP 位置变成 `{ kind, name, node, receiver, argCount }`。
 *
 * 只认「名字」所在的位置；落在标点、字面量或参数内部时返回 undefined。
 * Kotlin 的语法没有为调用/导航提供字段名，这里按子节点类型与父子关系判断：
 *   call_expression([callee, call_suffix])
 *   navigation_expression([receiver, navigation_suffix(simple_identifier)])
 */

import { nodeContains } from './context.mjs'
import { TYPE_NODE_TYPES, sameNode } from '../index/parse.mjs'

/** 向上找最近的指定类型祖先。 */
function hasAncestorOfType(node, types) {
  let current = node.parent
  while (current !== null) {
    if (types.has(current.type)) return current
    current = current.parent
  }
  return undefined
}

/** 名字是否是一个函数的声明名（它紧挨在 function_value_parameters 前面）。 */
function isFunctionName(node) {
  return node.parent?.type === 'function_declaration'
    && node.nextNamedSibling?.type === 'function_value_parameters'
}

/** 名字是否是属性声明的变量名。 */
function isPropertyName(node) {
  return node.parent?.type === 'variable_declaration'
    && node.parent.parent?.type === 'property_declaration'
}

/**
 * call_suffix 里的尾随 lambda 个数。
 *
 * `foo("a") { ... }` 在 tree-sitter-kotlin 里是两层 call_expression：内层
 * 只有 `("a")`，尾随 lambda 挂在外层的 call_suffix 上；`foo { ... }` 则
 * 直接挂在自己的 call_suffix 上。两层都要数，否则实参个数会少一个。
 */
function suffixLambdaCount(suffix) {
  if (suffix === undefined) return 0
  return suffix.namedChildren.filter((child) => child.type === 'annotated_lambda' || child.type === 'lambda_literal').length
}

/** call_suffix 里的实参个数：括号里的实参加上调用链外层的尾随 lambda。 */
export function argumentCountOf(callExpression) {
  if (callExpression === null || callExpression === undefined) return 0
  let count = 0
  let current = callExpression
  for (let depth = 0; depth < 8; depth += 1) {
    const suffix = current.namedChildren.find((child) => child.type === 'call_suffix')
    if (suffix !== undefined) {
      const valueArguments = suffix.namedChildren.find((child) => child.type === 'value_arguments')
      // 外层再带 `(...)` 是另一次 invoke 调用（比如 `foo()("a")`），不是当前
      // 函数的括号实参；只有只带尾随 lambda 的外层才属于同一次调用。
      if (depth > 0 && valueArguments !== undefined) break
      if (valueArguments !== undefined) {
        count += valueArguments.namedChildren.filter((child) => child.type === 'value_argument').length
      }
      count += suffixLambdaCount(suffix)
    }
    const parent = current.parent
    if (parent === null || parent === undefined || parent.type !== 'call_expression' || !sameNode(parent.namedChildren[0], current)) break
    current = parent
  }
  return count
}

/** `navigation_suffix` 的名字节点。 */
function navigationName(node) {
  if (node.type !== 'navigation_suffix') return undefined
  return node.namedChildren.find((child) => child.type === 'simple_identifier')
}

/**
 * 识别光标处符号。
 *
 * @param {import('./context.mjs').FileContext} context
 * @param {{ line: number, character: number }} position
 * @returns {object|undefined}
 */
export function symbolAt(context, position) {
  let node = context.nodeAt(position)
  if (node === null) return undefined
  // 单字符标识符右侧的 `(` / `.` 上：回看一格，找前面的名字。
  if (node.type !== 'simple_identifier' && node.type !== 'type_identifier') {
    const previous = context.nodeAt({
      line: position.line,
      character: Math.max(0, position.character - 1),
    })
    if (previous !== null && (previous.type === 'simple_identifier' || previous.type === 'type_identifier')) {
      node = previous
    }
  }
  if (node.type !== 'simple_identifier' && node.type !== 'type_identifier') return undefined
  const name = node.text
  if (name === '') return undefined

  const importNode = hasAncestorOfType(node, new Set(['import_header']))
  if (importNode !== undefined) {
    return { name, node, kind: 'import', importNode, isDeclaration: false }
  }
  if (hasAncestorOfType(node, new Set(['package_header'])) !== undefined) return undefined

  // ---- 声明 ----
  if (node.type === 'type_identifier'
    && TYPE_NODE_TYPES.has(node.parent?.type)
    && node.parent.namedChildren.some((child) => sameNode(child, node))) {
    return { name, node, kind: 'typeDeclaration', isDeclaration: true }
  }
  if (isFunctionName(node)) {
    return { name, node, kind: 'functionDeclaration', isDeclaration: true }
  }
  if (isPropertyName(node)) {
    return { name, node, kind: 'propertyDeclaration', isDeclaration: true }
  }
  if (node.parent?.type === 'class_parameter') {
    const isProperty = node.parent.namedChildren.some((child) => child.type === 'binding_pattern_kind')
    return {
      name,
      node,
      kind: isProperty ? 'propertyDeclaration' : 'parameterDeclaration',
      isDeclaration: true,
    }
  }
  if (node.parent?.type === 'parameter') {
    return { name, node, kind: 'parameterDeclaration', isDeclaration: true }
  }
  if (node.parent?.type === 'enum_entry' && sameNode(node.parent.namedChildren[0], node)) {
    return { name, node, kind: 'enumConstantDeclaration', isDeclaration: true }
  }

  // ---- 调用 / 属性访问 ----
  const parent = node.parent
  if (parent !== null) {
    if (parent.type === 'call_expression' && sameNode(parent.namedChildren[0], node)) {
      return {
        name,
        node,
        kind: 'methodCall',
        callNode: parent,
        receiver: undefined,
        argCount: argumentCountOf(parent),
        isDeclaration: false,
      }
    }
    if (parent.type === 'navigation_suffix') {
      const nav = parent.parent
      const suffixName = navigationName(parent)
      // tree-sitter-kotlin 把赋值左侧的属性写成 `directly_assignable_expression`
      // 而不是 `navigation_expression`；它同样是 `receiver.property` 的访问。
      const assignable = nav?.type === 'directly_assignable_expression'
      if (sameNode(suffixName, node) && (nav?.type === 'navigation_expression' || assignable)) {
        const receiver = nav.namedChildren[0]
        if (!assignable && nav.parent?.type === 'call_expression' && sameNode(nav.parent.namedChildren[0], nav)) {
          return {
            name,
            node,
            kind: 'methodCall',
            callNode: nav.parent,
            receiver,
            argCount: argumentCountOf(nav.parent),
            isDeclaration: false,
          }
        }
        return {
          name,
          node,
          kind: 'fieldAccess',
          accessNode: nav,
          receiver,
          isDeclaration: false,
        }
      }
    }
  }

  if (node.type === 'type_identifier') {
    return { name, node, kind: 'typeReference', isDeclaration: false }
  }

  return { name, node, kind: 'variable', isDeclaration: false }
}
