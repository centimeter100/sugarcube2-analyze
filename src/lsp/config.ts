import { parseDocument } from "yaml";
import type { Span } from "../ast.js";
import type { Diagnostic, Severity } from "../diagnostics.js";
import { canonicalVariableName } from "../lower/config.js";
import type { TwineVar, WidgetConfig } from "../lower/ir.js";

/**
 * A diagnostic produced while reading a T3LT config file.
 *
 * `filename` is the filesystem path of the config that produced the diagnostic.
 * The workspace layer uses it to map the diagnostic back to a file URI.
 */
export interface ConfigDiagnostic extends Diagnostic {
  filename?: string;
}

export interface T3ltConfigResult {
  /** Filesystem path of the config file, when known. */
  filename?: string;
  widgets: Record<string, WidgetConfig>;
  diagnostics: ConfigDiagnostic[];
}

export interface MergedT3ltConfig {
  widgets: Record<string, WidgetConfig>;
  diagnostics: ConfigDiagnostic[];
}

const MAX_ALIAS_COUNT = 100;

/**
 * Parses a T3LT `*.twee-config.{json,yaml,yml}` file.
 *
 * Only `sugarcube-2.macros.<name>.effect` is interpreted. All other T3LT
 * fields are ignored, and JSON is handled by the same YAML parser because JSON
 * is a subset of YAML.
 */
export function parseT3ltConfig(source: string, filename?: string): T3ltConfigResult {
  const diagnostics: ConfigDiagnostic[] = [];
  const report = (
    severity: Severity,
    code: string,
    message: string,
    span: Span,
  ): void => {
    diagnostics.push({
      severity,
      code,
      message,
      start: span.start,
      end: span.end,
      filename,
    });
  };

  const document = parseDocument(source, { merge: true });

  for (const error of document.errors) {
    report(
      "error",
      "t3lt-config-parse-error",
      error.message,
      offsetSpan(error.pos, source.length),
    );
  }

  if (document.errors.length > 0) {
    return { filename, widgets: {}, diagnostics };
  }

  let root: unknown;
  try {
    root = document.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
  } catch (error) {
    report(
      "error",
      "t3lt-config-parse-error",
      error instanceof Error ? error.message : String(error),
      { start: 0, end: source.length },
    );
    return { filename, widgets: {}, diagnostics };
  }

  if (!isRecord(root)) {
    report(
      "warning",
      "t3lt-config-not-object",
      "T3LT config must be an object",
      { start: 0, end: source.length },
    );
    return { filename, widgets: {}, diagnostics };
  }

  const sugarcube = root["sugarcube-2"];
  if (sugarcube === undefined || sugarcube === null) {
    return { filename, widgets: {}, diagnostics };
  }
  if (!isRecord(sugarcube)) {
    report(
      "warning",
      "t3lt-config-invalid-sugarcube",
      '"sugarcube-2" must be an object',
      nodeSpan(document.getIn(["sugarcube-2"], true), source.length),
    );
    return { filename, widgets: {}, diagnostics };
  }

  const macros = sugarcube["macros"];
  if (macros === undefined || macros === null) {
    return { filename, widgets: {}, diagnostics };
  }
  if (!isRecord(macros)) {
    report(
      "warning",
      "t3lt-config-invalid-macros",
      '"sugarcube-2.macros" must be an object',
      nodeSpan(document.getIn(["sugarcube-2", "macros"], true), source.length),
    );
    return { filename, widgets: {}, diagnostics };
  }

  const widgets: Record<string, WidgetConfig> = {};

  for (const [name, rawDefinition] of Object.entries(macros)) {
    const definitionSpan = nodeSpan(
      document.getIn(["sugarcube-2", "macros", name], true),
      source.length,
    );

    if (!isRecord(rawDefinition)) {
      report(
        "warning",
        "t3lt-config-invalid-widget",
        `widget "${name}" definition must be an object`,
        definitionSpan,
      );
      continue;
    }

    const rawEffect = rawDefinition["effect"];
    if (rawEffect === undefined) continue;

    const effectSpan = nodeSpan(
      document.getIn(["sugarcube-2", "macros", name, "effect"], true),
      source.length,
    );

    if (!Array.isArray(rawEffect)) {
      report(
        "error",
        "t3lt-config-invalid-effect",
        `widget "${name}" effect must be an array of variable names`,
        effectSpan,
      );
      continue;
    }

    const effect: TwineVar[] = [];
    const seen = new Set<TwineVar>();

    for (const entry of rawEffect) {
      if (typeof entry !== "string") {
        report(
          "error",
          "t3lt-config-invalid-effect",
          `widget "${name}" effect must contain only strings`,
          effectSpan,
        );
        continue;
      }

      const variable = canonicalVariableName(entry, true);
      if (variable === null) {
        report(
          "error",
          "t3lt-config-invalid-effect",
          `invalid variable name "${entry}" in widget "${name}" effect`,
          effectSpan,
        );
        continue;
      }

      if (seen.has(variable)) {
        report(
          "warning",
          "t3lt-config-duplicate-effect",
          `duplicate variable "${entry}" in widget "${name}" effect`,
          effectSpan,
        );
        continue;
      }

      seen.add(variable);
      effect.push(variable);
    }

    widgets[name] = { effect };
  }

  return { filename, widgets, diagnostics };
}

/**
 * Merges configs from multiple files.
 *
 * Files are sorted by path so the result does not depend on filesystem order.
 * Duplicate widget names use last-wins, matching T3LT's own shallow merge, and
 * produce a warning on the winning file.
 */
export function mergeT3ltConfigs(results: T3ltConfigResult[]): MergedT3ltConfig {
  const sorted = [...results].sort((left, right) =>
    (left.filename ?? "").localeCompare(right.filename ?? ""),
  );

  const widgets: Record<string, WidgetConfig> = {};
  const diagnostics: ConfigDiagnostic[] = [];

  for (const result of sorted) {
    diagnostics.push(...result.diagnostics);

    for (const [name, config] of Object.entries(result.widgets)) {
      if (name in widgets) {
        diagnostics.push({
          severity: "warning",
          code: "t3lt-config-duplicate-widget",
          message: `widget "${name}" is defined in multiple config files; the definition from ${result.filename ?? "<unknown>"} wins`,
          start: 0,
          end: 0,
          filename: result.filename,
        });
      }

      widgets[name] = config;
    }
  }

  return { widgets, diagnostics };
}

/** Whether a path is a T3LT config file (`*.twee-config.{json,yaml,yml}`). */
export function isT3ltConfigFile(filename: string): boolean {
  return /\.twee-config\.(?:json|yaml|yml)$/.test(filename);
}

/** Whether a path is a Twee source file (`.twee` or `.tw`). */
export function isTweeFile(filename: string): boolean {
  return /\.(?:twee|tw)$/.test(filename);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function offsetSpan(pos: readonly [number, number], sourceLength: number): Span {
  const start = clampOffset(pos[0], sourceLength);
  const end = clampOffset(pos[1] > start ? pos[1] : start + 1, sourceLength);
  return { start, end };
}

function nodeSpan(node: unknown, sourceLength: number): Span {
  if (node !== null && typeof node === "object" && "range" in node) {
    const range = (node as { range?: readonly number[] | null }).range;
    if (range != null && range.length >= 2) {
      return offsetSpan([range[0] ?? 0, range[1] ?? 0], sourceLength);
    }
  }

  return { start: 0, end: sourceLength };
}

function clampOffset(offset: number, sourceLength: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(0, Math.min(Math.trunc(offset), sourceLength));
}
