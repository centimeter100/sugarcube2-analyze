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
  SetterNode,
  UseNode,
  VarRef,
  VarUse,
} from "./ir.js";
import { isTrackedVariable, lowerCond } from "./cond.js";
import { collectTargetUses, collectVarUses } from "./uses.js";
import { isContainerMacro, isSelfClosingMacro } from "../parser/macro.js";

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
    uses: macroArgsUses(macro.args),
    start: macro.start,
    end: macro.end,
  };
}

// ---------------------------------------------------------------------------
// variable uses
// ---------------------------------------------------------------------------

/** Reads performed by macro arguments (expressions and link markup). */
function macroArgsUses(args: MacroArg[]): VarUse[] {
  return args.flatMap((arg) => {
    if (arg.kind === "expr") return collectVarUses(arg.node);
    if (arg.kind === "link") return linkLiteralUses(arg.node, true);
    return [];
  });
}

/** Reads performed by a link literal's text and target expressions. */
function linkTextTargetUses(literal: LinkLiteral): VarUse[] {
  const uses: VarUse[] = [];
  if (literal.text) uses.push(...collectVarUses(literal.text));
  if (literal.target) uses.push(...collectVarUses(literal.target));
  return uses;
}

/**
 * Reads performed by a link literal. Setters are included only when asked:
 * for `<<link>>` they are lowered separately as deferred nodes, but for an
 * unknown widget their timing is not modeled.
 */
