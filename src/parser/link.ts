import type { Expr, LinkLiteral, Span } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import { error } from "../diagnostics.js";
import { isLinkMarkupStart, scanBalancedMarkup, trimSpan } from "./scanner.js";
import {
  isSimpleBareWord,
  looksLikeExpression,
  makeStringLiteral,
  parseStrictExpression,
  reportParseError,
  splitTopLevelStatements,
  unescapeLinkText,
} from "./twinescript.js";

type Report = (diagnostic: Diagnostic) => void;

export interface LinkParseResult {
  literal: LinkLiteral;
  end: number;
}

const EXTERNAL_LINK_RE = /^(?:(?:https?|ftp|mailto|tel|irc|news|file):|\/\/|www\.)/i;

function splitLinkParts(source: string, start: number, end: number): Span[] {
  const parts: Span[] = [];
  let partStart = start;
  let depth = 0;
  let i = start;

  while (i < end) {
    const ch = source[i] ?? "";
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      if (depth > 0) {
        depth--;
      } else if (source[i + 1] === "[") {
        const part = trimSpan(source, partStart, i);
        if (part.start < part.end) parts.push(part);
        i += 2;
        partStart = i;
        continue;
      }
    }
    i++;
  }

  const part = trimSpan(source, partStart, end);
  if (part.start < part.end) parts.push(part);
  return parts;
}

type DelimiterKind = "pipe" | "right" | "left";

interface Delimiter {
  kind: DelimiterKind;
  start: number;
  length: number;
}

function findTopLevelDelimiter(source: string, start: number, end: number): Delimiter | null {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let i = start;

  while (i < end) {
    const ch = source[i] ?? "";
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);

    if (paren === 0 && bracket === 0 && brace === 0) {
      if (source.startsWith("->", i)) return { kind: "right", start: i, length: 2 };
      if (source.startsWith("<-", i)) return { kind: "left", start: i, length: 2 };
      if (ch === "|") return { kind: "pipe", start: i, length: 1 };
    }

    i++;
  }
  return null;
}

interface ComponentResult {
  expr?: Expr;
  external: boolean;
}

function parseComponent(
  source: string,
  span: Span,
  role: "text" | "target",
  report: Report,
): ComponentResult {
  let component = span;
  let forceInternal = false;

  if (role === "target" && source[component.start] === "~") {
    component = { start: component.start + 1, end: component.end };
    forceInternal = true;
  }

  if (component.start >= component.end) return { external: false };

  const raw = source.slice(component.start, component.end);

  if (role === "target" && !forceInternal && EXTERNAL_LINK_RE.test(raw)) {
    return {
      expr: makeStringLiteral(unescapeLinkText(raw), component.start, component.end, raw),
      external: true,
    };
  }

  if (isSimpleBareWord(raw)) {
    return {
      expr: makeStringLiteral(unescapeLinkText(raw), component.start, component.end, raw),
      external: false,
    };
  }

  const parsed = parseStrictExpression(source, component.start, component.end);
  if (parsed.expr) return { expr: parsed.expr, external: false };

  if (looksLikeExpression(raw)) {
    if (parsed.error) reportParseError(report, parsed.error);
    return { external: false };
  }

  return {
    expr: makeStringLiteral(unescapeLinkText(raw), component.start, component.end, raw),
    external: false,
  };
}

function parseSetter(source: string, span: Span, report: Report): Expr[] {
  const expressions: Expr[] = [];
  for (const statement of splitTopLevelStatements(source, span.start, span.end)) {
    const parsed = parseStrictExpression(source, statement.start, statement.end);
    if (parsed.expr) {
      expressions.push(parsed.expr);
    } else if (parsed.error) {
      reportParseError(report, parsed.error);
    }
  }
  return expressions;
}

/**
 * Parses a `[[...]]` link literal beginning at `start`. Returns null when the
 * construct is unterminated or otherwise cannot be scanned.
 */
export function parseLinkLiteral(
  source: string,
  start: number,
  limit: number,
  report: Report,
): LinkParseResult | null {
  if (!isLinkMarkupStart(source, start)) return null;

  const end = scanBalancedMarkup(source, start, limit);
  if (end === null) {
    report(error("unterminated-link", "unterminated link markup", start, limit));
    return null;
  }

  const contentStart = start + 2;
  const contentEnd = end - 2;
  const literal: LinkLiteral = { start, end, external: false };

  const parts = splitLinkParts(source, contentStart, contentEnd);
  if (parts.length === 0) {
    report(error("empty-link", "link markup has no components", start, end));
    return { literal, end };
  }

  const first = parts[0]!;
  let textSpan: Span | undefined;
  let targetSpan: Span | undefined;
  let setterSpans: Span[] = [];

  const delimiter = findTopLevelDelimiter(source, first.start, first.end);
  if (delimiter !== null) {
    const left = trimSpan(source, first.start, delimiter.start);
    const right = trimSpan(source, delimiter.start + delimiter.length, first.end);

    if (delimiter.kind === "left") {
      targetSpan = left;
      textSpan = right;
    } else {
      textSpan = left;
      targetSpan = right;
    }
    setterSpans = parts.slice(1);
  } else if (parts.length === 1) {
    textSpan = first;
    targetSpan = first;
  } else {
    textSpan = first;
    targetSpan = parts[1];
    setterSpans = parts.slice(2);
  }

  if (targetSpan === undefined || targetSpan.start >= targetSpan.end) {
    report(error("missing-link-target", "link markup is missing a target", start, end));
  } else {
    const result = parseComponent(source, targetSpan, "target", report);
    literal.target = result.expr;
    literal.external = result.external;

    if (textSpan !== undefined && textSpan.start < textSpan.end) {
      if (textSpan.start === targetSpan.start && textSpan.end === targetSpan.end) {
        literal.text = result.expr;
      } else {
        literal.text = parseComponent(source, textSpan, "text", report).expr;
      }
    }
  }

  if (setterSpans.length > 0) {
    const setter: Expr[] = [];
    for (const span of setterSpans) {
      setter.push(...parseSetter(source, span, report));
    }
    if (setter.length > 0) literal.setter = setter;
  }

  return { literal, end };
}
