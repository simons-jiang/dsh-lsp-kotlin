/**
 * 定义解析：符号 → 声明位置。
 *
 * 精度优先：接收者类型解析不出来时不做全局同名猜测（除工作区里只有一个同名
 * 顶层函数/属性），让界面的文本兜底接手，而不是把用户带到无关文件。
 */

import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fromPosix } from '../paths.mjs'
import {
  TYPE_NODE_TYPES,
  childOfType,
  parseImport,
  rangeOf,
  sameNode,
  typeNameOfNode,
} from '../index/parse.mjs'
import {
  isSubtype,
  lightContext,
  resolveTypeName,
  simpleTypeName,
  subtypeClosure,
  supertypesOf,
  typeArguments,
} from './types.mjs'
import { argumentCountOf, symbolAt } from './symbol.mjs'

/** FQN → 第一个类型声明。 */
function typeDeclOf(index, fqn) {
  return (index.maps.typesByFqn.get(fqn) ?? [])[0]
}

/** 节点所在类型的声明。 */
export function enclosingTypeDecl(index, context, node) {
  const fqn = context.enclosingTypeFqn(node)
  if (fqn === '') return undefined
  return context.typeByFqn(fqn) ?? typeDeclOf(index, fqn)
}

/** 类型声明所在文件的轻量上下文。 */
function contextForType(index, type) {
  return lightContext(type?.record ?? index.maps.fileByPath.get(type?.file))
}

/** 顶层函数所在文件的轻量上下文。 */
function contextForFunction(index, context, fn) {
  if (fn.file === context.relPath) return context
  return lightContext(index.maps.fileByPath.get(fn.file))
}

/** 接收者/返回值类型引用：`{ text, context, isType }`。 */
function typeDeclForTypeRef(index, ref) {
  if (ref === undefined) return undefined
  return resolveTypeCandidates(index, ref.context, ref.text)[0]
}

/** 类型候选（只含工作区类型）。 */
export function resolveTypeCandidates(index, context, text) {
  return resolveTypeName(index, context, text).candidates
}

/** 一个成员是否匹配给定实参个数（默认参数与 vararg 按区间算）。 */
export function arityMatches(member, arity) {
  if (arity === undefined) return true
  const params = member.params ?? []
  const total = params.length
  if (member.varargs === true) return arity >= Math.max(0, total - 1)
  const required = params.filter((parameter) => parameter.hasDefault !== true).length
  return arity >= required && arity <= total
}

/** 在当前类型层级里找函数；先本层、再父类型、最后伴生对象。 */
export function findFunctions(index, typeDecl, name, arity) {
  const visited = new Set()
  function walk(current) {
    if (current === undefined || visited.has(current.fqn)) return []
    visited.add(current.fqn)
    const local = (current.members ?? [])
      .filter((member) => member.kind === 'function' && member.name === name && arityMatches(member, arity))
      .map((member) => ({ type: current, member }))
    if (local.length > 0) return local
    const results = []
    for (const parent of supertypesOf(index, current)) {
      const parentDecl = typeDeclOf(index, parent.fqn)
      if (parentDecl !== undefined) results.push(...walk(parentDecl))
    }
    if (results.length === 0) {
      const companion = index.maps.companionByOwner?.get(current.fqn)
      if (companion !== undefined) results.push(...walk(companion))
    }
    return results
  }
  return walk(typeDecl)
}

/** 在当前类型层级里找属性 / 枚举项。 */
export function findProperties(index, typeDecl, name) {
  const visited = new Set()
  function walk(current) {
    if (current === undefined || visited.has(current.fqn)) return []
    visited.add(current.fqn)
    const local = (current.members ?? [])
      .filter((member) => (member.kind === 'property' || member.kind === 'enumEntry') && member.name === name)
      .map((member) => ({ type: current, member }))
    if (local.length > 0) return local
    const results = []
    for (const parent of supertypesOf(index, current)) {
      const parentDecl = typeDeclOf(index, parent.fqn)
      if (parentDecl !== undefined) results.push(...walk(parentDecl))
    }
    if (results.length === 0) {
      const companion = index.maps.companionByOwner?.get(current.fqn)
      if (companion !== undefined) results.push(...walk(companion))
    }
    return results
  }
  return walk(typeDecl)
}

/** 一个属性节点（property_declaration）的显式类型。 */
function propertyTypeOfNode(propertyNode) {
  const declaration = childOfType(propertyNode, 'variable_declaration')
  if (declaration === undefined) return ''
  const colon = declaration.children.findIndex((child) => child.type === ':')
  if (colon < 0) return ''
  return declaration.children.slice(colon + 1).find((child) => child.isNamed)?.text.trim() ?? ''
}

/** 一个属性节点的初始化表达式（`=` 之后第一个命名子节点）。 */
function propertyInitOfNode(propertyNode) {
  const children = propertyNode.children
  const equal = children.findIndex((child) => child.type === '=')
  if (equal < 0) return undefined
  return children.slice(equal + 1).find((child) => child.isNamed)
}

/** 一个参数字面量/显式类型文本。 */
function parameterTypeOfNode(parameter) {
  const colon = parameter.children.findIndex((child) => child.type === ':')
  if (colon < 0) return ''
  return parameter.children.slice(colon + 1).find((child) => child.isNamed)?.text.trim() ?? ''
}

/** 位置比较：a 在 b 之前（或同一位置）。 */
function beforeOrAt(a, b) {
  return a.line < b.line || (a.line === b.line && a.character <= b.character)
}

/** 从节点向上找最近的函数/次构造器（局部声明的边界）。 */
function enclosingFunctionScope(node) {
  let current = node.parent
  while (current !== null) {
    if (current.type === 'function_declaration' || current.type === 'secondary_constructor') return current
    current = current.parent
  }
  return undefined
}

