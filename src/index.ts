export * from "./ast.js";
export * from "./diagnostics.js";
export * from "./parser/index.js";
export { parseAndLower } from "./pipeline.js";
export type { ParseAndLowerResult } from "./pipeline.js";
export {
  formatAst,
  formatCond,
  formatExpr,
  formatIr,
  printAst,
  printIr,
} from "./pretty/index.js";
export type { PrettyOptions } from "./pretty/index.js";
export {
  lower,
  parsePassageConfig,
  collectLeadingComments,
  lowerCond,
  negateCond,
  isTrackedVariable,
  collectTargetUses,
  collectVarUses,
  lowerNodes,
  findCoreNode,
  spanContains,
} from "./lower/index.js";
export type {
  BranchArm,
  BranchNode,
  Cond,
  CoreNode,
  DefNode,
  IncludeNode,
  KillNode,
  LinkNode as LinkUsageNode,
  LowerResult,
  LoweredFile,
  LoweredPassage,
  MacroCallNode,
  PassageConfig,
  SetterNode,
  UsageNode,
  UseNode,
  VarRef,
  VarUse,
} from "./lower/ir.js";
export type { CoreNodeKind, CoreNodeOfKind } from "./lower/search.js";
import "./analyze/dataflow.js";