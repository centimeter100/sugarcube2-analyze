import type { Span } from "../ast.js";

export interface PrettyOptions {
  /** Append `[start..end)` to every printable node. Defaults to `false`. */
  spans?: boolean;
  /** Maximum length of text / raw strings before truncation. Defaults to 80. */
  maxLength?: number;
  /** Include plain text nodes in AST output. Defaults to `true`. */
  text?: boolean;
}

const DEFAULT_MAX_LENGTH = 80;

/** Shared line-oriented formatter used by the AST and IR printers. */
export class PrettyPrinter {
  private readonly lines: string[] = [];
  private readonly options: PrettyOptions;

  constructor(options: PrettyOptions = {}) {
    this.options = options;
  }

  line(depth: number, text: string): void {
    this.lines.push(`${"  ".repeat(depth)}${text}`);
  }

  finish(): string {
    return this.lines.join("\n");
  }

  span(node: Span): string {
    return this.options.spans ? ` [${node.start}..${node.end})` : "";
  }

  quote(value: string): string {
    return JSON.stringify(truncate(value, this.options.maxLength ?? DEFAULT_MAX_LENGTH));
  }

  get includeText(): boolean {
    return this.options.text !== false;
  }
}

function truncate(value: string, maxLength: number): string {
  if (!Number.isFinite(maxLength) || value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength))}…`;
}
