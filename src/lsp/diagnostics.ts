import { DiagnosticSeverity, type Diagnostic as LspDiagnostic, type Range } from "vscode-languageserver";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { DataflowError } from "../analyze/error.js";
import type { Diagnostic } from "../diagnostics.js";

export const DIAGNOSTIC_SOURCE = "sugarcube-lsp";

/** Maps a core diagnostic's absolute offsets to an LSP range. */
export function toLspDiagnostic(document: TextDocument, diagnostic: Diagnostic): LspDiagnostic {
  return {
    severity: toLspSeverity(diagnostic.severity),
    code: diagnostic.code,
    source: DIAGNOSTIC_SOURCE,
    message: diagnostic.message,
    range: toLspRange(document, diagnostic.start, diagnostic.end),
  };
}

/** Maps a data-flow error to an LSP diagnostic. */
export function dataflowErrorToLspDiagnostic(
  document: TextDocument,
  error: DataflowError,
): LspDiagnostic {
  const code = error.kind === "VariableNotAvailable" ? "variable-not-available" : "unknown-passage";
  const message =
    error.kind === "VariableNotAvailable"
      ? `variable ${error.variable} is not defined before this passage is used`
      : `unknown passage "${error.passage}"`;

  return {
    severity: DiagnosticSeverity.Error,
    code,
    source: DIAGNOSTIC_SOURCE,
    message,
    range: toLspRange(document, error.span.start, error.span.end),
  };
}

export function toLspRange(document: TextDocument, start: number, end: number): Range {
  const length = document.getText().length;
  const safeStart = clamp(start, length);
  const safeEnd = clamp(Math.max(end, safeStart), length);

  return {
    start: document.positionAt(safeStart),
    end: document.positionAt(safeEnd),
  };
}

function toLspSeverity(severity: Diagnostic["severity"]): DiagnosticSeverity {
  switch (severity) {
    case "error":
      return DiagnosticSeverity.Error;
    case "warning":
      return DiagnosticSeverity.Warning;
    case "info":
      return DiagnosticSeverity.Information;
  }
}

function clamp(offset: number, length: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(0, Math.min(Math.trunc(offset), length));
}
