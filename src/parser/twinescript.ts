import { parseExpressionAt, tokenizer, type Token } from "acorn";
import type { Expr, Span } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import { error } from "../diagnostics.js";
import {
  isRegexStart,
  isWhitespaceChar,
  skipQuoted,
  skipRegex,
  skipTemplate,
  trimSpan,
} from "./scanner.js";

export interface ParseError {
  code: string;
  message: string;
  start: number;
  end: number;
}

export interface ParsedExpression {
  expr: Expr | null;
  error?: ParseError;
}

interface MappedCode {
  code: string;
  map: number[];
}

const DESUGAR_TABLE: Readonly<Record<string, string>> = {
  to: "=",
  eq: "==",
  neq: "!=",
  is: "===",
  isnot: "!==",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  and: "&&",
  or: "||",
  not: "!",
  def: '"undefined" !== typeof',
  ndef: '"undefined" === typeof',
};

const EXPRESSION_KEYWORDS = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "NaN",
  "Infinity",
  "this",
  "typeof",
  "void",
  "new",
  "delete",
  "await",
  "async",
  "function",
  "class",
]);

function identityMap(length: number): number[] {
  const map = new Array<number>(length + 1);
  for (let i = 0; i <= length; i++) map[i] = i;
  return map;
}

function mapValue(map: number[], index: number): number {
  if (map.length === 0) return index;
  if (index < 0) return 0;
  if (index >= map.length) return map[map.length - 1] ?? 0;
  return map[index] ?? 0;
}

/** Converts SugarCube's TwineScript operator sugar into JavaScript syntax. */
function desugar(source: string): MappedCode {
  let tokens: Token[];
  try {
    const iter = tokenizer(source, { ecmaVersion: "latest", sourceType: "script" });
    tokens = [];
    for (;;) {
      const token = iter.getToken();
      if (token.type.label === "eof") break;
      tokens.push(token);
    }
  } catch {
    // Let the real parser report the lexical error with its original offsets.
    return { code: source, map: identityMap(source.length) };
  }

  let code = "";
  const map: number[] = [];
  let last = 0;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const tokenValue = (token as unknown as { value?: unknown }).value;
    if (token.type.label !== "name" || typeof tokenValue !== "string") continue;

    const replacement = DESUGAR_TABLE[tokenValue];
    if (replacement === undefined) continue;

    const previous = tokens[index - 1];
    if (previous && (previous.type.label === "." || previous.type.label === "?.")) continue;

    const next = tokens[index + 1];
    if (next && (next.type.label === ":" || next.type.label === "=>")) continue;

    for (let i = last; i < token.start; i++) map.push(i);
    code += source.slice(last, token.start);
    code += replacement;
    const originalLength = token.end - token.start;
    for (let i = 0; i < replacement.length; i++) {
      map.push(token.start + Math.floor((i * originalLength) / replacement.length));
    }
    last = token.end;
  }

  for (let i = last; i < source.length; i++) map.push(i);
  code += source.slice(last);
  map.push(source.length);

  return { code, map };
}

function remapAst(ast: Expr, map: number[], offset: number): void {
  const seen = new Set<object>();
  const stack: unknown[] = [ast];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || typeof current !== "object") continue;
    if (seen.has(current)) continue;
    seen.add(current);

    const record = current as Record<string, unknown>;
    if (typeof record.start === "number") {
      record.start = offset + mapValue(map, record.start);
    }
    if (typeof record.end === "number") {
      record.end = offset + mapValue(map, record.end);
    }

    for (const [key, value] of Object.entries(record)) {
      if (key === "loc" || key === "range") continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== null && typeof item === "object") stack.push(item);
        }
      } else if (value !== null && typeof value === "object") {
        stack.push(value);
      }
    }
  }
}

function cleanAcornMessage(message: string): string {
  return message.replace(/\s*\(\d+:\d+\)\s*$/, "");
}

function skipTrivia(code: string, start: number): number {
  let i = start;
  while (i < code.length) {
    if (isWhitespaceChar(code[i] ?? "")) {
      i++;
      continue;
    }
    if (code.startsWith("/*", i)) {
      const close = code.indexOf("*/", i + 2);
      i = close === -1 ? code.length : close + 2;
      continue;
    }
    if (code.startsWith("//", i)) {
      const newline = code.indexOf("\n", i + 2);
      i = newline === -1 ? code.length : newline + 1;
      continue;
    }
    break;
  }
  return i;
}

