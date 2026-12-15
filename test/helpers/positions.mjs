/** 按标识符边界找 token；`greet` 不能命中 `greeter` 的前缀。 */
function tokenIndex(text, token, from = 0) {
  let index = text.indexOf(token, from)
  while (index >= 0) {
    const before = index === 0 ? '' : text[index - 1]
    const after = text[index + token.length] ?? ''
    if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) return index
    index = text.indexOf(token, index + 1)
  }
  return -1
}

/**
 * 测试里定位一个名字：先找到包含 snippet 的行。若 snippet 里含 token，就用
 * snippet 里的相对位置；否则从 snippet 之后找 token。位置取 +1（名字中间），
 * 模拟编辑器里点在标识符上的真实位置。
 */
export function positionOf(text, lineSnippet, token) {
  const lines = text.split('\n')
  const line = lines.findIndex((entry) => entry.includes(lineSnippet))
  if (line < 0) throw new Error(`line snippet not found: ${lineSnippet}`)
  const value = lines[line]
  const base = value.indexOf(lineSnippet)
  let at = tokenIndex(lineSnippet, token)
  if (at < 0) {
    const after = tokenIndex(value, token, base + lineSnippet.length)
    if (after < 0) throw new Error(`token not found: ${token} after ${lineSnippet} in ${value}`)
    at = after
  } else {
    at += base
  }
  return { line, character: at + 1 }
}
