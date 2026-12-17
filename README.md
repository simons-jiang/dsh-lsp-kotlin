# dsh-lsp-kotlin

面向 AI 环境的**只读 Kotlin 语言服务器**：实现 DSH `ctx.lsp` 需要的四个语义操作——
定义、引用、实现、悬停——外加一个文件大纲（`textDocument/documentSymbol`）。
用 tree-sitter-kotlin 建索引，索引全部放在工作区之外。

它不是编译器/IDE 的替代品：没有补全、诊断、重命名、格式化、code action、语义高亮。
目标与 `dsh-lsp-java` 相同——把「AI 和代码工作区真正需要的语义导航」做小、
做快、做便宜，不需要下载 IDE、不需要 JDK、没有账号与过期时间。

## 与 `dsh-lsp-java` 的关系

同一个模式、同一套 DSH 接口：

| | dsh-lsp-java | dsh-lsp-kotlin |
|---|---|---|
| LSP 入口 | `node bin/dsh-lsp-java.mjs --stdio` | `node bin/dsh-lsp-kotlin.mjs --stdio` |
| 解析 | tree-sitter-java（WASM） | tree-sitter-kotlin（WASM） |
| 操作 | definition / references / implementation / hover / documentSymbol | 同左 |
| 索引 | `<DSH_HOME>/lsp-data/dsh-lsp-java/<workspaceId>/` | `<DSH_HOME>/lsp-data/dsh-lsp-kotlin/<workspaceId>/` |
| 纯函数导出 | `dsh-lsp-java/symbols` | `dsh-lsp-kotlin/symbols` |

和 Java 版不同，Kotlin 版**不查 Maven sources jar**：只索引工作区内的 `.kt` / `.kts`
文件，不解析依赖 jar/stdlib 里的声明。理由是 Kotlin 的 stdlib 与外部依赖通常由
Gradle/Maven 管理，语法层无法可靠还原泛型与接口，硬猜只会把用户带到无关文件。

## 支持的操作

| 操作 | LSP 方法 | 说明 |
|---|---|---|
| `goToDefinition` | `textDocument/definition` | 类型、函数、构造器、属性、枚举项、局部变量、参数、import |
| `findReferences` | `textDocument/references` | 恒含声明；方法与 override 按契约合并；import 别名也计入 |
| `goToImplementation` | `textDocument/implementation` | 接口/类 → 工作区子类型；接口方法 → 各类型里的 override |
| `hover` | `textDocument/hover` | Kotlin 签名 + owner FQN + KDoc |
| 文件大纲 | `textDocument/documentSymbol` | 类型/方法/顶层函数/属性/枚举项/构造器/companion |

支持的语言构造（v0.0.1）：

- `class` / `interface` / `object` / `companion object` / `enum class` / `data class` /
  `annotation class`，嵌套类型、`val`/`var` 主构造属性、次构造器
- 顶层函数、成员函数、扩展函数（`fun Foo.bar()`）、成员属性/顶层属性、扩展接收者
  的隐式成员（`fun Foo.bar() = member`）
- import（含 `as` 别名、通配符）、同包、同文件、local、参数、字段、隐式 `this` /
  `super`、链式调用返回类型、构造器调用、枚举项访问、companion 成员调用
- 局部变量类型推断（`val x = Foo()`、`val p = x.prop`）与简单集合下标元素类型

## 局限（诚实说明）

- **不是编译器**：精度是语法层的启发式。不做泛型类型参数替换、不做类型参数推断；
  重载按「名字 + 实参个数 + 默认参数/vararg」匹配；接收者类型解析不出来时不猜。
- **只看工作区源码**：不索引 JDK / Kotlin stdlib / 外部 jar，因此点 `String`、
  `println` 之类不会跳转（界面会退回到它自己的文本兜底）。
- 不解析局部函数、lambda 形参、`for` 循环变量、解构声明等零散作用域。
- `.kts` 会被索引，但 Gradle Kotlin DSL 的语义（插件扩展、生成的访问器）拿不到。
- 没有补全/诊断/重构/格式化；DSH 的 seam 只用这四个操作 + 大纲。
- 只读：不写工作区。索引在 `<DSH_HOME>/lsp-data/dsh-lsp-kotlin/`，按根 URI 的
  sha1 前 16 位隔离；`initializationOptions.indexDir` 指到工作区内会回退到默认根。

## 快速体验：demo

仓库内置一个可以直接跑的小 Kotlin 工程 `demo/` 和一个自检脚本：

```bash
node demo/run-demo.mjs
```

