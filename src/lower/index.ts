import type { TweeFile } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import { parsePassageConfig } from "./config.js";
import type { LowerResult, LoweredPassage } from "./ir.js";
import { lowerNodes } from "./nodes.js";

/**
 * Lowers a parsed `.twee` file to the data-flow IR.
 *
 * This pass parses leading `/% ... %/` passage configs, refines conditions and
 * maps `set` / `unset` / `if` / `include` / links to core nodes. It never
 * throws; recoverable config problems are returned as diagnostics.
 */
export function lower(ast: TweeFile): LowerResult {
  const diagnostics: Diagnostic[] = [];

  const passages: LoweredPassage[] = ast.passages.map((passage) => ({
    name: passage.name,
    tags: passage.tags,
    start: passage.start,
    end: passage.end,
    config: parsePassageConfig(passage, (diagnostic) => diagnostics.push(diagnostic)),
    body: lowerNodes(passage.body),
  }));

  return {
    file: { start: ast.start, end: ast.end, passages },
    diagnostics,
  };
}

export * from "./ir.js";
export { parsePassageConfig, collectLeadingComments } from "./config.js";
export { lowerCond, negateCond, isTrackedVariable } from "./cond.js";
export { collectTargetUses, collectVarUses } from "./uses.js";
export { lowerNodes } from "./nodes.js";
export { findCoreNode, spanContains } from "./search.js";
export type { CoreNodeKind, CoreNodeOfKind } from "./search.js";
