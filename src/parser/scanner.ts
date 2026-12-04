import type { CommentStyle, Span } from "../ast.js";

export function isWhitespaceChar(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

export function trimSpan(source: string, start: number, end: number): Span {
  let s = start;
  let e = end;
  while (s < e && isWhitespaceChar(source[s] ?? "")) s++;
  while (e > s && isWhitespaceChar(source[e - 1] ?? "")) e--;
  return { start: s, end: e };
}

export function isOnlyWhitespace(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (!isWhitespaceChar(source[i] ?? "")) return false;
  }
  return true;
}

/** Skips a single- or double-quoted string. `start` must point at the quote. */
export function skipQuoted(source: string, start: number, end: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < end) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    i++;
    if (ch === quote) return i;
  }
  return end;
}

function skipTemplateExpression(source: string, start: number, end: number): number {
  let depth = 1;
  let i = start;
  while (i < end && depth > 0) {
    const ch = source[i] ?? "";
    if (ch === '"' || ch === "'") {
      i = skipQuoted(source, i, end);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(source, i, end);
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    i++;
  }
  return i;
}

/** Skips a template literal. `start` must point at the opening backtick. */
export function skipTemplate(source: string, start: number, end: number): number {
  let i = start + 1;
  while (i < end) {
    const ch = source[i] ?? "";
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && source[i + 1] === "{") {
      i = skipTemplateExpression(source, i + 2, end);
      continue;
    }
    i++;
  }
  return end;
}

/** Skips a regular expression literal. `start` must point at the opening slash. */
export function skipRegex(source: string, start: number, end: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < end) {
    const ch = source[i] ?? "";
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return i;
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      i++;
      while (i < end && /[a-z]/i.test(source[i] ?? "")) i++;
      return i;
    }
    i++;
  }
  return end;
}

/**
 * Whether a `/` at this point can begin a regex. `previous` is the last
 * non-whitespace character seen before the slash.
 */
export function isRegexStart(previous: string): boolean {
  return (
    previous === "" ||
    previous === "(" ||
    previous === "[" ||
    previous === "{" ||
    previous === "," ||
    previous === ";" ||
    previous === ":" ||
    previous === "=" ||
    previous === "!" ||
    previous === "&" ||
    previous === "|" ||
    previous === "?" ||
    previous === "+" ||
    previous === "-" ||
    previous === "*" ||
    previous === "%" ||
    previous === "^" ||
    previous === "~" ||
    previous === "<" ||
    previous === ">"
  );
}

export interface CommentScan extends Span {
  style: CommentStyle;
  contentStart: number;
  contentEnd: number;
  terminated: boolean;
}

/** Finds one of the supported comment forms at `start`. */
export function findComment(source: string, start: number, end: number): CommentScan | null {
  const style: CommentStyle | null = source.startsWith("/*", start)
    ? "block"
    : source.startsWith("/%", start)
      ? "twine1"
      : source.startsWith("<!--", start)
        ? "html"
        : null;
  if (style === null) return null;

  const openLength = style === "block" ? 2 : style === "twine1" ? 2 : 4;
  const close = style === "block" ? "*/" : style === "twine1" ? "%/" : "-->";
  const contentStart = start + openLength;
  const closeIndex = source.indexOf(close, contentStart);
  const terminated = closeIndex !== -1 && closeIndex + close.length <= end;
  const contentEnd = terminated ? closeIndex : end;
  return {
    style,
    start,
    end: terminated ? closeIndex + close.length : end,
    contentStart,
    contentEnd,
    terminated,
  };
}

/**
 * Scans a balanced square-bracket construct. `start` must point at the opening
 * `[`. Returns the index just past the matching `]`, or null when unterminated.
 */
export function scanBalancedMarkup(source: string, start: number, end: number): number | null {
  if (source[start] !== "[") return null;
  let depth = 0;
  let i = start;
  while (i < end) {
    const ch = source[i] ?? "";
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i + 1;
      if (depth < 0) return i + 1;
    }
    i++;
  }
  return null;
}

export function isLinkMarkupStart(source: string, start: number): boolean {
  return source.startsWith("[[", start);
}

