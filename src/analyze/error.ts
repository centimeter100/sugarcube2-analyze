import type { Span } from "../ast.js";

export type DataflowError = VariableNotAvailableError | UnknownPassageError;

export interface VariableNotAvailableError {
    kind: "VariableNotAvailable";
    span: Span;
    variable: string;
}

export interface UnknownPassageError {
    kind: "UnknownPassage";
    span: Span;
    passage: string;
}