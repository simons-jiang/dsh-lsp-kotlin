# 安装 dsh-lsp-kotlin

`dsh-lsp-kotlin` 是**标准 stdio LSP 服务器**，不是 DSH 插件。安装分两件事：

1. 把服务器代码放到机器上（Node 包 / 源码目录）；
2. 在 DSH profile 里让 `@deepseek-ai/dsh-lsp-stdio` 启动它。

> 已发布到 npm：`npm install -g dsh-lsp-kotlin`（当前版本 0.0.2）。
> 也可以按「源码」方式使用，或 `npm pack` 后离线安装。

## 0. 前提

- Node.js ≥ 20（DSH 自带的 node 也可以）。
- 与 DSH 本体**版本一致**的 `@deepseek-ai/dsh-lsp` / `@deepseek-ai/dsh-lsp-stdio`
  （可选 `@deepseek-ai/dsh-tool-lsp`）。
- 一个包含 `.kt` / `.kts` 的工作区。

## 1. 安装服务器

### 源码

```bash
cd dsh-lsp-kotlin
pnpm install --prod       # 或 npm install --omit=dev
```

找绝对路径：

```bash
NODE="$(command -v node)"        # DSH GUI 的 PATH 很短，推荐用绝对路径
SERVER="$(pwd)/bin/dsh-lsp-kotlin.mjs"
```

### 全局 / tarball

```bash
# 全局安装：
npm install -g dsh-lsp-kotlin
SERVER="$(npm root -g)/dsh-lsp-kotlin/bin/dsh-lsp-kotlin.mjs"

# 或从源码打包：
npm pack
npm install -g ./dsh-lsp-kotlin-0.0.2.tgz
```

Windows 上同理：用 `npm.cmd`，路径按 `npm root -g` 下 `dsh-lsp-kotlin/bin/dsh-lsp-kotlin.mjs` 拼。
DSH 不经过 shell 启动服务器，**不要**用 `.cmd` 包装脚本。

## 2. 配置 `cordis.patch.yml`

在装 `dsh-ide-window` 的那个 profile（`$DSH_HOME/profiles/<名字>/`）里，找到
`@deepseek-ai/dsh-lsp-stdio` 的 `config.servers`，加一项（已有其它语言就并列加）：

```yaml
kotlin:
  command: <NODE 绝对路径>
  args: ['<SERVER 绝对路径>', '--stdio']
  initializationOptions:
    indexDir: /Users/you/.dsh/lsp-data/dsh-lsp-kotlin
  extensionToLanguage:
    '.kt': kotlin
    '.kts': kotlin
```

- 一个扩展名只能归一个服务器。如果之前配过 JetBrains 官方 `kotlin-lsp` 的 `.kt`/`.kts`，
  把它整项删掉，否则 DSH 启动会报 `LSP_CONFLICT`。
- `indexDir` 可以省略（默认 `$DSH_HOME/lsp-data/dsh-lsp-kotlin`）；必须是绝对路径，
  不能指向工作区里面。
- 如果 profile 里还没有 `lsp` / `lsp-stdio`，按 `dsh-ide-window` 的「语言服务安装引导」
  第 1 步把 `@deepseek-ai/dsh-lsp` 和 `@deepseek-ai/dsh-lsp-stdio` 装上（版本跟随 DSH）并
  在 `cordis.patch.yml` 里 insert 这两行。
- 改完要**完全退出** DSH（⌘Q / 托盘退出）再打开。

## 3. 先自测（不依赖 DSH）

```bash
node demo/run-demo.mjs
```

看到 `DEMO OK` 就说明服务器本身能握手、能解析。也可以起一次 stdio：

```bash
node bin/dsh-lsp-kotlin.mjs --stdio
# 然后用任意 LSP client 发 initialize；或直接用 test/helpers/lsp-client.mjs
```

## 4. 验证

1. 打开一个 `.kt` 文件，双击一个接口/类/方法名：应跳到声明；
2. `⌘+单击`（Windows `Ctrl+单击`）方法/类型：应弹出引用 / 实现列表；
3. 设置 →「代码工作区」→「语言服务」里 dsh-ide-window 之前配的是 JetBrains 官方
   `kotlin-lsp` 条目；改用本服务器后，成功跳一次即可看到「已连接」；
4. 索引在 `$DSH_HOME/lsp-data/dsh-lsp-kotlin/<workspaceId>/`，**工作区里不应多出文件**。

## 5. 卸载

1. 删除 `cordis.patch.yml` 里的 `kotlin` 这一项（或把官方 kotlin-lsp 的配置恢复回来）；
2. 重启 DSH；
3. `npm uninstall -g dsh-lsp-kotlin`；
4. 可选：删除 `$DSH_HOME/lsp-data/dsh-lsp-kotlin/`。

## 已知限制

见 [README](../README.md#局限诚实说明)：只读四操作 + 大纲、不做补全/诊断、只看工作区源码、
不做泛型替换、不解析局部函数/lambda 形参。与 JetBrains 官方 `kotlin-lsp`（编译级语义）
相比功能与精度都更少，但没有 JDK 依赖、没有构建过期时间。