/** 最近的函数若是扩展函数，返回它的接收者类型文本。 */
function enclosingExtensionReceiverText(node) {
  let current = node
  while (current !== null) {
    if (current.type === 'function_declaration') {
      const parameters = childOfType(current, 'function_value_parameters')
      if (parameters === undefined) return ''
      const nameNode = parameters.previousNamedSibling
      if (nameNode === undefined || nameNode.type !== 'simple_identifier') return ''
      let receiver = ''
      for (const child of current.namedChildren) {
        if (sameNode(child, nameNode)) break
        if (child.type === 'user_type' || child.type === 'nullable_type') receiver = child.text.trim()
      }
      return receiver
    }
    if (current.type === 'class_declaration' || current.type === 'object_declaration' || current.type === 'companion_object') return ''
    current = current.parent
  }
  return ''
}

/** 在扩展函数的隐式接收者上找属性；供变量解析用。 */
function extensionReceiverProperty(index, context, node, name) {
  const receiverText = enclosingExtensionReceiverText(node)
  if (receiverText === '') return []
  const receiver = resolveTypeCandidates(index, context, receiverText)[0]
  if (receiver === undefined) return []
  return findProperties(index, receiver, name).map((entry) => ({ kind: 'member', type: entry.type, member: entry.member }))
}

/** 某个属性声明是不是 scope 内的局部变量（不是嵌套函数里的，也不是类字段）。 */
function enclosingLocalScopeOf(propertyDeclaration) {
  let current = propertyDeclaration.parent
  while (current !== null) {
    if (current.type === 'function_declaration' || current.type === 'secondary_constructor') return current
    if (current.type === 'class_declaration' || current.type === 'object_declaration' || current.type === 'companion_object') return undefined
    current = current.parent
  }
  return undefined
}

/**
 * 光标处最近的局部变量 / 参数声明。
 *
 * @returns {{ name: string, typeText: string, nameNode: object, node: object, initNode?: object }|undefined}
 */
export function localDeclarationAt(context, node, name, position) {
  const scope = enclosingFunctionScope(node)
  if (scope === undefined) return undefined
  let best

  // 函数形参
  const parameters = childOfType(scope, 'function_value_parameters')
  if (parameters !== undefined) {
    for (const child of parameters.namedChildren) {
      if (child.type !== 'parameter' && child.type !== 'parameter_with_optional_type') continue
      const nameNode = child.namedChildren.find((grandchild) => grandchild.type === 'simple_identifier')
      if (nameNode?.text !== name) continue
      // 参数总在函数体之前；类型由签名给出。
      return {
        name,
        typeText: parameterTypeOfNode(child),
        nameNode,
        node: child,
      }
    }
  }

  for (const property of scope.descendantsOfType('property_declaration')) {
    if (!sameNode(enclosingLocalScopeOf(property), scope)) continue
    const declaration = childOfType(property, 'variable_declaration')
    if (declaration === undefined) continue
    const nameNode = declaration.namedChildren.find((child) => child.type === 'simple_identifier')
    if (nameNode?.text !== name) continue
    const start = { line: nameNode.startPosition.row, character: nameNode.startPosition.column }
    if (!beforeOrAt(start, position)) continue
    if (best === undefined || (start.line > best.start.line || (start.line === best.start.line && start.character > best.start.character))) {
      best = {
        start,
        name,
        typeText: propertyTypeOfNode(property),
        nameNode,
        node: property,
        initNode: propertyInitOfNode(property),
      }
    }
  }
  return best
}

/** 局部变量/字段声明的类型；没写类型时从初始化表达式推断。 */
export function inferredTypeText(index, context, declarationNode, position, depth = 0) {
  if (depth > 16) return ''
  if (declarationNode.type === 'property_declaration') {
    const explicit = propertyTypeOfNode(declarationNode)
    if (explicit !== '') return explicit
    const init = propertyInitOfNode(declarationNode)
    if (init === undefined) return ''
    return receiverTypeRef(index, context, init, position, depth + 1)?.text ?? ''
  }
  if (declarationNode.type === 'parameter' || declarationNode.type === 'parameter_with_optional_type') {
    return parameterTypeOfNode(declarationNode)
  }
  return ''
}

/** 接收者类型文本 → 声明。 */
export function receiverDeclOf(index, receiverRef) {
  return typeDeclForTypeRef(index, receiverRef)
}

/** lambda 形参是元素本身的常用集合扩展。 */
const ELEMENT_IT_METHODS = new Set([
  'map', 'mapNotNull', 'filter', 'filterNot', 'forEach', 'onEach', 'find', 'findLast',
  'firstOrNull', 'lastOrNull', 'singleOrNull', 'any', 'all', 'none', 'count', 'sumOf',
  'maxByOrNull', 'minByOrNull', 'sortedBy', 'sortedByDescending', 'distinctBy', 'groupBy',
  'associateBy', 'associate', 'associateWith', 'flatMap', 'groupingBy', 'partition',
  'takeWhile', 'dropWhile', 'indexOfFirst', 'indexOfLast', 'filterNotNull',
])

/** 带下标的集合扩展：lambda 形参是 (index, element)。 */
const INDEXED_ELEMENT_METHODS = new Set([
  'mapIndexed', 'mapIndexedNotNull', 'forEachIndexed', 'filterIndexed', 'filterIndexedTo',
  'onEachIndexed', 'flatMapIndexed',
])

/** lambda 形参是接收者自身的作用域函数。 */
const RECEIVER_IT_METHODS = new Set(['let', 'also', 'takeIf', 'takeUnless'])

/** lambda 的 `this` 是接收者的作用域函数。 */
const RECEIVER_THIS_METHODS = new Set(['apply', 'run', 'with'])

/** 标准库集合类型的简单名。 */
const COLLECTION_TYPES = new Set([
  'List', 'MutableList', 'ArrayList', 'Collection', 'MutableCollection', 'Iterable',
  'Sequence', 'Array', 'Set', 'MutableSet', 'HashSet',
])

/** 已知的外部泛型容器成员；Kotlin LSP 不索引外部 jar，只补常用的几个。 */
function externalMemberType(receiverRef, memberName) {
  if (receiverRef?.isType === true) return undefined
  const text = receiverRef?.text ?? ''
  const base = simpleTypeName(text)
  const args = typeArguments(text)
  if ((base === 'Page' || base === 'IPage') && args.length === 1) {
    if (memberName === 'records') return { text: `List<${args[0]}>`, context: receiverRef.context, isType: false }
    if (memberName === 'total' || memberName === 'size' || memberName === 'current' || memberName === 'pages') {
      return { text: 'Long', context: receiverRef.context, isType: false }
    }
  }
  return undefined
}

