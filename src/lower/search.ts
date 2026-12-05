import type { Span } from "../ast.js";
import type { CoreNode, LoweredFile } from "./ir.js";

export type CoreNodeKind = CoreNode["kind"];
export type CoreNodeOfKind<K extends CoreNodeKind> = Extract<CoreNode, { kind: K }>;

/**
 * Finds the deepest core node that contains `offset` and has the requested
 * kind. Passing `null` matches any kind.
 *
 * The returned node is the first match in document order when several nodes at
 * the same depth match. Conditions are not core nodes, so an offset inside an
 * `<<if>>` condition resolves to the enclosing branch rather than to a variable
 * use.
 */
export function findCoreNode<K extends CoreNodeKind>(
  file: LoweredFile,
  offset: number,
  kind: K,
): CoreNodeOfKind<K> | null;
export function findCoreNode(
  file: LoweredFile,
  offset: number,
  kind: null,
): CoreNode | null;
export function findCoreNode(
  file: LoweredFile,
  offset: number,
  kind: CoreNodeKind | null,
): CoreNode | null;
export function findCoreNode(
  file: LoweredFile,
  offset: number,
  kind: CoreNodeKind | null,
): CoreNode | null {
  let best: CoreNode | null = null;
  let bestDepth = -1;

  const visit = (node: CoreNode, depth: number): void => {
    if (!spanContains(node, offset)) return;

    if ((kind === null || node.kind === kind) && depth > bestDepth) {
      best = node;
      bestDepth = depth;
    }

    for (const child of childNodes(node)) visit(child, depth + 1);
  };

  for (const passage of file.passages) {
    for (const node of passage.body) visit(node, 0);
  }

  return best;
}

/**
 * True when `offset` falls inside the span, including both endpoints.
 *
 * The end is inclusive so go-to-definition still works when the caret sits
 * immediately after a passage name.
 */
export function spanContains(span: Span, offset: number): boolean {
  return offset >= span.start && offset <= span.end;
}

function childNodes(node: CoreNode): CoreNode[] {
  switch (node.kind) {
    case "branch":
      return [...node.arms.flatMap(([, body]) => body), ...(node.else ?? [])];

    case "link":
      return [...(node.body ?? []), ...(node.setter ?? [])];

    default:
      return [];
  }
}
