/**
 * 打印一个 Kotlin 文件的 tree-sitter 语法树，方便核对语法的节点形状。
 *
 *   node tools/ast-dump.mjs path/to/File.kt
 */
import { readFile } from 'node:fs/promises'
import { ensureParser, parseSource } from '../src/index/parse.mjs'

const file = process.argv[2]
if (file === undefined) {
  console.error('usage: node tools/ast-dump.mjs <file.kt>')
  process.exit(2)
}
await ensureParser()
const text = await readFile(file, 'utf8')
const tree = await parseSource(text)
try {
  console.log(tree.rootNode.toString())
} finally {
  tree.delete()
}
