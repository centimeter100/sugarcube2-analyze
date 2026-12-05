import type { Span } from "../ast.js";
import type { IncludeNode, LinkNode, LoweredFile } from "../lower/ir.js";
import { findCoreNode, spanContains } from "../lower/search.js";

/** A static passage name referenced by include / link syntax. */
export interface PassageReference {
  target: string;
  /** Source span of the target expression. */
  span: Span;
}

/**
 * Finds the static passage reference at `offset`.
 *
 * Only `<<include>>` and `<<link>>` / markup-link targets are considered.
 * Dynamic and external targets are ignored because they have no static passage
 * to jump to.
 */
export function findPassageReference(
  file: LoweredFile,
  offset: number,
): PassageReference | null {
  const node = findCoreNode(file, offset, null);
  if (node === null) return null;
  if (node.kind !== "include" && node.kind !== "link") return null;

  return targetReference(node, offset);
}

function targetReference(
  node: IncludeNode | LinkNode,
  offset: number,
): PassageReference | null {
  const span = node.targetSpan;

  if (node.target === null || span === undefined || !spanContains(span, offset)) {
    return null;
  }

  return { target: node.target, span };
}