/** Counts `)` characters (and trivia) after an expression. */
function scanSuffixParens(code: string, start: number): { end: number; count: number } {
  let i = start;
  let count = 0;
  while (i < code.length) {
    const next = skipTrivia(code, i);
    if (next !== i) {
      i = next;
      continue;
    }
    if (code[i] === ")") {
      count++;
      i++;
      continue;
    }
    break;
  }
  return { end: i, count };
}

/** Counts `(` characters (and trivia) before an expression's root. */
function scanPrefixParens(code: string, end: number): number | null {
  let i = 0;
  let count = 0;
  while (i < end) {
    const next = skipTrivia(code, i);
    if (next !== i) {
      if (next > end) return null;
      i = next;
      continue;
    }
    if (code[i] === "(") {
      count++;
      i++;
      continue;
    }
    return null;
  }
  return count;
}

/**
 * Parses one TwineScript expression with Acorn. The returned AST uses absolute
 * source offsets in the original file. Does not emit diagnostics.
 */
export function parseStrictExpression(source: string, start: number, end: number): ParsedExpression {
  const span = trimSpan(source, start, end);
  if (span.start >= span.end) {
    return {
      expr: null,
      error: { code: "empty-expression", message: "expected an expression", start: span.start, end: span.end },
    };
  }

  const raw = source.slice(span.start, span.end);
  const { code, map } = desugar(raw);

  let ast: Expr;
  try {
    ast = parseExpressionAt(code, 0, {
      ecmaVersion: "latest",
      sourceType: "script",
      allowAwaitOutsideFunction: true,
    }) as unknown as Expr;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    const position = typeof (caught as { pos?: unknown }).pos === "number"
      ? ((caught as { pos: number }).pos)
      : 0;
    const mappedStart = span.start + mapValue(map, position);
    const mappedEnd = span.start + mapValue(map, Math.min(position + 1, code.length));
    return {
      expr: null,
      error: {
        code: "twinescript-parse-error",
        message: cleanAcornMessage(message),
        start: Math.min(mappedStart, source.length),
        end: Math.min(Math.max(mappedEnd, mappedStart + 1), source.length),
      },
    };
  }

  // Acorn drops parentheses from the AST, so a parenthesized expression ends
  // before its closing `)`. Accept a balanced suffix of closing parens that
  // corresponds to the opening parens Acorn skipped at the start.
  const suffix = scanSuffixParens(code, ast.end);
  const prefixCount = scanPrefixParens(code, ast.start);

  const trailingOk =
    suffix.end === code.length &&
    prefixCount !== null &&
    (suffix.count === 0 && prefixCount === 0 || suffix.count === prefixCount);

  if (!trailingOk) {
    const trailingStart = span.start + mapValue(map, suffix.end);
    const trailingEnd = span.start + mapValue(map, Math.min(suffix.end + 1, code.length));
    return {
      expr: null,
      error: {
        code: "unexpected-token",
        message: "unexpected trailing token after expression",
        start: Math.min(trailingStart, source.length),
        end: Math.min(Math.max(trailingEnd, trailingStart + 1), source.length),
      },
    };
  }

  remapAst(ast, map, span.start);
  return { expr: ast };
}

/**
 * Returns the span of the first `${` when `source[start, end)` is a complete
 * JavaScript template literal with substitutions.
 *
 * SugarCube's macro argument syntax reuses backticks for its own expression
 * quoting, so a template literal used as a macro argument is not a template
 * literal to SugarCube. This helper lets the caller report that case clearly.
 */
export function templateLiteralSubstitutionSpan(
  source: string,
  start: number,
  end: number,
): Span | null {
  const raw = source.slice(start, end);

  let ast: Expr;
  try {
    ast = parseExpressionAt(raw, 0, {
      ecmaVersion: "latest",
      sourceType: "script",
      allowAwaitOutsideFunction: true,
    }) as unknown as Expr;
  } catch {
    return null;
  }

  if (ast.type !== "TemplateLiteral" || ast.end !== raw.length) return null;

  const template = ast as Expr & { expressions: unknown[] };
  if (template.expressions.length === 0) return null;

  for (let i = 1; i < raw.length - 1; i++) {
    if (raw[i] === "\\") {
      i++;
      continue;
    }
    if (raw[i] === "$" && raw[i + 1] === "{") {
      return { start: start + i, end: start + i + 2 };
    }
  }

  return null;
}

