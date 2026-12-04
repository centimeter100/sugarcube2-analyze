import type { Expression, Pattern } from "estree";
import type {
  Expr,
  LinkLiteral,
  LinkNode as AstLinkNode,
  MacroArg,
  MacroNode,
  Node,
  Span,
} from "../ast.js";
import type {
  BranchArm,
  BranchNode,
  Cond,
  CoreNode,
  DefNode,
  IncludeNode,
  KillNode,
  LinkNode as LinkUsageNode,
  MacroCallNode,
  VarRef,
} from "./ir.js";
import { isTrackedVariable, lowerCond } from "./cond.js";
import { isContainerMacro, isSelfClosingMacro } from "../parser/macro.js";

interface TargetInfo {
  target: string | null;
  dynamic: boolean;
  targetSpan?: Span;
}

const NONE_TARGET: TargetInfo = { target: null, dynamic: false };

/** Containers whose body runs when the player clicks, like `<<link>>`. */
const DEFERRED_CONTAINERS: ReadonlySet<string> = new Set([
  "button",
  "linkappend",
  "linkprepend",
  "linkreplace",
]);

/**
 * Lowers a passage body to the core data-flow IR.
 *
 * Text, comments, opaque macros (`script` / `run` / `for` / `switch`), widget
 * definitions and known macros without data-flow meaning are dropped. Unknown
 * widget calls are preserved as black-box `macro` nodes.
 */
export function lowerNodes(nodes: Node[]): CoreNode[] {
  const out: CoreNode[] = [];
  for (const node of nodes) {
    if (node.kind === "link") {
      out.push(lowerLinkNode(node));
    } else if (node.kind === "macro") {
      out.push(...lowerMacro(node));
    }
  }
  return out;
}

function lowerMacro(macro: MacroNode): CoreNode[] {
  const name = macro.name.toLowerCase();

  switch (name) {
    case "set":
      return lowerSet(macro);
    case "unset":
      return lowerUnset(macro);
    case "if":
      return [lowerIfChain(macro)];
    case "include":
      return [lowerInclude(macro)];
    case "link":
      return [lowerLinkMacro(macro)];
    case "script":
    case "run":
    case "for":
    case "switch":
    case "widget":
    case "elseif":
    case "else":
      return [];
    default:
      if (DEFERRED_CONTAINERS.has(name)) return [lowerDeferredContainer(macro)];
      if (isContainerMacro(name)) return macro.body ? lowerNodes(macro.body) : [];
      if (isSelfClosingMacro(name)) return [];
      return [lowerMacroCall(macro)];
  }
}

function lowerMacroCall(macro: MacroNode): MacroCallNode {
  return {
    kind: "macro",
    name: macro.name,
    rawArgs: macro.rawArgs,
    start: macro.start,
    end: macro.end,
  };
}

// ---------------------------------------------------------------------------
// def / kill
// ---------------------------------------------------------------------------

function lowerSet(macro: MacroNode): CoreNode[] {
  const arg = macro.args[0];
  if (!arg || arg.kind !== "expr") return [];
  return lowerAssignment(arg.node);
}

function lowerUnset(macro: MacroNode): CoreNode[] {
  const arg = macro.args[0];
  if (!arg || arg.kind !== "expr") return [];
  return lowerKill(arg.node);
}

function lowerAssignment(expr: Expr): CoreNode[] {
  switch (expr.type) {
    case "SequenceExpression":
      return expr.expressions.flatMap((item) => lowerAssignment(item));

    case "AssignmentExpression": {
      const variable = rootVarRef(expr.left);
      return variable ? [makeDef([variable], expr.start, expr.end)] : [];
    }

    case "UpdateExpression": {
      const variable = rootVarRef(expr.argument);
      return variable ? [makeDef([variable], expr.start, expr.end)] : [];
    }

    default:
      return [];
  }
}

function lowerKill(expr: Expr): CoreNode[] {
  if (expr.type === "SequenceExpression") {
    return expr.expressions.flatMap((item) => lowerKill(item));
  }

  const variable = rootVarRef(expr);
  return variable ? [makeKill([variable], expr.start, expr.end)] : [];
}

function makeDef(vars: VarRef[], start: number, end: number): DefNode {
  return { kind: "def", vars, start, end };
}

function makeKill(vars: VarRef[], start: number, end: number): KillNode {
  return { kind: "kill", vars, start, end };
}