/**
 * 一个 lambda 的调用信息：函数名、接收者表达式和显式形参名。
 *
 * 隐式 `it` 只在没有显式形参时有效；`apply` 等带 receiver 的 lambda 由
 * `this` 解析，`with(obj) { ... }` 的接收者是第一个实参。
 */
function lambdaCallInfo(lambda) {
  const paramsNode = lambda.namedChildren.find((child) => child.type === 'lambda_parameters')
  const params = paramsNode === undefined
    ? []
    : paramsNode.descendantsOfType('simple_identifier').map((node) => node.text)
  let up = lambda.parent
  if (up?.type === 'annotated_lambda') up = up.parent
  if (up?.type === 'call_suffix') up = up.parent
  if (up?.type !== 'call_expression') return undefined
  const callee = up.namedChildren[0]
  let name = ''
  let receiver
  if (callee?.type === 'simple_identifier') {
    name = callee.text
    if (name === 'with') {
      const suffix = up.namedChildren.find((child) => child.type === 'call_suffix')
      const valueArguments = suffix?.namedChildren.find((child) => child.type === 'value_arguments')
      const first = valueArguments?.namedChildren.find((child) => child.type === 'value_argument')
      receiver = first?.namedChildren[0]
    }
  } else if (callee?.type === 'navigation_expression') {
    const suffixes = callee.namedChildren.filter((child) => child.type === 'navigation_suffix')
    const last = suffixes[suffixes.length - 1]
    name = last?.namedChildren.find((child) => child.type === 'simple_identifier')?.text ?? ''
    receiver = callee.namedChildren[0]
  }
  if (name === '') return undefined
  return { name, receiver, params }
}

/** lambda 形参（含隐式 `it`）的类型：集合扩展取元素，作用域函数取接收者。 */
function lambdaParameterTypeRef(index, context, node, name, position, depth) {
  let current = node
  while (current !== null && current !== undefined) {
    if (current.type === 'lambda_literal') {
      const info = lambdaCallInfo(current)
      if (info !== undefined) {
        const implicit = info.params.length === 0 && name === 'it'
        const explicitIndex = info.params.indexOf(name)
        const recognized = ELEMENT_IT_METHODS.has(info.name)
          || INDEXED_ELEMENT_METHODS.has(info.name)
          || RECEIVER_IT_METHODS.has(info.name)
        if (recognized && (implicit || explicitIndex >= 0) && info.receiver !== undefined) {
          if (implicit && (INDEXED_ELEMENT_METHODS.has(info.name) || RECEIVER_THIS_METHODS.has(info.name))) {
            current = current.parent
            continue
          }
          const receiverRef = receiverTypeRef(index, context, info.receiver, position, depth + 1)
          if (receiverRef === undefined) return undefined
          if (RECEIVER_IT_METHODS.has(info.name)) {
            if (explicitIndex > 0) return undefined
            return { text: receiverRef.text, context: receiverRef.context, isType: false }
          }
          if (INDEXED_ELEMENT_METHODS.has(info.name)) {
            if (explicitIndex === 0) return { text: 'Int', context: receiverRef.context, isType: false }
            if (explicitIndex !== 1) return undefined
          } else if (!implicit && explicitIndex !== 0) {
            return undefined
          }
          const base = simpleTypeName(receiverRef.text)
          if (base === 'Map' || base === 'MutableMap' || base === 'HashMap') return undefined
          const args = typeArguments(receiverRef.text)
          if (args.length === 0) return undefined
          return { text: args[0], context: receiverRef.context, isType: false }
        }
      }
    }
    current = current.parent
  }
  return undefined
}

/** `this` 在 `apply` / `run` / `with` lambda 里指的是接收者，不是外层类。 */
function lambdaReceiverTypeRef(index, context, node, position, depth) {
  let current = node
  while (current !== null && current !== undefined) {
    if (current.type === 'lambda_literal') {
      const info = lambdaCallInfo(current)
      if (info !== undefined && RECEIVER_THIS_METHODS.has(info.name) && info.receiver !== undefined) {
        const receiverRef = receiverTypeRef(index, context, info.receiver, position, depth + 1)
        if (receiverRef === undefined) return undefined
        return { text: receiverRef.text, context: receiverRef.context, isType: false }
      }
    }
    current = current.parent
  }
  return undefined
}

/** 标准库集合扩展的返回类型（workplace 类自己的同名扩展优先）。 */
function collectionCallResultType(index, context, receiverExpr, name, position, depth) {
  const receiverRef = receiverTypeRef(index, context, receiverExpr, position, depth + 1)
  if (receiverRef === undefined) return undefined
  const base = simpleTypeName(receiverRef.text)
  const args = typeArguments(receiverRef.text)
  if (!COLLECTION_TYPES.has(base) || args.length === 0) return undefined
  const element = args[0]
  const result = (text) => ({ text, context: receiverRef.context, isType: false })
  if (name === 'groupBy') return result(`Map<Any?, List<${element}>>`)
  if (name === 'associateBy') return result(`Map<Any?, ${element}>`)
  if (name === 'toList') return result(`List<${element}>`)
  if (name === 'toMutableList') return result(`MutableList<${element}>`)
  if (name === 'toSet') return result(`Set<${element}>`)
  if (name === 'toMutableSet') return result(`MutableSet<${element}>`)
  if (['filter', 'filterNot', 'sortedBy', 'sortedByDescending', 'distinctBy', 'takeWhile', 'dropWhile', 'onEach', 'reversed', 'shuffled', 'take', 'drop', 'subList'].includes(name)) {
    return result(receiverRef.text)
  }
  return undefined
}

/**
 * 表达式 → 接收者类型引用；解析不出来返回 undefined。
 *
 * `isType` 表示这个引用是类/对象名，而不是某个实例。
 */