const IMAGE_START_RE = /^\[(?:<>|<|>)?img\[/;

export function isImageMarkupStart(source: string, start: number): boolean {
  return IMAGE_START_RE.test(source.slice(start, start + 8));
}

/**
 * Finds the `>>` that closes a macro tag. Skips quoted strings, template
 * literals, regex literals, block comments, and bracket markup.
 */
export function findMacroTagEnd(source: string, start: number, end: number): number | null {
  let i = start;
  let previous = "";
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

    // The leading slash of a closing tag (`<</if>>`) is not a regex.
    if (ch === "/" && source.slice(start, i).trim() === "" && /[A-Za-z]/.test(source[i + 1] ?? "")) {
      previous = ch;
      i++;
      continue;
    }

    if (ch === "/" && source[i + 1] !== "/" && isRegexStart(previous)) {
      i = skipRegex(source, i, end);
      previous = ch;
      continue;
    }

    if (ch === "[" && (isLinkMarkupStart(source, i) || isImageMarkupStart(source, i))) {
      const close = scanBalancedMarkup(source, i, end);
      if (close !== null) {
        i = close;
        previous = "]";
        continue;
      }
    }

    if (ch === ">" && source[i + 1] === ">") return i + 2;

    if (!isWhitespaceChar(ch)) previous = ch;
    i++;
  }
  return null;
}

/** Finds the literal `<</script>>` closing tag. */
export function findScriptClose(source: string, start: number, end: number): Span | null {
  const re = /<<\s*\/\s*script\s*>>/gi;
  re.lastIndex = start;
  const match = re.exec(source);
  if (!match) return null;
  const closeStart = match.index;
  const closeEnd = closeStart + match[0].length;
  if (closeStart < start || closeEnd > end) return null;
  return { start: closeStart, end: closeEnd };
}

export interface TagShape {
  kind: "open" | "close";
  /** Macro name exactly as written. */
  name: string;
  nameStart: number;
  nameEnd: number;
  argsStart: number;
  argsEnd: number;
  rawArgs: string;
  /** Start of the tag including `<<`. */
  start: number;
  /** End of the tag including `>>`. */
  end: number;
}

/** Reads the shape of a macro tag without parsing its arguments. */
export function readTagShape(source: string, start: number, end: number): TagShape | null {
  if (!source.startsWith("<<", start) || end < start + 4 || !source.slice(end - 2, end).startsWith(">>")) {
    return null;
  }

  const innerStart = start + 2;
  const innerEnd = end - 2;
  const trimmed = trimSpan(source, innerStart, innerEnd);
  if (trimmed.start >= trimmed.end) return null;

  if (source[trimmed.start] === "/") {
    const nameSpan = trimSpan(source, trimmed.start + 1, trimmed.end);
    if (nameSpan.start >= nameSpan.end) return null;
    const name = source.slice(nameSpan.start, nameSpan.end);
    return {
      kind: "close",
      name,
      nameStart: nameSpan.start,
      nameEnd: nameSpan.end,
      argsStart: nameSpan.end,
      argsEnd: nameSpan.end,
      rawArgs: "",
      start,
      end,
    };
  }

  let nameEnd = trimmed.start;
  while (nameEnd < trimmed.end && !isWhitespaceChar(source[nameEnd] ?? "")) nameEnd++;
  const name = source.slice(trimmed.start, nameEnd);
  if (name === "") return null;

  const argsSpan = trimSpan(source, nameEnd, trimmed.end);
  return {
    kind: "open",
    name,
    nameStart: trimmed.start,
    nameEnd,
    argsStart: argsSpan.start,
    argsEnd: argsSpan.end,
    rawArgs: source.slice(argsSpan.start, argsSpan.end),
    start,
    end,
  };
}

/**
 * Finds the closing tag matching an opaque container such as `<<for>>` or
 * `<<switch>>`. Nested containers with the same name increment the depth.
 */
export function findMatchingClose(
  source: string,
  start: number,
  end: number,
  name: string,
): Span | null {
  const target = name.toLowerCase();
  let depth = 1;
  let i = start;

  while (i < end) {
    const ch = source[i] ?? "";

    if (ch === "\\") {
      i += 2;
      continue;
    }

    const comment = findComment(source, i, end);
    if (comment) {
      i = comment.end;
      continue;
    }

    if (ch === "[" && (isLinkMarkupStart(source, i) || isImageMarkupStart(source, i))) {
      const close = scanBalancedMarkup(source, i, end);
      if (close !== null) {
        i = close;
        continue;
      }
    }

    if (ch === "<" && source[i + 1] === "<") {
      const tagEnd = findMacroTagEnd(source, i + 2, end);
      if (tagEnd === null) return null;
      const shape = readTagShape(source, i, tagEnd);
      if (shape) {
        if (shape.kind === "open") {
          const lower = shape.name.toLowerCase();
          if (lower === "script") {
            const close = findScriptClose(source, tagEnd, end);
            i = close ? close.end : end;
            continue;
          }
          if (lower === target) depth++;
        } else if (shape.name.toLowerCase() === target) {
          depth--;
          if (depth === 0) return { start: i, end: tagEnd };
        }
      }
      i = tagEnd;
      continue;
    }

    i++;
  }
  return null;
}
