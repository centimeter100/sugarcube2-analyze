import type {
  CommentNode,
  LinkNode,
  MacroNode,
  Node,
  Passage,
  TextNode,
  TweeFile,
} from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import { error } from "../diagnostics.js";
import {
  findComment,
  findMacroTagEnd,
  findMatchingClose,
  findScriptClose,
  isImageMarkupStart,
  isLinkMarkupStart,
  readTagShape,
  scanBalancedMarkup,
  type TagShape,
} from "./scanner.js";
import { parseLinkLiteral } from "./link.js";
import {
  isContainerMacro,
  isSelfClosingMacro,
  parseMacroArgs,
} from "./macro.js";

type Report = (diagnostic: Diagnostic) => void;

interface Header {
  start: number;
  headerEnd: number;
  bodyStart: number;
  name: string;
  tags: string[];
}

export interface ParseResult {
  ast: TweeFile;
  diagnostics: Diagnostic[];
}

function splitTags(raw: string): string[] {
  const tags: string[] = [];
  let buffer = "";
  let quote: string | null = null;

  const flush = (): void => {
    const tag = buffer.trim();
    if (tag !== "") tags.push(tag);
    buffer = "";
  };

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quote !== null) {
      if (ch === "\\" && i + 1 < raw.length) {
        buffer += raw[i + 1] ?? "";
        i++;
      } else if (ch === quote) {
        quote = null;
      } else {
        buffer += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      flush();
      continue;
    }

    buffer += ch;
  }

  flush();
  return tags;
}

function parseHeaderText(text: string): { name: string; tags: string[] } {
  const match = /\[([^\]]*)\]\s*$/.exec(text);
  if (match) {
    return {
      name: text.slice(0, match.index).trim(),
      tags: splitTags(match[1] ?? ""),
    };
  }
  return { name: text.trim(), tags: [] };
}

function scanHeaders(source: string): Header[] {
  const headers: Header[] = [];
  let lineStart = 0;
  let first = true;

  while (lineStart <= source.length) {
    let lineEnd = source.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = source.length;

    let contentEnd = lineEnd;
    if (contentEnd > lineStart && source[contentEnd - 1] === "\r") contentEnd--;

    let checkStart = lineStart;
    if (first && source[checkStart] === "\uFEFF") checkStart++;

    if (source.startsWith("::", checkStart)) {
      const text = source.slice(checkStart + 2, contentEnd);
      const parsed = parseHeaderText(text);
      headers.push({
        start: checkStart,
        headerEnd: contentEnd,
        bodyStart: lineEnd < source.length ? lineEnd + 1 : lineEnd,
        name: parsed.name,
        tags: parsed.tags,
      });
    }

    if (lineEnd === source.length) break;
    lineStart = lineEnd + 1;
    first = false;
  }

  return headers;
}

interface Frame {
  macro: MacroNode;
  parentBody: Node[];
  index: number;
  body: Node[];
}

class BodyParser {
  private readonly frames: Frame[] = [];
  private readonly report: Report;

  constructor(
    private readonly source: string,
    private readonly start: number,
    private readonly end: number,
    diagnostics: Diagnostic[],
  ) {
    this.report = (diagnostic) => diagnostics.push(diagnostic);
    this.frames.push({
      macro: {
        kind: "macro",
        name: "",
        args: [],
        rawArgs: "",
        start,
        end: start,
      },
      parentBody: [],
      index: -1,
      body: [],
    });
  }

  parse(): Node[] {
    let i = this.start;
    let textStart = this.start;

    while (i < this.end) {
      const ch = this.source[i] ?? "";

      if (ch === "\\") {
        i += 2;
        continue;
      }

      const comment = findComment(this.source, i, this.end);
      if (comment) {
        this.flushText(textStart, i);
        const node: CommentNode = {
          kind: "comment",
          style: comment.style,
          text: this.source.slice(comment.contentStart, comment.contentEnd),
          contentStart: comment.contentStart,
          start: comment.start,
          end: comment.end,
        };
        this.currentBody().push(node);
        if (!comment.terminated) {
          this.report(
            error(
              "unterminated-comment",
              `unterminated ${comment.style} comment`,
              comment.start,
              comment.end,
            ),
          );
        }
        i = comment.end;
        textStart = i;
        continue;
      }

      if (this.source.startsWith("<<", i)) {
        this.flushText(textStart, i);
        i = this.handleMacro(i);
        textStart = i;
        continue;
      }

      if (isLinkMarkupStart(this.source, i)) {
        this.flushText(textStart, i);
        const parsed = parseLinkLiteral(this.source, i, this.end, this.report);
        if (parsed === null) {
          this.appendText(i, this.end);
          i = this.end;
        } else {
          const node: LinkNode = {
            kind: "link",
            link: parsed.literal,
            start: i,
            end: parsed.end,
          };
          this.currentBody().push(node);
          i = parsed.end;
        }
        textStart = i;
        continue;
      }

      if (isImageMarkupStart(this.source, i)) {
        this.flushText(textStart, i);
        const close = scanBalancedMarkup(this.source, i, this.end);
        if (close === null) {
          this.report(error("unterminated-image", "unterminated image markup", i, this.end));
          this.appendText(i, this.end);
          i = this.end;
        } else {
          this.appendText(i, close);
          i = close;
        }
        textStart = i;
        continue;
      }

      i++;
    }

    this.flushText(textStart, this.end);
    this.closeUnclosedFrames();
    return this.frames[0]!.body;
  }

