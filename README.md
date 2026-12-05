# sugarcube-lsp

一个 SugarCube2 的 LSP, 不完全遵守 SugarCube2 实现.

SugarCube2 的语法设计十分糟糕. 所以这个项目大部分是 vibe 的.

## core

+ 包含 twinescript 的一个子集的 parser
+ 关于变量的数据流分析

## lsp

+ 提供数据流分析并提供报错
+ 跳转到 passage