它会启动本服务器，对 `demo/src/main/kotlin/demo/Demo.kt` 的
`greeter.greet("world")` 查询定义 / 悬停 / 引用 / 实现，并打印结果：

```
definition  greeter.greet → Greeter.kt:6
hover       → fun greet(name: String): String ...
references  → Demo.kt:5, Greeter.kt:6, Greeter.kt:11, Greeter.kt:13, Greeter.kt:17
implementation → Greeter.kt:11
documentSymbol → interface Greeter, class DefaultGreeter, function welcome, enum Mood

DEMO OK
```

## 安装 / 在 DSH 里接上

`dsh-lsp-kotlin` 是**标准 stdio LSP 服务器**，不是 DSH 插件。它和任何 LSP client 一样
通过 `node bin/dsh-lsp-kotlin.mjs --stdio` 通信。详见 [docs/install.md](docs/install.md)。

```bash
npm install -g dsh-lsp-kotlin        # 或用源码目录
```

然后往 profile 的 `cordis.patch.yml` 的 `@deepseek-ai/dsh-lsp-stdio` `config.servers`
下加：

```yaml
kotlin:
  command: <node 绝对路径>
  args: ['<npm root -g>/dsh-lsp-kotlin/bin/dsh-lsp-kotlin.mjs', '--stdio']
  initializationOptions:
    indexDir: /Users/you/.dsh/lsp-data/dsh-lsp-kotlin
  extensionToLanguage:
    '.kt': kotlin
    '.kts': kotlin
```

管道包 `@deepseek-ai/dsh-lsp` / `@deepseek-ai/dsh-lsp-stdio` 的版本要跟运行中的 DSH 一致
（细节见 `dsh-ide-window` 的语言服务安装引导）。改完配置要**完全退出 DSH 再打开**。

## 架构

```
DSH ctx.lsp → dsh-lsp-stdio → node bin/dsh-lsp-kotlin.mjs --stdio
   → src/main.mjs（capabilities + 四个 handler）
   → src/service.mjs（warmUp / 索引 / 查询）
   → src/index/{parse,build,store}.mjs（tree-sitter-kotlin 解析 + 声明索引 + gzip 落盘）
   → src/resolve/{symbol,types,resolve,hover}.mjs（光标符号 → 目标 → 位置/签名）
   → src/symbols.mjs（documentSymbol + flatSymbolsOfSource）
```

- **解析** `src/index/parse.mjs`：把每个 Kotlin 文件抽成 `{ package, imports, types,
  functions, properties, names }`。位置直接取 tree-sitter 的 UTF-16 列。
- **索引** `src/index/build.mjs`：`typesByFqn`、`typesByName`、`typesByPackage`、
  `filesByName`、`functionsByName`、`recordsByPackage`、`companionByOwner` 等映射；
  每次语义查询前按 mtime/size 增量刷新（只解析新增/改动的文件，无变化只 stat），
  gzip 压缩落盘到工作区外。
- **解析层**：局部变量/参数 → 当前类型成员 → 扩展接收者 → 顶层函数/属性 → 类型；
  接收者类型来自声明、构造器、链式调用返回类型、属性类型与扩展函数。
- **引用**：按名字缩小候选文件，再对每个候选出现做真实解析，只收解析回同一目标
  （含 override 契约）的位置；5 秒预算、1000 条上限。
- **文件大纲**：`symbolsOfSource` / `flatSymbolsOfSource` / `documentSymbols`，
  扁平结果带 `parent`、`startLine/endLine`、`selectionLine/selectionCharacter`，
  形状与 `dsh-lsp-java/symbols` 一致。

## 测试

```bash
npm test
```

覆盖：解析（package/import/类/属性/枚举/扩展函数/UTF-16 列）、解析器（定义/hover/
引用/实现/局部与参数/别名/override 契约/arity）、文件大纲、stdio 协议 e2e、
索引缓存、工作区零写入、配置默认值与排除规则。当前 32 项全部通过。

## 索引位置

```
<indexDir>/<workspaceId>/
  manifest.json
  index.json.gz
```

默认 `<indexDir>` 是 `<DSH_HOME>/lsp-data/dsh-lsp-kotlin`（`DSH_HOME` 默认 `~/.dsh`），
`<workspaceId>` 是根 URI 的 sha1 前 16 位。**不要**在 workspace 下创建索引；
配置的 `indexDir` 若落在工作区内会自动回退到默认根并告警。

## License

MIT。tree-sitter 语法的许可见 `vendor/`。