export function receiverTypeRef(index, context, expression, position, depth = 0) {
  if (expression === undefined || expression === null || depth > 16) return undefined
  switch (expression.type) {
    case 'simple_identifier': {
      const name = expression.text
      const here = { line: expression.startPosition.row, character: expression.startPosition.column }
      const local = localDeclarationAt(context, expression, name, here)
      if (local !== undefined) {
        let text = local.typeText
        if (text === '' && local.initNode !== undefined) {
          text = receiverTypeRef(index, context, local.initNode, position, depth + 1)?.text ?? ''
        }
        if (text === '') return undefined
        return { text, context, isType: false }
      }
      const lambdaParam = lambdaParameterTypeRef(index, context, expression, name, position, depth + 1)
      if (lambdaParam !== undefined) return lambdaParam
      const ownerFqn = context.enclosingTypeFqn(expression)
      const owner = ownerFqn === '' ? undefined : (context.typeByFqn(ownerFqn) ?? typeDeclOf(index, ownerFqn))
      if (owner !== undefined) {
        const properties = findProperties(index, owner, name)
        if (properties.length > 0) {
          const property = properties[0]
          if (property.member.kind === 'enumEntry') return { text: property.member.type || property.type.fqn, context, isType: false }
          if (property.member.type) return { text: property.member.type, context: contextForType(index, property.type), isType: false }
        }
      }
      const extensionText = enclosingExtensionReceiverText(expression)
      if (extensionText !== '') {
        const extensionReceiver = resolveTypeCandidates(index, context, extensionText)[0]
        if (extensionReceiver !== undefined) {
          const properties = findProperties(index, extensionReceiver, name)
          if (properties.length > 0) {
            const property = properties[0]
            if (property.member.kind === 'enumEntry') return { text: property.member.type || extensionReceiver.fqn, context, isType: false }
            if (property.member.type) return { text: property.member.type, context: contextForType(index, property.type), isType: false }
          }
        }
      }
      const topProperty = (context.record.properties ?? []).find((property) => property.name === name)
      if (topProperty !== undefined && topProperty.type !== '') return { text: topProperty.type, context, isType: false }
      const types = resolveTypeCandidates(index, context, name)
      if (types.length > 0) return { text: types[0].fqn, context, isType: true }
      return undefined
    }
    case 'this_expression': {
      const lambdaReceiver = lambdaReceiverTypeRef(index, context, expression, position, depth + 1)
      if (lambdaReceiver !== undefined) return lambdaReceiver
      const fqn = context.enclosingTypeFqn(expression)
      return fqn === '' ? undefined : { text: fqn, context, isType: true }
    }
    case 'super_expression': {
      const enclosing = enclosingTypeDecl(index, context, expression)
      if (enclosing === undefined) return undefined
      const parent = supertypesOf(index, enclosing)[0]
      return parent === undefined ? undefined : { text: parent.fqn, context, isType: true }
    }
    case 'navigation_expression': {
      const suffixes = expression.namedChildren.filter((child) => child.type === 'navigation_suffix')
      if (suffixes.length === 0) return undefined
      const last = suffixes[suffixes.length - 1]
      const memberName = last.namedChildren.find((child) => child.type === 'simple_identifier')?.text ?? ''
      if (memberName === '') return undefined
      const receiverExpr = expression.namedChildren[0]
      const receiverRef = receiverTypeRef(index, context, receiverExpr, position, depth + 1)
      if (receiverRef === undefined) return undefined
      const receiverDecl = typeDeclForTypeRef(index, receiverRef)
      if (receiverDecl === undefined) return externalMemberType(receiverRef, memberName)
      if (receiverRef.isType === true) {
        const nested = index.maps.typesByFqn.get(`${receiverDecl.fqn}.${memberName}`)?.[0]
        if (nested !== undefined) return { text: nested.fqn, context, isType: true }
        const companion = index.maps.companionByOwner?.get(receiverDecl.fqn)
        if (companion !== undefined) {
          const props = findProperties(index, companion, memberName)
          if (props.length > 0 && props[0].member.type) {
            return { text: props[0].member.type, context: contextForType(index, props[0].type), isType: false }
          }
        }
      }
      const properties = findProperties(index, receiverDecl, memberName)
      if (properties.length > 0) {
        const property = properties[0]
        if (property.member.kind === 'enumEntry') return { text: property.member.type || receiverDecl.fqn, context, isType: false }
        if (property.member.type) return { text: property.member.type, context: contextForType(index, property.type), isType: false }
      }
      const functions = findFunctions(index, receiverDecl, memberName, undefined)
      if (functions.length > 0 && functions[0].member.type) {
        return { text: functions[0].member.type, context: contextForType(index, functions[0].type), isType: false }
      }
      return undefined
    }
    case 'call_expression': {
      const callee = expression.namedChildren[0]
      if (callee === undefined) return undefined
      const argCount = argumentCountOf(expression)
      let name = ''
      let receiver
      if (callee.type === 'simple_identifier') {
        name = callee.text
      } else if (callee.type === 'navigation_expression') {
        const suffixes = callee.namedChildren.filter((child) => child.type === 'navigation_suffix')
        const last = suffixes[suffixes.length - 1]
        name = last?.namedChildren.find((child) => child.type === 'simple_identifier')?.text ?? ''
        receiver = callee.namedChildren[0]
      }
      if (name === '') return undefined
      const targets = resolveCallTargets(index, context, { name, receiver, argCount }, position, depth + 1)
      const first = targets[0]
      if (first === undefined) {
        if (receiver === undefined) return undefined
        return collectionCallResultType(index, context, receiver, name, position, depth + 1)
      }
      if (first.kind === 'type') return { text: first.type.fqn, context, isType: true }
      if (first.kind === 'member') {
        return first.member.type === '' ? undefined : { text: first.member.type, context: contextForType(index, first.type), isType: false }
      }
      if (first.kind === 'function') {
        return first.fn.type === '' ? undefined : { text: first.fn.type, context: contextForFunction(index, context, first.fn), isType: false }
      }
      return undefined
    }
    case 'as_expression': {
      const type = [...expression.namedChildren].reverse().find((child) => child.type === 'user_type' || child.type === 'nullable_type')
      return type === undefined ? undefined : { text: type.text, context }
    }
    case 'parenthesized_expression': {
      return receiverTypeRef(index, context, expression.namedChildren[0], position, depth + 1)
    }
    case 'indexing_expression': {
      const inner = receiverTypeRef(index, context, expression.namedChildren[0], position, depth + 1)
      if (inner === undefined) return undefined
      const base = inner.text.split('<')[0].trim()
      const args = typeArguments(inner.text)
      if (args.length === 0) return undefined
      const short = base.split('.').pop()
      if (short === 'Map' || short === 'MutableMap' || short === 'HashMap') {
        const second = args[1]
        if (second === undefined) return undefined
        return { text: second, context: inner.context, isType: false }
      }
      return { text: args[0], context: inner.context, isType: false }
    }
    case 'string_literal':
      return { text: 'String', context, isType: false }
    case 'integer_literal':
      return { text: 'Int', context, isType: false }
    case 'real_literal':
      return { text: 'Double', context, isType: false }
    case 'boolean_literal':
      return { text: 'Boolean', context, isType: false }
    case 'character_literal':
      return { text: 'Char', context, isType: false }
    default:
      return undefined
  }
}

