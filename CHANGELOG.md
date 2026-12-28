# CHANGELOG

## 0.0.7

- **集合 lambda 用显式形参（如 `orders.map { item -> item.title }`、`grouped["x"]?.forEach { item -> ... }`）时查不到定义、悬停和引用**：现在显式形参按集合元素类型解析，`mapIndexed` / `forEachIndexed` 等带下标的扩展也能区分 `index` 和元素；`groupBy`、`filter`、`sortedBy` 等标准库扩展的返回类型也能接上调用链。
- **在 `apply` / `run` / `with` 的 lambda 里用 `this` 访问成员（如 `Box.Nested().apply { this.label = "nested" }`）时解析不到**：现在 `this` 指向作用域函数的接收者类型。
- **通过外部类限定构造嵌套类（如 `Box.Nested()`）时查不到定义和悬停**：现在按外部类型下的嵌套类正确解析。

## 0.0.6

- **在集合 lambda 里用隐式 `it`（如 `orders.map { it.title }`，或 MyBatis-Plus 分页 `page.records.map { it.title }`）查不到定义、悬停和引用**：现在 `it` 按集合元素类型解析，`Page` / `IPage` 的 `records` 等常用成员也能推断出类型。

## 0.0.5

- **给属性赋值（如 `order.title = "renamed"`）时查不到定义、悬停和引用**：现在赋值左侧的属性访问和右侧读取一样，都能解析到属性声明。

## 0.0.4

- **带尾随 lambda 的调用（如 `withCallback("a") { ... }`、`Chain().first { ... }.second()`）查不到定义、悬停和链式调用的后续成员**：现在把尾随 lambda 也算作实参，按真实参数个数匹配函数重载并还原调用链的返回类型。

## 0.0.3

- **切分支或改文件后，定义、引用、实现和悬停仍返回旧分支的行号**：现在每次语义查询前按 mtime + size 增量刷新；只重新解析新增或变化的 Kotlin 文件，删除的文件从索引移除，有变化才重建派生映射并落盘，没变只做 stat 扫描。

## 0.0.2

- **从 npm 安装后 `node demo/run-demo.mjs` 找不到模块**：包里带了 demo，却漏了它依赖的 LSP 测试客户端；现在把 `test/helpers/lsp-client.mjs` 一并打包，装完即可跑通内置 demo。

## 0.0.1

首个版本：面向 DSH 的只读 Kotlin 语言服务器，与 `dsh-lsp-java` 同构。

- 四个语义操作：`textDocument/definition`、`references`、`implementation`、`hover`；
  外加 `textDocument/documentSymbol` 文件大纲。
- tree-sitter-kotlin（WASM）声明索引：class / interface / object / companion object /
  enum class / data class / annotation class、主构造属性、次构造器、顶层函数与属性、
  扩展函数、KDoc、import（含通配符与 `as` 别名）。
- 解析层：局部变量/参数、成员、扩展接收者隐式成员、构造器调用、链式调用返回类型、
  枚举项、companion 成员、简单的局部类型推断。
- 引用：按名字缩小候选文件后逐个做真实解析，恒含声明；方法按 override 契约合并；
  import 别名也计入。
- 实现：接口/类 → 工作区子类型；接口方法 → override。
- 索引放在工作区外（`<DSH_HOME>/lsp-data/dsh-lsp-kotlin/<workspaceId>/`），gzip 落盘，
  暖启动命中缓存；工作区零写入。
- 纯函数导出：`dsh-lsp-kotlin/symbols` 的 `symbolsOfSource` / `flatSymbolsOfSource` /
  `documentSymbols` / `flatSymbols` / `prepareSymbols`，形状与 Java 版一致。
- 内置 `demo/` Kotlin 小工程与 `node demo/run-demo.mjs` 自检脚本。
- 30 项测试：解析、定义、悬停、引用、实现、文件大纲、stdio 协议 e2e、索引缓存、
  配置与文件发现、工作区零写入、UTF-16 位置。