function linkLiteralUses(literal: LinkLiteral, includeSetter: boolean): VarUse[] {
  const uses = linkTextTargetUses(literal);
  if (includeSetter && literal.setter) {
    for (const setter of literal.setter) uses.push(...collectVarUses(setter));
  }
  return uses;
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

function lowerAssignment(expr: Expr): SetterNode[] {
  switch (expr.type) {
    case "SequenceExpression":
      return expr.expressions.flatMap((item) => lowerAssignment(item));

    case "AssignmentExpression": {
      const variable = rootVarRef(expr.left);
      const uses = collectVarUses(expr);

      if (!variable) return uses.length > 0 ? [makeUse(uses, expr.start, expr.end)] : [];

      // `<<set $foo = null>>` explicitly clears the variable.
      if (expr.left.type === "Identifier" && expr.operator === "=" && isNullLiteral(expr.right)) {
        return [makeKill([variable], expr.start, expr.end, uses)];
      }

      return [makeDef([variable], expr.start, expr.end, uses)];
    }

    case "UpdateExpression": {
      const variable = rootVarRef(expr.argument);
      const uses = collectVarUses(expr);
      if (!variable) return uses.length > 0 ? [makeUse(uses, expr.start, expr.end)] : [];
      return [makeDef([variable], expr.start, expr.end, uses)];
    }

    default:
      return [];
  }
}

function lowerKill(expr: Expr): CoreNode[] {
  switch (expr.type) {
    case "SequenceExpression":
      return expr.expressions.flatMap((item) => lowerKill(item));

    case "Identifier":
      // Only a bare tracked variable is a real kill. `$obj.foo` / `$obj[$key]`
      // delete a member (SugarCube 2.37+), so the root stays defined.
      if (!isTrackedVariable(expr.name)) return [];

      return [
        makeKill(
          [{ name: expr.name, start: expr.start, end: expr.end }],
          expr.start,
          expr.end,
          [],
        ),
      ];

    default: {
      const uses = collectTargetUses(expr);
      return uses.length > 0 ? [makeUse(uses, expr.start, expr.end)] : [];
    }
  }
}

function isNullLiteral(expr: Expr): boolean {
  return expr.type === "Literal" && expr.value === null;
}

function makeDef(vars: VarRef[], start: number, end: number, uses: VarUse[]): DefNode {
  return { kind: "def", vars, uses, start, end };
}

function makeKill(vars: VarRef[], start: number, end: number, uses: VarUse[]): KillNode {
  return { kind: "kill", vars, uses, start, end };
}

function makeUse(uses: VarUse[], start: number, end: number): UseNode {
  return { kind: "use", uses, start, end };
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
  return arg && arg.kind === "expr" ? lowerCond(arg.node) : { kind: "unknown", uses: [] };
}

// ---------------------------------------------------------------------------
// include / link
// ---------------------------------------------------------------------------

function lowerInclude(macro: MacroNode): IncludeNode {
  const arg = macro.args[0];
  const target = targetFromArg(arg);
  const targetSpan = target === null ? undefined : targetSpanFromArg(arg);

  return {
    kind: "include",
    target,
    ...(targetSpan ? { targetSpan } : {}),
    uses: macroArgUses(arg),
    start: macro.start,
    end: macro.end,
  };
}

function macroArgUses(arg: MacroArg | undefined): VarUse[] {
  if (!arg) return [];
  if (arg.kind === "expr") return collectVarUses(arg.node);
  if (arg.kind === "link") return linkTextTargetUses(arg.node);
  return [];
}

function lowerLinkMacro(macro: MacroNode): LinkUsageNode {
  let target: string | null = null;
  let targetSpan: Span | undefined;
  let setter: SetterNode[] | undefined;
  const uses: VarUse[] = [];

  const first = macro.args[0];
  if (first?.kind === "link") {
    // SugarCube ignores setters in `<<link>>` link markup at runtime, but keep
    // them so analyze can report the unsupported syntax.
    target = targetFromLiteral(first.node);
    if (target !== null) targetSpan = targetSpanFromLiteral(first.node);
    setter = lowerSetter(first.node.setter);
    uses.push(...linkTextTargetUses(first.node));
  } else if (first?.kind === "expr") {
    uses.push(...collectVarUses(first.node));

    const second = macro.args[1];
    if (second?.kind === "expr") {
      target = targetFromExpr(second.node);
      if (target !== null) targetSpan = targetSpanFromExpr(second.node);
      uses.push(...collectVarUses(second.node));
    } else if (second?.kind === "link") {
      target = targetFromLiteral(second.node);
      if (target !== null) targetSpan = targetSpanFromLiteral(second.node);
      uses.push(...linkTextTargetUses(second.node));
    }
  }

  return {
    kind: "link",
    target,
    ...(targetSpan ? { targetSpan } : {}),
    uses,
    // Container links always carry a body array, even when it is empty.
    body: lowerNodes(macro.body ?? []),
    setter,
    start: macro.start,
    end: macro.end,
  };
}

function lowerLinkNode(node: AstLinkNode): LinkUsageNode {
  const target = targetFromLiteral(node.link);
  const targetSpan = target === null ? undefined : targetSpanFromLiteral(node.link);

  return {
    kind: "link",
    target,
    ...(targetSpan ? { targetSpan } : {}),
    uses: linkTextTargetUses(node.link),
    setter: lowerSetter(node.link.setter),
    start: node.start,
    end: node.end,
  };
}

function lowerDeferredContainer(macro: MacroNode): LinkUsageNode {
  return {
    kind: "link",
    target: null,
    uses: macroArgsUses(macro.args),
    body: lowerNodes(macro.body ?? []),
    start: macro.start,
    end: macro.end,
  };
}

function lowerSetter(exprs: Expr[] | undefined): SetterNode[] | undefined {
  if (exprs === undefined) return undefined;

  const out: SetterNode[] = [];
  for (const expr of exprs) out.push(...lowerAssignment(expr));
  return out;
}

function targetFromArg(arg: MacroArg | undefined): string | null {
  if (!arg) return null;
  if (arg.kind === "link") return targetFromLiteral(arg.node);
  if (arg.kind === "expr") return targetFromExpr(arg.node);
  return null;
}

function targetFromLiteral(literal: LinkLiteral): string | null {
  return literal.external ? null : targetFromExpr(literal.target);
}

function targetFromExpr(expr: Expr | undefined): string | null {
  if (!expr) return null;
  return expr.type === "Literal" && typeof expr.value === "string" ? expr.value : null;
}

function targetSpanFromArg(arg: MacroArg | undefined): Span | undefined {
  if (!arg) return undefined;
  if (arg.kind === "link") return targetSpanFromLiteral(arg.node);
  if (arg.kind === "expr") return targetSpanFromExpr(arg.node);
  return undefined;
}

function targetSpanFromLiteral(literal: LinkLiteral): Span | undefined {
  return literal.external ? undefined : targetSpanFromExpr(literal.target);
}

function targetSpanFromExpr(expr: Expr | undefined): Span | undefined {
  if (!expr) return undefined;
  return expr.type === "Literal" && typeof expr.value === "string"
    ? { start: expr.start, end: expr.end }
    : undefined;
}