/** 顶层函数候选（同文件 → 显式 import → 同包 → 通配 import → 全局唯一）。 */
function topLevelFunctionTargets(index, context, name, arity) {
  const result = []
  const seen = new Set()
  const add = (fn) => {
    if (fn === undefined || !arityMatches(fn, arity)) return
    const key = `${fn.file}|${fn.nameRange.start.line}|${fn.nameRange.start.character}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({ kind: 'function', fn })
  }
  for (const fn of context.record.functions ?? []) if (fn.name === name) add(fn)
  for (const entry of context.imports ?? []) {
    if (entry.wildcard || entry.simple !== name) continue
    const dot = entry.fqn.lastIndexOf('.')
    const pkg = dot < 0 ? '' : entry.fqn.slice(0, dot)
    const fnName = dot < 0 ? entry.fqn : entry.fqn.slice(dot + 1)
    for (const record of index.maps.recordsByPackage.get(pkg) ?? []) {
      for (const fn of record.functions ?? []) if (fn.name === fnName) add(fn)
    }
  }
  for (const record of index.maps.recordsByPackage.get(context.package) ?? []) {
    for (const fn of record.functions ?? []) if (fn.name === name) add(fn)
  }
  for (const entry of context.imports ?? []) {
    if (!entry.wildcard) continue
    for (const record of index.maps.recordsByPackage.get(entry.fqn) ?? []) {
      for (const fn of record.functions ?? []) if (fn.name === name) add(fn)
    }
  }
  if (result.length === 0) {
    const global = (index.maps.topFunctionsByName.get(name) ?? []).filter((fn) => arityMatches(fn, arity))
    if (global.length === 1) add(global[0])
  }
  return result
}

/** 顶层属性候选。 */
function topLevelPropertyTargets(index, context, name) {
  const result = []
  const seen = new Set()
  const add = (property) => {
    if (property === undefined) return
    const key = `${property.file}|${property.nameRange.start.line}|${property.nameRange.start.character}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({ kind: 'property', property })
  }
  for (const property of context.record.properties ?? []) if (property.name === name) add(property)
  for (const entry of context.imports ?? []) {
    if (entry.wildcard || entry.simple !== name) continue
    const dot = entry.fqn.lastIndexOf('.')
    const pkg = dot < 0 ? '' : entry.fqn.slice(0, dot)
    const propertyName = dot < 0 ? entry.fqn : entry.fqn.slice(dot + 1)
    for (const record of index.maps.recordsByPackage.get(pkg) ?? []) {
      for (const property of record.properties ?? []) if (property.name === propertyName) add(property)
    }
  }
  for (const record of index.maps.recordsByPackage.get(context.package) ?? []) {
    for (const property of record.properties ?? []) if (property.name === name) add(property)
  }
  for (const entry of context.imports ?? []) {
    if (!entry.wildcard) continue
    for (const record of index.maps.recordsByPackage.get(entry.fqn) ?? []) {
      for (const property of record.properties ?? []) if (property.name === name) add(property)
    }
  }
  if (result.length === 0) {
    const global = index.maps.topPropertiesByName.get(name) ?? []
    if (global.length === 1) add(global[0])
  }
  return result
}