  private currentFrame(): Frame {
    return this.frames[this.frames.length - 1]!;
  }

  private currentBody(): Node[] {
    return this.currentFrame().body;
  }

  private flushText(from: number, to: number): void {
    if (from < to) this.appendText(from, to);
  }

  private appendText(from: number, to: number): void {
    const text = this.source.slice(from, to);
    if (text === "") return;
    const body = this.currentBody();
    const previous = body[body.length - 1];
    if (previous?.kind === "text" && previous.end === from) {
      previous.text += text;
      previous.end = to;
      return;
    }
    const node: TextNode = { kind: "text", text, start: from, end: to };
    body.push(node);
  }

  private handleMacro(start: number): number {
    const tagEnd = findMacroTagEnd(this.source, start + 2, this.end);
    if (tagEnd === null) {
      this.report(error("unterminated-macro", "unterminated macro tag", start, this.end));
      this.appendText(start, this.end);
      return this.end;
    }

    const shape = readTagShape(this.source, start, tagEnd);
    if (shape === null) {
      this.report(error("invalid-macro-tag", "invalid macro tag", start, tagEnd));
      return tagEnd;
    }

    if (shape.kind === "close") {
      this.handleClose(shape, start, tagEnd);
      return tagEnd;
    }

    const lower = shape.name.toLowerCase();

    if (lower === "script") {
      const close = findScriptClose(this.source, tagEnd, this.end);
      const macroEnd = close?.end ?? this.end;
      if (close === null) {
        this.report(error("unterminated-script", "unterminated <<script>> block", start, this.end));
      }
      this.currentBody().push(this.makeMacro(shape, start, macroEnd, []));
      return macroEnd;
    }

    if (lower === "for" || lower === "switch") {
      const close = findMatchingClose(this.source, tagEnd, this.end, lower);
      const macroEnd = close?.end ?? this.end;
      if (close === null) {
        this.report(
          error("unterminated-macro", `unterminated <<${shape.name}>> block`, start, this.end),
        );
      }
      this.currentBody().push(this.makeMacro(shape, start, macroEnd, []));
      return macroEnd;
    }

    const args = parseMacroArgs(this.source, shape, this.report);
    const macro = this.makeMacro(shape, start, tagEnd, args);

    if (isSelfClosingMacro(lower)) {
      this.currentBody().push(macro);
      return tagEnd;
    }

    if (!isContainerMacro(lower)) {
      // Unknown macros are SugarCube widget calls. Widgets are invoked without
      // a closing tag, so treat them as self-closing.
      this.currentBody().push(macro);
      return tagEnd;
    }

    const parent = this.currentBody();
    parent.push(macro);
    this.frames.push({
      macro,
      parentBody: parent,
      index: parent.length - 1,
      body: [],
    });
    return tagEnd;
  }

  private makeMacro(shape: TagShape, start: number, end: number, args: MacroNode["args"]): MacroNode {
    return {
      kind: "macro",
      name: shape.name,
      args,
      rawArgs: shape.rawArgs,
      start,
      end,
    };
  }

  private handleClose(shape: TagShape, closeStart: number, closeEnd: number): void {
    const name = shape.name.toLowerCase();
    let matchIndex = -1;

    for (let i = this.frames.length - 1; i >= 1; i--) {
      const frame = this.frames[i]!;
      if (frame.macro.name.toLowerCase() === name) {
        matchIndex = i;
        break;
      }
    }

    if (matchIndex === -1) {
      this.report(
        error(
          "unexpected-closing-tag",
          `unexpected closing tag <</${shape.name}>>`,
          closeStart,
          closeEnd,
        ),
      );
      return;
    }

    for (let i = this.frames.length - 1; i > matchIndex; i--) {
      const frame = this.frames[i]!;
      this.report(
        error(
          "closing-tag-mismatch",
          `closing tag <</${shape.name}>> does not match <<${frame.macro.name}>>`,
          closeStart,
          closeEnd,
        ),
      );
      this.collapse(frame);
    }

    const frame = this.frames[matchIndex]!;
    frame.macro.body = frame.body;
    frame.macro.end = closeEnd;
    this.frames.length = matchIndex;
  }

  private collapse(frame: Frame): void {
    frame.macro.body = undefined;
    frame.parentBody.splice(frame.index + 1, 0, ...frame.body);
  }

  private closeUnclosedFrames(): void {
    for (let i = this.frames.length - 1; i >= 1; i--) {
      const frame = this.frames[i]!;
      this.report(
        error(
          "unclosed-macro",
          `macro <<${frame.macro.name}>> is not closed`,
          frame.macro.start,
          frame.macro.end,
        ),
      );
      this.collapse(frame);
    }
    this.frames.length = 1;
  }
}

function parsePassages(source: string, diagnostics: Diagnostic[]): Passage[] {
  const headers = scanHeaders(source);
  return headers.map((header, index) => {
    const next = headers[index + 1];
    const end = next ? next.start : source.length;
    const body = new BodyParser(source, header.bodyStart, end, diagnostics).parse();
    return {
      name: header.name,
      tags: header.tags,
      body,
      start: header.start,
      end,
    } satisfies Passage;
  });
}

/** Parses a `.twee` source file into a Twee AST without throwing. */
export function parse(source: string): ParseResult {
  const diagnostics: Diagnostic[] = [];
  const passages = parsePassages(source, diagnostics);
  return {
    ast: { start: 0, end: source.length, passages },
    diagnostics,
  };
}
