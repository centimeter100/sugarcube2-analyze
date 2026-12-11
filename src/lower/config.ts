import type { CommentNode, Node, Passage } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import { error, warning } from "../diagnostics.js";
import type { PassageConfig } from "./ir.js";

type Report = (diagnostic: Diagnostic) => void;

const KNOWN_FIELDS: ReadonlySet<string> = new Set(["require", "effect"]);

/**
 * Returns the comment block at the start of a passage, skipping whitespace-only
 * text nodes. Any other node terminates the block.
 */
export function collectLeadingComments(body: Node[]): CommentNode[] {
  const comments: CommentNode[] = [];

  for (const node of body) {
    if (node.kind === "comment") {
      comments.push(node);
      continue;
    }
    if (node.kind === "text" && node.text.trim() === "") continue;
    break;
  }

  return comments;
}

/**
 * Parses a passage's leading `/% ... %/` comment as JSON config.
 *
 * Only the first comment is considered. A non-`twine1` first comment means the
 * passage has no config, even if a later `/% %/` comment exists. Malformed JSON
 * is ignored silently; valid JSON that is not an object produces a warning.
 */
export function parsePassageConfig(passage: Passage, report: Report): PassageConfig | undefined {
  const comment = collectLeadingComments(passage.body)[0];
  if (!comment || comment.style !== "twine1") return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(comment.text);
  } catch {
    return undefined;
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    report(
      warning(
        "config-not-object",
        "passage config must be a JSON object",
        comment.start,
        comment.end,
      ),
    );
    return undefined;
  }

  const raw = parsed as Record<string, unknown>;
  const errors: Diagnostic[] = [];
  const localReport: Report = (diagnostic) => {
    errors.push(diagnostic);
    report(diagnostic);
  };

  for (const key of Object.keys(raw)) {
    if (!KNOWN_FIELDS.has(key)) {
      localReport(
        warning(
          "unknown-config-field",
          `unknown passage config field "${key}"`,
          comment.start,
          comment.end,
        ),
      );
    }
  }

  return {
    require: parseVars(raw["require"], "require", comment, localReport),
    effect: parseVars(raw["effect"], "effect", comment, localReport),
    comment,
    errors,
  };
}

function parseVars(
  value: unknown,
  field: "require" | "effect",
  comment: CommentNode,
  report: Report,
): string[] {
  if (value === undefined) return [];

  if (!Array.isArray(value)) {
    report(
      error(
        "invalid-config-field",
        `passage config field "${field}" must be an array of variable names`,
        comment.start,
        comment.end,
      ),
    );
    return [];
  }

  const vars: string[] = [];
  const seen = new Set<string>();

  for (const entry of value) {
    if (typeof entry !== "string") {
      report(
        error(
          "invalid-config-variable",
          `passage config field "${field}" must contain only strings`,
          comment.start,
          comment.end,
        ),
      );
      continue;
    }

    const source = entry.trim();
    if (source === "") {
      report(
        error(
          "invalid-config-variable",
          `empty variable name in passage config field "${field}"`,
          comment.start,
          comment.end,
        ),
      );
      continue;
    }

    const name = canonicalVariableName(source, true);
    if (name === null) {
      report(
        error(
          "invalid-config-variable",
          `invalid variable name "${source}" in passage config field "${field}"`,
          comment.start,
          comment.end,
        ),
      );
      continue;
    } else if (source.startsWith("_")) {
      report(
        warning(
          "local-config-variable",
          `variable name "${source}" starts with "_" which will be treat as a story variable "\$${source}"`,
          comment.start,
          comment.end
        )
      )
    }

    if (seen.has(name)) {
      report(
        warning(
          "duplicate-config-variable",
          `duplicate variable "${source}" in passage config field "${field}"`,
          comment.start,
          comment.end,
        ),
      );
      continue;
    }

    seen.add(name);
    vars.push(name);
  }

  return vars;
}

/**
 * Normalizes a user-provided variable name to its canonical `$name` form.
 *
 * Returns `null` for empty or otherwise invalid names. Used by both passage
 * configs and T3LT widget configs so the two never disagree on what counts as
 * a variable.
 */
export function canonicalVariableName(source: string, allowLocal: boolean = false): string | null {
  const trimmed = source.trim();
  if (trimmed === "") return null;

  const name = (trimmed.startsWith("$") || (allowLocal && trimmed.startsWith("_"))) 
    ? trimmed
    : `$${trimmed}`;
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name.substring(1)) ? name : null;
}