/** 扩展函数：顶层函数里 receiverType 匹配的候选。 */
function extensionFunctionTargets(index, receiverRef, name, arity) {
  const receiverDecl = typeDeclForTypeRef(index, receiverRef)
  if (receiverDecl === undefined) return []
  const result = []
  const seen = new Set()
  const consider = (fn, context) => {
    if (fn?.extension !== true || fn.name !== name || !arityMatches(fn, arity)) return
    const fnContext = context ?? lightContext(index.maps.fileByPath.get(fn.file))
    const receiverType = resolveTypeCandidates(index, fnContext, fn.receiverType)[0]
    if (receiverType === undefined) return
    if (receiverDecl.fqn !== receiverType.fqn && !isSubtype(index, receiverDecl.fqn, receiverType.fqn)) return
    const key = `${fn.file}|${fn.nameRange.start.line}|${fn.nameRange.start.character}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({ kind: 'function', fn })
  }
  for (const fn of index.maps.topFunctionsByName.get(name) ?? []) consider(fn)
  for (const fn of receiverRef.context?.record?.functions ?? []) consider(fn, receiverRef.context)
  return result
}

/**
 * 一次调用的候选目标：成员函数、顶层函数、扩展函数、构造器（类型）。
 *
 * @returns target 数组，与 resolveTargets 同一形状。
 */
export function resolveCallTargets(index, context, symbol, position, depth = 0) {
  if (depth > 16) return []
  const name = symbol.name
  const arity = symbol.argCount

  if (symbol.receiver !== undefined) {
    const receiverRef = receiverTypeRef(index, context, symbol.receiver, position, depth + 1)
    if (receiverRef?.isType === true) {
      // 嵌套类构造器：`Outer.Inner()` 的接收者是 Outer 类型，不是它的成员函数。
      const nested = resolveTypeCandidates(index, context, `${receiverRef.text}.${name}`)
      if (nested.length > 0) return nested.map((type) => ({ kind: 'type', type, constructor: true }))
    }
    const receiverDecl = receiverRef === undefined ? undefined : typeDeclForTypeRef(index, receiverRef)
    if (receiverDecl !== undefined) {
      const members = findFunctions(index, receiverDecl, name, arity)
      if (members.length > 0) return members.map((entry) => ({ kind: 'member', type: entry.type, member: entry.member }))
      const extensions = extensionFunctionTargets(index, receiverRef, name, arity)
      if (extensions.length > 0) return extensions
    }
    return []
  }

  const anchorNode = symbol.node ?? context.nodeAt(position)
  const ownerFqn = context.enclosingTypeFqn(anchorNode)
  const owner = ownerFqn === '' ? undefined : (context.typeByFqn(ownerFqn) ?? typeDeclOf(index, ownerFqn))
  if (owner !== undefined) {
    const members = findFunctions(index, owner, name, arity)
    if (members.length > 0) return members.map((entry) => ({ kind: 'member', type: entry.type, member: entry.member }))
  }
  const extensionText = enclosingExtensionReceiverText(anchorNode)
  if (extensionText !== '') {
    const extensionReceiver = resolveTypeCandidates(index, context, extensionText)[0]
    if (extensionReceiver !== undefined) {
      const members = findFunctions(index, extensionReceiver, name, arity)
      if (members.length > 0) return members.map((entry) => ({ kind: 'member', type: entry.type, member: entry.member }))
    }
  }

  const top = topLevelFunctionTargets(index, context, name, arity)
  if (top.length > 0) return top

  // 构造器调用：类名本身就是一个「函数名」。
  const types = resolveTypeCandidates(index, context, name)
  if (types.length > 0) return types.map((type) => ({ kind: 'type', type, constructor: true }))
  return []
}

/** import 文本 → 目标。 */
function resolveImportTargets(index, context, symbol) {
  const entry = parseImport(symbol.importNode)
  if (entry === undefined || entry.wildcard === true) return []
  const types = resolveTypeCandidates(index, context, entry.fqn)
  if (types.length > 0) return types.map((type) => ({ kind: 'type', type }))
  const dot = entry.fqn.lastIndexOf('.')
  const pkg = dot < 0 ? '' : entry.fqn.slice(0, dot)
  const simple = dot < 0 ? entry.fqn : entry.fqn.slice(dot + 1)
  const targets = []
  for (const record of index.maps.recordsByPackage.get(pkg) ?? []) {
    for (const fn of record.functions ?? []) if (fn.name === simple) targets.push({ kind: 'function', fn })
    for (const property of record.properties ?? []) if (property.name === simple) targets.push({ kind: 'property', property })
  }
  return targets
}

/** 声明范围 → 位置。 */
function locationOf(context, file, range) {
  const absolute = isAbsolute(file) ? file : fromPosix(context.rootPath, file)
  return { uri: pathToFileURL(absolute).href, range }
}

function rangeOfNode(node) {
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column },
    end: { line: node.endPosition.row, character: node.endPosition.column },
  }
}

/** 去重并按文件/行排序。 */
function dedupeLocations(locations) {
  const seen = new Set()
  const result = []
  for (const location of locations) {
    const key = `${location.uri}|${location.range.start.line}|${location.range.start.character}|${location.range.end.line}|${location.range.end.character}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(location)
  }
  result.sort((left, right) => (
    left.uri === right.uri
      ? left.range.start.line - right.range.start.line || left.range.start.character - right.range.start.character
      : left.uri.localeCompare(right.uri)
  ))
  return result
}

/** 当前文件记录里按名字与起始位置找成员声明。 */
function memberTargetAt(context, typeFqn, name, node) {
  const type = context.typeByFqn(typeFqn)
  if (type === undefined) return undefined
  const member = (type.members ?? []).find((entry) => (
    entry.name === name
    && entry.nameRange.start.line === node.startPosition.row
    && entry.nameRange.start.character === node.startPosition.column
  ))
  return member === undefined ? undefined : { kind: 'member', type, member }
}

/** 当前文件里按名字与位置找顶层函数。 */
function topFunctionTargetAt(context, name, node) {
  const fn = (context.record.functions ?? []).find((entry) => (
    entry.name === name
    && entry.nameRange.start.line === node.startPosition.row
    && entry.nameRange.start.character === node.startPosition.column
  ))
  return fn === undefined ? undefined : { kind: 'function', fn }
}

/**
 * 光标处符号 → 声明目标。
 *
 * target: `{ kind: 'type', type }` | `{ kind: 'member', type, member }`
 *       | `{ kind: 'function', fn }` | `{ kind: 'property', property }`
 *       | `{ kind: 'local', context, node }`
 */