function rootVarRef(node: Expression | Pattern): VarRef | null {
  switch (node.type) {
    case "Identifier":
      return isTrackedVariable(node.name)
        ? { name: node.name, start: node.start, end: node.end }
        : null;

    case "MemberExpression":
      return node.object.type === "Super" ? null : rootVarRef(node.object);

    case "ChainExpression":
      return rootVarRef(node.expression);

    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// if / elseif / else
// ---------------------------------------------------------------------------

function lowerIfChain(macro: MacroNode): BranchNode {
  const arms: BranchArm[] = [];
  let cond = condFromMacro(macro);
  let nodes = macro.body ?? [];
  let elseBody: CoreNode[] | undefined;

  for (;;) {
    const { body, tag } = splitArm(nodes);
    arms.push([cond, lowerNodes(body)]);

    if (!tag) break;

    if (tag.name.toLowerCase() === "elseif") {
      cond = condFromMacro(tag);
      nodes = nodes.slice(body.length + 1);
      continue;
    }

    elseBody = lowerNodes(nodes.slice(body.length + 1));
    break;
  }

  return {
    kind: "branch",
    arms,
    ...(elseBody ? { else: elseBody } : {}),
    start: macro.start,
    end: macro.end,
  };
}

/** Splits an arm body from the `elseif` / `else` tag that follows it. */
function splitArm(nodes: Node[]): { body: Node[]; tag?: MacroNode } {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.kind !== "macro") continue;
    const name = node.name.toLowerCase();
    if (name === "elseif" || name === "else") {
      return { body: nodes.slice(0, index), tag: node };
    }
  }
  return { body: nodes };
}

function condFromMacro(macro: MacroNode): Cond {
  const arg = macro.args[0];
  return arg && arg.kind === "expr" ? lowerCond(arg.node) : { kind: "unknown" };
}

// ---------------------------------------------------------------------------
// include / link
// ---------------------------------------------------------------------------

function lowerInclude(macro: MacroNode): IncludeNode {
  const info = targetInfoFromArg(macro.args[0]);
  return {
    kind: "include",
    ...info,
    start: macro.start,
    end: macro.end,
  };
}

function lowerLinkMacro(macro: MacroNode): LinkUsageNode {
  let info: TargetInfo = NONE_TARGET;
  let setter: CoreNode[] | undefined;

  const first = macro.args[0];
  if (first?.kind === "link") {
    info = targetInfoFromLiteral(first.node);
    setter = nonEmpty(lowerSetter(first.node.setter));
  } else if (first?.kind === "expr") {
    const second = macro.args[1];
    if (second?.kind === "expr") {
      info = targetInfoFromExpr(second.node);
    } else if (second?.kind === "link") {
      info = targetInfoFromLiteral(second.node);
    }
  }

  return {
    kind: "link",
    ...info,
    body: nonEmpty(lowerNodes(macro.body ?? [])),
    setter,
    start: macro.start,
    end: macro.end,
  };
}

function lowerLinkNode(node: AstLinkNode): LinkUsageNode {
  return {
    kind: "link",
    ...targetInfoFromLiteral(node.link),
    setter: nonEmpty(lowerSetter(node.link.setter)),
    start: node.start,
    end: node.end,
  };
}

function lowerDeferredContainer(macro: MacroNode): LinkUsageNode {
  return {
    kind: "link",
    target: null,
    dynamic: false,
    body: nonEmpty(lowerNodes(macro.body ?? [])),
    start: macro.start,
    end: macro.end,
  };
}

function lowerSetter(exprs: Expr[] | undefined): CoreNode[] {
  const out: CoreNode[] = [];
  for (const expr of exprs ?? []) out.push(...lowerAssignment(expr));
  return out;
}

function targetInfoFromArg(arg: MacroArg | undefined): TargetInfo {
  if (!arg) return NONE_TARGET;
  if (arg.kind === "link") return targetInfoFromLiteral(arg.node);
  if (arg.kind === "expr") return targetInfoFromExpr(arg.node);
  return NONE_TARGET;
}

function targetInfoFromLiteral(literal: LinkLiteral): TargetInfo {
  return literal.external ? NONE_TARGET : targetInfoFromExpr(literal.target);
}

function targetInfoFromExpr(expr: Expr | undefined): TargetInfo {
  if (!expr) return NONE_TARGET;
  if (expr.type === "Literal" && typeof expr.value === "string") {
    return { target: expr.value, dynamic: false, targetSpan: spanOf(expr) };
  }
  return { target: null, dynamic: true, targetSpan: spanOf(expr) };
}

function spanOf(span: Span): Span {
  return { start: span.start, end: span.end };
}

function nonEmpty<T>(items: T[]): T[] | undefined {
  return items.length > 0 ? items : undefined;
}
