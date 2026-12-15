/**
 * 悬停：Kotlin 签名 + owner FQN + KDoc。
 */

import { resolveTargets, localDeclarationAt, inferredTypeText, receiverTypeRef } from './resolve.mjs'

const MAX_HOVER_CHARS = 4000

/** 形参文本：`name: Type`。 */
function parameterText(parameter) {
  return `${parameter.name}: ${parameter.type === '' ? 'Any' : parameter.type}`
}

/** 方法/构造器/属性/枚举项的 Kotlin 签名。 */
function signatureOfMember(owner, member) {
  const mods = (member.mods ?? []).filter((mod) => mod !== 'annotation' && mod !== 'data').join(' ')
  const prefix = mods === '' ? '' : `${mods} `
  if (member.kind === 'function') {
    const params = (member.params ?? []).map(parameterText).join(', ')
    const receiver = member.extension === true && member.receiverType ? `${member.receiverType}.` : ''
    const returns = member.type === '' ? '' : `: ${member.type}`
    return `${prefix}fun ${receiver}${member.name}(${params})${returns}`.trim()
  }
  if (member.kind === 'constructor') {
    return `${prefix}constructor(${(member.params ?? []).map(parameterText).join(', ')})`.trim()
  }
  if (member.kind === 'enumEntry') return `${owner.name}.${member.name}`
  if (member.kind === 'property') {
    return `${member.mutable === true ? 'var' : 'val'} ${owner.name}.${member.name}: ${member.type === '' ? 'Any' : member.type}`
  }
  return `${prefix}${member.name}`
}

/** 顶层函数的签名。 */
function signatureOfFunction(fn) {
  const params = (fn.params ?? []).map(parameterText).join(', ')
  const receiver = fn.extension === true && fn.receiverType ? `${fn.receiverType}.` : ''
  const returns = fn.type === '' ? '' : `: ${fn.type}`
  return `fun ${receiver}${fn.name}(${params})${returns}`.trim()
}

/** 顶层属性的签名。 */
function signatureOfProperty(property) {
  return `${property.mutable === true ? 'var' : 'val'} ${property.name}: ${property.type === '' ? 'Any' : property.type}`
}

/** 类型的签名。 */
function typeSignature(type) {
  const mods = (type.mods ?? []).join(' ')
  const prefix = mods === '' ? '' : `${mods} `
  const keyword = type.kind === 'annotation' ? 'annotation class' : type.kind === 'enum' ? 'enum class' : type.kind
  const params = (type.typeParams ?? []).length === 0 ? '' : `<${type.typeParams.join(', ')}>`
  return `${prefix}${keyword} ${type.fqn}${params}`
}

/** 组装 Markdown。 */
function markdown(code, detail, kdoc) {
  const parts = [`\`\`\`kotlin\n${code}\n\`\`\``]
  if (detail !== '') parts.push(detail)
  if (kdoc !== '') parts.push(kdoc)
  const value = parts.join('\n\n')
  return value.length > MAX_HOVER_CHARS ? `${value.slice(0, MAX_HOVER_CHARS)}…` : value
}

/** 局部变量声明的类型文本。 */
function localTypeText(index, context, symbol, position) {
  const local = localDeclarationAt(context, symbol.node, symbol.name, position)
  if (local !== undefined) {
    if (local.typeText !== '') return local.typeText
    if (local.initNode !== undefined) {
      return receiverTypeRef(index, context, local.initNode, position)?.text ?? ''
    }
    return inferredTypeText(index, context, local.node, position)
  }
  const parent = symbol.node.parent
  if (parent?.type === 'parameter' || parent?.type === 'class_parameter') {
    const colon = parent.children.findIndex((child) => child.type === ':')
    if (colon >= 0) return parent.children.slice(colon + 1).find((child) => child.isNamed)?.text.trim() ?? ''
  }
  return ''
}

/**
 * 计算光标处的悬停内容。
 *
 * @returns {{ contents: { kind: 'markdown', value: string }, range: object }|undefined}
 */
export function hoverAt(index, context, symbol, position) {
  if (symbol === undefined) return undefined
  const targets = resolveTargets(index, context, symbol, position)
  const target = targets[0]
  if (target === undefined) return undefined

  let value
  if (target.kind === 'type') {
    value = markdown(typeSignature(target.type), target.type.fqn, target.type.kdoc ?? '')
  } else if (target.kind === 'member') {
    const owner = target.type
    const member = target.member
    value = markdown(
      signatureOfMember(owner, member),
      member.kind === 'enumEntry' ? owner.fqn : `${owner.fqn}#${member.name}`,
      member.kdoc ?? '',
    )
  } else if (target.kind === 'function') {
    const fn = target.fn
    value = markdown(signatureOfFunction(fn), 'top-level function', fn.kdoc ?? '')
  } else if (target.kind === 'property') {
    const property = target.property
    value = markdown(signatureOfProperty(property), 'top-level property', property.kdoc ?? '')
  } else {
    const typeText = localTypeText(index, context, symbol, position)
    value = markdown(`${typeText === '' ? 'Any' : typeText} ${symbol.name}`, '', '')
  }

  return {
    contents: { kind: 'markdown', value },
    range: {
      start: { line: symbol.node.startPosition.row, character: symbol.node.startPosition.column },
      end: { line: symbol.node.endPosition.row, character: symbol.node.endPosition.column },
    },
  }
}