export function resolveTargets(index, context, symbol, position) {
  if (symbol === undefined) return []
  switch (symbol.kind) {
    case 'typeDeclaration': {
      const fqn = context.enclosingTypeFqn(symbol.node)
      const type = context.typeByFqn(fqn) ?? typeDeclOf(index, fqn)
      return type === undefined ? [{ kind: 'node', context, node: symbol.node }] : [{ kind: 'type', type }]
    }
    case 'typeReference':
      return resolveTypeCandidates(index, context, symbol.name).map((type) => ({ kind: 'type', type }))
    case 'functionDeclaration': {
      const ownerFqn = context.enclosingTypeFqn(symbol.node)
      if (ownerFqn !== '') {
        const found = memberTargetAt(context, ownerFqn, symbol.name, symbol.node)
        if (found !== undefined) return [found]
      }
      const fn = topFunctionTargetAt(context, symbol.name, symbol.node)
      return fn === undefined ? [] : [fn]
    }
    case 'propertyDeclaration': {
      const ownerFqn = context.enclosingTypeFqn(symbol.node)
      if (ownerFqn !== '') {
        const found = memberTargetAt(context, ownerFqn, symbol.name, symbol.node)
        if (found !== undefined) return [found]
        const owner = context.typeByFqn(ownerFqn) ?? typeDeclOf(index, ownerFqn)
        if (owner !== undefined) {
          const property = (owner.members ?? []).find((member) => (
            member.name === symbol.name
            && member.nameRange.start.line === symbol.node.startPosition.row
            && member.nameRange.start.character === symbol.node.startPosition.column
          ))
          if (property !== undefined) return [{ kind: 'member', type: owner, member: property }]
        }
      }
      const top = (context.record.properties ?? []).find((entry) => (
        entry.name === symbol.name
        && entry.nameRange.start.line === symbol.node.startPosition.row
        && entry.nameRange.start.character === symbol.node.startPosition.column
      ))
      if (top !== undefined) return [{ kind: 'property', property: top }]
      return [{ kind: 'local', context, node: symbol.node }]
    }
    case 'parameterDeclaration':
    case 'localDeclaration':
      return [{ kind: 'local', context, node: symbol.node }]
    case 'enumConstantDeclaration': {
      const owner = enclosingTypeDecl(index, context, symbol.node)
      if (owner === undefined) return []
      const member = (owner.members ?? []).find((entry) => (
        entry.kind === 'enumEntry'
        && entry.name === symbol.name
        && entry.nameRange.start.line === symbol.node.startPosition.row
        && entry.nameRange.start.character === symbol.node.startPosition.column
      ))
      return member === undefined ? [] : [{ kind: 'member', type: owner, member }]
    }
    case 'import':
      return resolveImportTargets(index, context, symbol)
    case 'methodCall':
      return resolveCallTargets(index, context, symbol, position)
    case 'fieldAccess': {
      const receiverRef = receiverTypeRef(index, context, symbol.receiver, position)
      const receiverDecl = receiverRef === undefined ? undefined : typeDeclForTypeRef(index, receiverRef)
      if (receiverDecl === undefined) return []
      const properties = findProperties(index, receiverDecl, symbol.name)
      if (properties.length > 0) return properties.map((entry) => ({ kind: 'member', type: entry.type, member: entry.member }))
      const nested = index.maps.typesByFqn.get(`${receiverDecl.fqn}.${symbol.name}`)?.[0]
      if (nested !== undefined) return [{ kind: 'type', type: nested }]
      const functions = findFunctions(index, receiverDecl, symbol.name, undefined)
      if (functions.length > 0) return functions.map((entry) => ({ kind: 'member', type: entry.type, member: entry.member }))
      return []
    }
    case 'variable': {
      const local = localDeclarationAt(context, symbol.node, symbol.name, position)
      if (local !== undefined) return [{ kind: 'local', context, node: local.nameNode ?? local.node }]
      const ownerFqn = context.enclosingTypeFqn(symbol.node)
      if (ownerFqn !== '') {
        const owner = context.typeByFqn(ownerFqn) ?? typeDeclOf(index, ownerFqn)
        if (owner !== undefined) {
          const properties = findProperties(index, owner, symbol.name)
          if (properties.length > 0) return properties.map((entry) => ({ kind: 'member', type: entry.type, member: entry.member }))
        }
      }
      const extensionProperties = extensionReceiverProperty(index, context, symbol.node, symbol.name)
      if (extensionProperties.length > 0) return extensionProperties
      const topProperties = topLevelPropertyTargets(index, context, symbol.name)
      if (topProperties.length > 0) return topProperties
      const types = resolveTypeCandidates(index, context, symbol.name)
      if (types.length > 0) return types.map((type) => ({ kind: 'type', type }))
      return []
    }
    default:
      return []
  }
}

/** 目标 → 位置。 */
function targetLocation(context, target) {
  if (target.kind === 'type') return locationOf(context, target.type.file, target.type.nameRange)
  if (target.kind === 'member') return locationOf(context, target.type.file, target.member.nameRange)
  if (target.kind === 'function') return locationOf(context, target.fn.file, target.fn.nameRange)
  if (target.kind === 'property') return locationOf(context, target.property.file, target.property.nameRange)
  const targetContext = target.context ?? context
  return locationOf(targetContext, targetContext.relPath, rangeOfNode(target.node))
}

/** 解析定义（目标 → 位置）。 */
export function resolveDefinition(index, context, symbol, position) {
  const locations = resolveTargets(index, context, symbol, position).map((target) => targetLocation(context, target))
  return dedupeLocations(locations)
}

/** 两个范围是否相同。 */
function sameRange(left, right) {
  return left.start.line === right.start.line
    && left.start.character === right.start.character
    && left.end.line === right.end.line
    && left.end.character === right.end.character
}

/** 两个目标是否是同一个声明（方法含 override 契约）。 */
function sameTarget(index, left, right) {
  if (left === undefined || right === undefined || left.kind !== right.kind) return false
  if (left.kind === 'type') return left.type.fqn === right.type.fqn
  if (left.kind === 'member') {
    if (left.type.fqn === right.type.fqn && sameRange(left.member.nameRange, right.member.nameRange)) return true
    if (left.member.kind === 'function' && right.member.kind === 'function'
      && left.member.name === right.member.name && left.member.arity === right.member.arity) {
      return isSubtype(index, left.type.fqn, right.type.fqn) || isSubtype(index, right.type.fqn, left.type.fqn)
    }
    return false
  }
  if (left.kind === 'function') {
    return left.fn.file === right.fn.file && sameRange(left.fn.nameRange, right.fn.nameRange)
  }
  if (left.kind === 'property') {
    return left.property.file === right.property.file && sameRange(left.property.nameRange, right.property.nameRange)
  }
  const leftContext = left.context?.relPath
  const rightContext = right.context?.relPath
  return leftContext === rightContext && sameRange(rangeOfNode(left.node), rangeOfNode(right.node))
}

/**
 * 引用查询。
 *
 * 恒包含声明；按标识符名缩小候选文件，再对每个候选出现位置做一次真实解析，
 * 只收「解析回同一目标」的位置。5s 预算内尽量查完，结果上限 maxResults。
 */
