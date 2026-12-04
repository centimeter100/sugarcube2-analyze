# sugarcube-lsp

SugarCube 2（`.twee`）的简单数据流分析，使用 TypeScript 实现。

当前状态：parser（源码 → Twee AST）与 lower（AST → 数据流 IR）已实现，analyze 尚未实现。设计文档见 `plan.md`。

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
- 条件精炼为 `defined` / `undefined` / `truthy` / `falsy` / `and` / `unknown`。
- 把 `set` / `unset` / `if` / `include` / link 映射为 `def` / `kill` / `branch` / `include` / `link` 节点。
- `<<set $x = null>>` 视为 `kill($x)`；成员赋值 `$x.foo = null` 仍视为定义 `$x`。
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
  pretty/
    index.ts      # pretty 导出
    ast.ts        # AST 打印
    ir.ts         # IR 打印
    expr.ts       # ESTree 表达式格式化
    common.ts     # 缩进 / span / 截断
test/             # vitest 测试
```
