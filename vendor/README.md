# vendor/

## `tree-sitter-kotlin.wasm`

- 来源：`tree-sitter-wasms@0.1.13` 的 `out/tree-sitter-kotlin.wasm`
- 大小：4,052,705 字节
- SHA-256：`b5cb00c8d06ed0f10f1dbe497205b437809d7e87db1f638721a8cfb30e044449`
- 许可：`tree-sitter-wasms` 为 Unlicense（见 `tree-sitter-wasms.LICENSE`）；tree-sitter-kotlin 语法为 MIT（见 `tree-sitter-kotlin.LICENSE`）

### 为什么要 vendor 而不是依赖整个包

`tree-sitter-wasms` 解压后约 52 MB（包含全部语言）。服务器只需要 Kotlin 一个语法，
所以把 4 MB 的 wasm 提交进来，运行时不再依赖该包。

### 版本锁

`web-tree-sitter` **固定为 `0.25.0`**（与 dsh-lsp-java 相同）。该 wasm 的 ABI 是 14，
0.25 的 `Language.load(Uint8Array)` 可以正常加载。升级 `web-tree-sitter` 前必须重新
生成或替换 wasm，并跑 `npm test`。

`tree-sitter-kotlin` 的节点没有为大多数声明提供命名字段（例如 `function_declaration`
没有 `name` 字段），所以 `src/index/parse.mjs` 是按子节点类型与位置关系取值的；
升级语法版本时先跑 `node tools/ast-dump.mjs <file.kt>` 看一眼节点形状有没有变。