export function isSimpleBareWord(raw: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]*$/.test(raw) && !EXPRESSION_KEYWORDS.has(raw);
}

export function looksLikeExpression(raw: string): boolean {
  const text = raw.trim();
  if (text === "") return false;
  if (/^[$_`"'0-9([{!~+\-*/%&|^<>?.]/.test(text)) return true;
  if (/^(?:true|false|null|undefined|NaN|Infinity|this|typeof|void|new|delete|await|async|function|class)\b/.test(text)) {
    return true;
  }
  if (/^(?:settings|setup|State)(?:\.|$)/.test(text)) return true;
  if (/(?:\|\||&&|===|!==|==|!=|<=|>=|\*\*)/.test(text)) return true;
  return false;
}

export function makeStringLiteral(value: string, start: number, end: number, raw?: string): Expr {
  return {
    type: "Literal",
    start,
    end,
    value,
    raw: raw ?? JSON.stringify(value),
  } as Expr;
}

export function unescapeLinkText(text: string): string {
  return text.replace(/\\([\\|[\]<>-])/g, "$1");
}

/**
 * Splits macro arguments on top-level whitespace. Nested brackets, strings,
 * template literals and regex literals do not split.
 */
export function splitTopLevelWhitespace(source: string, start: number, end: number): Span[] {
  const segments: Span[] = [];
  let segmentStart = start;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let i = start;
  let previous = "";

  const flush = (at: number): void => {
    const span = trimSpan(source, segmentStart, at);
    if (span.start < span.end) segments.push(span);
    segmentStart = at;
  };

  while (i < end) {
    const ch = source[i] ?? "";

    if (ch === "\\") {
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      i = skipQuoted(source, i, end);
      previous = ch;
      continue;
    }

    if (ch === "`") {
      i = skipTemplate(source, i, end);
      previous = ch;
      continue;
    }

    if (ch === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      i = close === -1 || close + 2 > end ? end : close + 2;
      continue;
    }

    if (ch === "/" && source[i + 1] !== "/" && isRegexStart(previous)) {
      i = skipRegex(source, i, end);
      previous = ch;
      continue;
    }

    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);

    if (paren === 0 && bracket === 0 && brace === 0 && isWhitespaceChar(ch)) {
      flush(i);
      i++;
      segmentStart = i;
      continue;
    }

    if (!isWhitespaceChar(ch)) previous = ch;
    i++;
  }

  flush(end);
  return segments;
}

/** Splits a setter body into statements at top-level semicolons and newlines. */
export function splitTopLevelStatements(source: string, start: number, end: number): Span[] {
  const segments: Span[] = [];
  let segmentStart = start;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let i = start;
  let previous = "";

  const flush = (at: number): void => {
    const span = trimSpan(source, segmentStart, at);
    if (span.start < span.end) segments.push(span);
    segmentStart = at;
  };

  while (i < end) {
    const ch = source[i] ?? "";

    if (ch === "\\") {
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      i = skipQuoted(source, i, end);
      previous = ch;
      continue;
    }

    if (ch === "`") {
      i = skipTemplate(source, i, end);
      previous = ch;
      continue;
    }

    if (ch === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      i = close === -1 || close + 2 > end ? end : close + 2;
      continue;
    }

    if (ch === "/" && source[i + 1] !== "/" && isRegexStart(previous)) {
      i = skipRegex(source, i, end);
      previous = ch;
      continue;
    }

    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);

    if (paren === 0 && bracket === 0 && brace === 0 && (ch === ";" || ch === "\n")) {
      flush(i);
      i++;
      segmentStart = i;
      continue;
    }

    if (!isWhitespaceChar(ch)) previous = ch;
    i++;
  }

  flush(end);
  return segments;
}

export function reportParseError(report: (diagnostic: Diagnostic) => void, parseError: ParseError): void {
  report(error(parseError.code, parseError.message, parseError.start, parseError.end));
}
