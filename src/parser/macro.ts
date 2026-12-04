import type { MacroArg, Span } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import type { TagShape } from "./scanner.js";
import { isOnlyWhitespace, scanBalancedMarkup } from "./scanner.js";
import { parseLinkLiteral } from "./link.js";
import {
  isSimpleBareWord,
  looksLikeExpression,
  makeStringLiteral,
  parseStrictExpression,
  reportParseError,
  splitTopLevelWhitespace,
  templateLiteralSubstitutionSpan,
  unescapeLinkText,
} from "./twinescript.js";

type Report = (diagnostic: Diagnostic) => void;

/** Macros whose entire argument string is one TwineScript expression. */
export const SINGLE_EXPRESSION_MACROS: ReadonlySet<string> = new Set([
  "set",
  "unset",
  "if",
  "elseif",
  "print",
  "run",
  "=",
  "-",
  "do",
]);

/** Macros whose body is consumed without being parsed. */
export const OPAQUE_MACROS: ReadonlySet<string> = new Set(["script", "for", "switch"]);

const SELF_CLOSING_MACROS: ReadonlySet<string> = new Set([
  "set",
  "unset",
  "include",
  "print",
  "run",
  "do",
  "=",
  "-",
  "redo",
  "break",
  "continue",
  "back",
  "return",
  "goto",
  "stop",
  "done",
  "audio",
  "cacheaudio",
  "createaudiogroup",
  "createplaylist",
  "masteraudio",
  "playlist",
  "removeaudiogroup",
  "removeplaylist",
  "waitforaudio",
  "addclass",
  "copy",
  "remove",
  "removeclass",
  "toggleclass",
  "checkbox",
  "cycle",
  "listbox",
  "numberbox",
  "radiobutton",
  "textarea",
  "textbox",
  "else",
  "elseif",
  "case",
  "default",
]);

export const CONTAINER_MACROS: ReadonlySet<string> = new Set([
  "if",
  "link",
  "button",
  "linkappend",
  "linkprepend",
  "linkreplace",
  "append",
  "prepend",
  "replace",
  "type",
  "widget",
  "nobr",
  "silent",
  "silently",
  "capture",
  "timed",
  "repeat",
  "style",
]);

export function isSelfClosingMacro(name: string): boolean {
  return SELF_CLOSING_MACROS.has(name.toLowerCase());
}

export function isContainerMacro(name: string): boolean {
  return CONTAINER_MACROS.has(name.toLowerCase());
}

function invalidArg(raw: string, span: Span): MacroArg {
  return { kind: "invalid", raw, start: span.start, end: span.end };
}

function expressionArg(source: string, span: Span, report: Report): MacroArg {
  const raw = source.slice(span.start, span.end);
  const parsed = parseStrictExpression(source, span.start, span.end);
  if (parsed.expr) {
    return { kind: "expr", node: parsed.expr, raw, start: span.start, end: span.end };
  }
  if (parsed.error) reportParseError(report, parsed.error);
  return invalidArg(raw, span);
}

function stringArg(source: string, span: Span): MacroArg {
  const raw = source.slice(span.start, span.end);
  return {
    kind: "expr",
    node: makeStringLiteral(unescapeLinkText(raw), span.start, span.end, raw),
    raw,
    start: span.start,
    end: span.end,
  };
}

function parseArgSegment(source: string, segment: Span, report: Report): MacroArg {
  const raw = source.slice(segment.start, segment.end);

  if (raw.startsWith("[[")) {
    const parsed = parseLinkLiteral(source, segment.start, segment.end, report);
    if (parsed !== null) {
      if (!isOnlyWhitespace(source, parsed.end, segment.end)) {
        report({
          severity: "error",
          code: "unexpected-token",
          message: "unexpected text after link markup",
          start: parsed.end,
          end: segment.end,
        });
        return invalidArg(raw, segment);
      }
      return {
        kind: "link",
        node: parsed.literal,
        raw,
        start: segment.start,
        end: parsed.end,
      };
    }
    return invalidArg(raw, segment);
  }

  if (raw.startsWith("`")) {
    if (raw.length >= 2 && raw.endsWith("`")) {
      const inner = { start: segment.start + 1, end: segment.end - 1 };
      const parsed = parseStrictExpression(source, inner.start, inner.end);
      if (parsed.expr) {
        return { kind: "expr", node: parsed.expr, raw, start: segment.start, end: segment.end };
      }

      const substitution = templateLiteralSubstitutionSpan(
        source,
        segment.start,
        segment.end,
      );
      if (substitution !== null) {
        report({
          severity: "error",
          code: "template-literal-macro-argument",
          message: "template literals cannot be used as macro arguments",
          start: substitution.start,
          end: substitution.end,
        });
        return invalidArg(raw, segment);
      }

      if (parsed.error) reportParseError(report, parsed.error);
      return invalidArg(raw, segment);
    }
    report(
      { severity: "error", code: "unterminated-backtick", message: "unterminated backtick expression", start: segment.start, end: segment.end },
    );
    return invalidArg(raw, segment);
  }

  if (isSimpleBareWord(raw)) return stringArg(source, segment);

  const parsed = parseStrictExpression(source, segment.start, segment.end);
  if (parsed.expr) {
    return { kind: "expr", node: parsed.expr, raw, start: segment.start, end: segment.end };
  }

  if (looksLikeExpression(raw)) {
    if (parsed.error) reportParseError(report, parsed.error);
    return invalidArg(raw, segment);
  }

  return stringArg(source, segment);
}

/** Parses a macro tag's arguments according to the macro's argument mode. */
export function parseMacroArgs(source: string, shape: TagShape, report: Report): MacroArg[] {
  const raw = shape.rawArgs;
  if (raw === "") return [];

  const name = shape.name.toLowerCase();
  if (OPAQUE_MACROS.has(name)) return [];

  const span: Span = { start: shape.argsStart, end: shape.argsEnd };

  if (SINGLE_EXPRESSION_MACROS.has(name)) {
    return [expressionArg(source, span, report)];
  }

  // Container macros and unknown macros accept a list of arguments. A leading
  // link literal is kept whole, even though it contains spaces.
  if (raw.startsWith("[[")) {
    const close = scanBalancedMarkup(source, span.start, span.end);
    if (close !== null && isOnlyWhitespace(source, close, span.end)) {
      const parsed = parseLinkLiteral(source, span.start, span.end, report);
      if (parsed !== null) {
        return [
          {
            kind: "link",
            node: parsed.literal,
            raw,
            start: span.start,
            end: parsed.end,
          },
        ];
      }
    }
  }

  return splitTopLevelWhitespace(source, span.start, span.end).map((segment) =>
    parseArgSegment(source, segment, report),
  );
}