export async function resolveReferences(index, context, symbol, position, store, options = {}) {
  const targets = resolveTargets(index, context, symbol, position)
  if (targets.length === 0) return []
  const maxResults = options.maxResults ?? 1000
  const deadline = Date.now() + (options.timeoutMs ?? 5000)
  const locations = []
  const seen = new Set()
  const add = (location) => {
    if (locations.length >= maxResults) return false
    const key = `${location.uri}|${location.range.start.line}|${location.range.start.character}|${location.range.end.line}|${location.range.end.character}`
    if (seen.has(key)) return true
    seen.add(key)
    locations.push(location)
    return true
  }

  for (const target of targets) add(targetLocation(context, target))

  const names = new Set()
  for (const target of targets) {
    if (target.kind === 'type') names.add(target.type.name)
    else if (target.kind === 'member') names.add(target.member.name)
    else if (target.kind === 'function') names.add(target.fn.name)
    else if (target.kind === 'property') names.add(target.property.name)
    else if (target.node?.text) names.add(target.node.text)
  }

  // import 别名：`import a.b.Order as PurchaseOrder` 在别的文件里用的是 PurchaseOrder，
  // 也得算进候选名字，否则会漏掉带别名的类型引用。
  for (const target of targets) {
    let importedFqn = ''
    if (target.kind === 'type') importedFqn = target.type.fqn
    else if (target.kind === 'function') importedFqn = `${index.maps.fileByPath.get(target.fn.file)?.package ?? ''}.${target.fn.name}`.replace(/^\./, '')
    else if (target.kind === 'property') importedFqn = `${index.maps.fileByPath.get(target.property.file)?.package ?? ''}.${target.property.name}`.replace(/^\./, '')
    if (importedFqn === '') continue
    for (const record of Object.values(index.files ?? {})) {
      for (const entry of record.imports ?? []) {
        if (entry.alias !== undefined && entry.fqn === importedFqn) names.add(entry.alias)
      }
    }
  }

  let candidates = new Set()
  let localOnly = true
  for (const target of targets) {
    if (target.kind === 'local' || target.kind === 'node') continue
    localOnly = false
  }
  if (localOnly) candidates.add(context.relPath)
  else {
    for (const name of names) {
      for (const path of index.maps.filesByName.get(name) ?? []) candidates.add(path)
    }
    candidates.add(context.relPath)
  }

  for (const relativePath of [...candidates].sort()) {
    if (Date.now() > deadline || locations.length >= maxResults) break
    const fileContext = relativePath === context.relPath ? context : await store.get(relativePath)
    if (fileContext === undefined) continue
    for (const node of fileContext.tree.rootNode.descendantsOfType(['simple_identifier', 'type_identifier'])) {
      if (!names.has(node.text)) continue
      const nodePosition = { line: node.startPosition.row, character: node.startPosition.column }
      const occurrence = symbolAt(fileContext, nodePosition)
      if (occurrence === undefined) continue
      const occurrenceTargets = resolveTargets(index, fileContext, occurrence, nodePosition)
      if (!occurrenceTargets.some((candidate) => targets.some((target) => sameTarget(index, candidate, target)))) continue
      if (!add(locationOf(fileContext, fileContext.relPath, rangeOfNode(node)))) break
    }
  }
  return dedupeLocations(locations)
}

/** 在子类型闭包里找 override 函数。 */
function overridingFunctions(index, ownerType, member) {
  const found = []
  for (const fqn of subtypeClosure(index, ownerType.fqn)) {
    if (fqn === ownerType.fqn) continue
    const type = typeDeclOf(index, fqn)
    if (type === undefined) continue
    const override = (type.members ?? []).find((candidate) => (
      candidate.kind === 'function'
      && candidate.name === member.name
      && candidate.arity === member.arity
    ))
    if (override !== undefined) found.push({ type, member: override })
  }
  return found
}

/** 类型的所有实现（具体子类型；没有具体子类型时退回子接口）。 */
function implementingTypes(index, typeDecl) {
  const concrete = []
  const interfaces = []
  for (const fqn of subtypeClosure(index, typeDecl.fqn)) {
    const type = typeDeclOf(index, fqn)
    if (type === undefined) continue
    if (type.kind === 'interface' || type.kind === 'annotation') interfaces.push(type)
    else concrete.push(type)
  }
  return concrete.length > 0 ? concrete : interfaces
}

/** 实现查询：接口/类 → 子类型；接口方法 → override。 */
export function resolveImplementation(index, context, symbol, position) {
  if (symbol === undefined) return []
  const locations = []
  if (symbol.kind === 'typeDeclaration' || symbol.kind === 'typeReference') {
    for (const type of resolveTypeCandidates(index, context, symbol.name)) {
      for (const implementation of implementingTypes(index, type)) {
        locations.push(locationOf(context, implementation.file, implementation.nameRange))
      }
    }
    return dedupeLocations(locations)
  }

  const entries = []
  if (symbol.kind === 'functionDeclaration') {
    const ownerFqn = context.enclosingTypeFqn(symbol.node)
    const owner = ownerFqn === '' ? undefined : (context.typeByFqn(ownerFqn) ?? typeDeclOf(index, ownerFqn))
    if (owner !== undefined) {
      const member = (owner.members ?? []).find((candidate) => (
        candidate.kind === 'function'
        && candidate.name === symbol.name
        && candidate.nameRange.start.line === symbol.node.startPosition.row
        && candidate.nameRange.start.character === symbol.node.startPosition.column
      ))
      if (member !== undefined) entries.push({ type: owner, member })
    }
  } else if (symbol.kind === 'methodCall') {
    const targets = resolveCallTargets(index, context, symbol, position)
    for (const target of targets) {
      if (target.kind === 'member' && target.member.kind === 'function') entries.push(target)
      else if (target.kind === 'function' && target.fn.receiverType) {
        // 扩展函数没有 override 关系。
      }
    }
  }

  for (const entry of entries) {
    for (const implementation of overridingFunctions(index, entry.type, entry.member)) {
      locations.push(locationOf(context, implementation.type.file, implementation.member.nameRange))
    }
  }
  return dedupeLocations(locations)
}

export {
  typeDeclOf,
  typeDeclForTypeRef,
  contextForType,
  contextForFunction,
}
