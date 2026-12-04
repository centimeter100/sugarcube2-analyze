import type { TweeFile } from "./ast.js";
import type { Diagnostic } from "./diagnostics.js";
import type { LoweredFile } from "./lower/ir.js";
import { lower } from "./lower/index.js";
import { parse } from "./parser/index.js";

export interface ParseAndLowerResult {
  ast: TweeFile;
  file: LoweredFile;
  /** Parser diagnostics followed by lower diagnostics. */
  diagnostics: Diagnostic[];
}

/** Parses a `.twee` source file and lowers it to the data-flow IR. */
export function parseAndLower(source: string): ParseAndLowerResult {
  const parsed = parse(source);
  const lowered = lower(parsed.ast);
  return {
    ast: parsed.ast,
    file: lowered.file,
    diagnostics: [...parsed.diagnostics, ...lowered.diagnostics],
  };
}