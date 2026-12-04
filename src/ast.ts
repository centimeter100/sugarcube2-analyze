import type { Expression } from "estree";

/** A half-open range as absolute offsets into the source file. */
export interface Span {
  start: number;
  end: number;
}

/**
 * An ESTree expression produced by Acorn. All positions are absolute offsets
 * into the original `.twee` source file.
 */
export type Expr = Expression & Span;

export interface TweeFile extends Span {
  passages: Passage[];
}

export interface Passage extends Span {
  name: string;
  tags: string[];
  body: Node[];
}

export type Node = TextNode | CommentNode | MacroNode | LinkNode;

export interface TextNode extends Span {
  kind: "text";
  text: string;
}

export type CommentStyle = "block" | "twine1" | "html";

export interface CommentNode extends Span {
  kind: "comment";
  style: CommentStyle;
  /** Comment content without its delimiters. */
  text: string;
  /** Absolute offset of `text` in the source file. */
  contentStart: number;
}

export interface MacroNode extends Span {
  kind: "macro";
  name: string;
  args: MacroArg[];
  body?: Node[];
  rawArgs: string;
}

export interface LinkNode extends Span {
  kind: "link";
  link: LinkLiteral;
}

export interface LinkLiteral extends Span {
  text?: Expr;
  target?: Expr;
  setter?: Expr[];
  external: boolean;
}

export type MacroArg = ExprArg | LinkArg | InvalidArg;

export interface ExprArg extends Span {
  kind: "expr";
  node: Expr;
  raw: string;
}

export interface LinkArg extends Span {
  kind: "link";
  node: LinkLiteral;
  raw: string;
}

/**
 * A syntactically invalid macro argument. Carries no recovered AST; downstream
 * consumers must skip it.
 */
export interface InvalidArg extends Span {
  kind: "invalid";
  raw: string;
}

