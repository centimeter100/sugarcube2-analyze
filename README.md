# sugarcube-lsp

SugarCube 2（`.twee`）的简单数据流分析，使用 TypeScript 实现。

当前状态：parser、lower、analyze 与 LSP server 已实现；VSCode 扩展骨架位于 `vscode/`。设计文档见 `plan.md`。

## 开发

```sh
npm install
npm run typecheck
npm test
npm run build
```

## Parser

```ts
import { parse } from "sugarcube-lsp";

const { ast, diagnostics } = parse(source);
```

- `ast.passages`：passage 名称、tags、body 节点与绝对 offset。
- `diagnostics`：TwineScript 解析错误、未闭合标签、link 语法错误等。
- 支持 `/* */`、`/% %/`、`<!-- -->` 三种注释；配置提取留给 lower。
- 使用 Acorn 严格解析 TwineScript，不生成容错 AST。

## Lower

```ts
import { parse, lower } from "sugarcube-lsp";

const { ast } = parse(source);
const { file, diagnostics } = lower(ast);
```

- 解析 passage 开头的 `/% ... %/` 配置：
  `{ "require": ["foo"], "effect": ["bar"] }`。
- `require` / `effect` 中的变量名不带 `$`，lower 会补全为 `$foo`。
- `effect` 只在使用 `<<include>>` 进入 passage 时生效，link 不生效。
- 条件精炼为 `defined` / `undefined` / `truthy` / `falsy` / `and` / `or` / `unknown`。
- 把 `set` / `unset` / `if` / `include` / link 映射为 `def` / `kill` / `branch` / `include` / `link` 节点。
- `<<set $x = null>>` 视为 `kill($x)`；成员赋值 `$x.foo = null` 仍视为定义 `$x`。
- `<<unset>>` 只有裸 `$x` / `_x` 目标是 `kill`；`$obj.foo` / `$obj[$key]` 只记录对 `$obj`（和键）的读取。
- 静态 include / link 目标在 IR 中保留 `targetSpan`，供 LSP 跳转使用。
- 未知宏 / widget 调用保留为黑盒 `macro` 节点，供后续 widget 配置分析。

## Pipeline

```ts
import { parseAndLower } from "sugarcube-lsp";

const { ast, file, diagnostics } = parseAndLower(source);
```

- 依次执行 `parse` 与 `lower`。
- `diagnostics` 为 parser 诊断在前、lower 诊断在后。
- 适合一次性需要 AST 与 Lowered IR 的调用方。

## Pretty

```ts
import { formatAst, formatIr, parse, lower } from "sugarcube-lsp";

const { ast } = parse(source);
const { file } = lower(ast);

console.log(formatAst(ast));
console.log(formatIr(file));
```

- `formatAst`：输出缩进的 AST 树，包含 passage、macro、参数、link、body。
- `formatIr`：输出缩进的 Lowered IR，包含 config、`def` / `kill` / `branch` / `include` / `link`。
- `printAst` / `printIr`：直接打印到 stdout。
- 选项：`spans`（显示 offset）、`maxLength`（截断文本/raw）、`text`（AST 是否输出文本节点）。

## LSP 与 VSCode 扩展

```sh
npm run lsp            # 启动 LSP server（stdio）
npm run build:vscode   # 构建 vscode/dist/extension.js 与 vscode/dist/server.js
```

- `src/lsp/`：LSP server、workspace 索引、T3LT 配置读取、诊断映射。
- `vscode/`：VSCode 扩展包，使用 `vscode-languageclient` 启动内置 server。
- 扩展不声明自己的 `.twee` language，避免与 T3LT 冲突。
- 打开 `vscode/` 目录后可使用其 `.vscode/launch.json` 进行 F5 调试。
- 分析范围：只收集 `t3lt.twee-config.{json,yaml,yml}` 所在目录下的 `.twee`；没有该配置时回退到 workspace roots。
- 每次重建索引都会为每个 passage 输出一行加载日志到 stderr（VSCode 中显示在 `SugarCube LSP` 输出面板），包含 URI 与 1-based 行列。
- 重复 passage 按 URI 排序后采用第一个定义；诊断会列出其他定义位置以及最终采用的定义位置。
- 支持 Go to Definition：`<<include Target>>`、`[[Text|Target]]`、`<<link "Text" "Target">>` 等静态 passage 目标可跳转到第一个定义；动态目标和外部链接不跳转。

## 目录

```
src/
  ast.ts          # Twee AST 类型
  diagnostics.ts  # 诊断类型与构造函数
  pipeline.ts     # parse + lower 组合入口
  parser/
    index.ts      # passage 切分与 body 解析
    scanner.ts    # 注释 / link / 宏标签扫描
    macro.ts      # 宏参数模式
    link.ts       # link literal
    twinescript.ts# TwineScript desugar + Acorn
  lower/
    index.ts      # lower 入口
    ir.ts         # Lowered IR 类型
    config.ts     # passage 配置解析
    cond.ts       # 条件精炼
    nodes.ts      # AST 数据流节点映射
    search.ts     # 按 offset 查找最深的 CoreNode
  pretty/
    index.ts      # pretty 导出
    ast.ts        # AST 打印
    ir.ts         # IR 打印
    expr.ts       # ESTree 表达式格式化
    common.ts     # 缩进 / span / 截断
  lsp/            # LSP server
    main.ts       # 进程入口
    server.ts     # LSP 生命周期与请求处理
    workspace.ts  # workspace 索引与重新分析
    config.ts     # T3LT widget effect 配置
    diagnostics.ts # core → LSP 诊断映射
    references.ts # include / link 静态目标查找
test/             # vitest 测试
vscode/           # VSCode 扩展包
  src/extension.ts
```
