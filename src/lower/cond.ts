import type { Expression, PrivateIdentifier } from "estree";
import type { Expr } from "../ast.js";
import type { Cond, VarRef, VarUse } from "./ir.js";
import { collectVarUses, isTrackedVariable } from "./uses.js";

export { isTrackedVariable };

type Operand = Expression | PrivateIdentifier;

function varRef(expr: Operand): VarRef | null {
  if (expr.type !== "Identifier" || !isTrackedVariable(expr.name)) return null;
  return { name: expr.name, start: expr.start, end: expr.end };
}

/**
 * Refines a TwineScript condition to definedness facts.
 *
 * Explicit definedness comparisons (`$x == null`, `def $x`, ...) become
 * `defined` / `undefined`. Bare tracked variables become `truthy`, which only
 * implies definedness when the condition is true. Everything else becomes
 * `unknown` and carries every `$` / `_` variable it references, so the analysis
 * can check those reads without losing the facts of surrounding expressions.
 */
export function lowerCond(expr: Expr): Cond {
  switch (expr.type) {
    case "LogicalExpression":
      if (expr.operator === "&&") {
        return { kind: "and", left: lowerCond(expr.left), right: lowerCond(expr.right) };
      }
      return unknownFromConds([lowerCond(expr.left), lowerCond(expr.right)]);

    case "UnaryExpression":
      // TODO: 考虑 ! (A || B) --> ! A && ! B, 之后再做
      if (expr.operator === "!") return negateCond(lowerCond(expr.argument));
      return unknownFrom(expr);

    case "BinaryExpression": {
      const fact = lowerBinary(expr);
      return fact ?? unknownFrom(expr);
    }

    default: {
      const variable = varRef(expr);
      return variable ? { kind: "truthy", var: variable } : unknownFrom(expr);
    }
  }
}

/** Negates a condition, keeping `defined` / `undefined` and truthiness duals. */
export function negateCond(cond: Cond): Cond {
  switch (cond.kind) {
    case "defined":
      return { kind: "undefined", var: cond.var };
    case "undefined":
      return { kind: "defined", var: cond.var };
    case "truthy":
      return { kind: "falsy", var: cond.var };
    case "falsy":
      return { kind: "truthy", var: cond.var };
    case "or":
      // ! (A || B) = ! A && ! B
      return { kind: "and", left: negateCond(cond.left), right: negateCond(cond.right) }
    case "and":
      // ! (A && B) = ! A || ! B
      return { kind: "or", left: negateCond(cond.left), right: negateCond(cond.right) }
    case "unknown":
      return cond;
  }
}

function unknownFrom(expr: Expr): Cond {
  return { kind: "unknown", uses: collectVarUses(expr) };
}

function unknownFromConds(conds: readonly Cond[]): Cond {
  return { kind: "unknown", uses: conds.flatMap(collectCondUses) };
}

/** Uses that survive into an `unknown` condition; facts are probes. */
function collectCondUses(cond: Cond): VarUse[] {
  switch (cond.kind) {
    case "defined":
    case "undefined":
    case "truthy":
    case "falsy":
      return [];
    case "and":
    case "or":
      return [...collectCondUses(cond.left), ...collectCondUses(cond.right)];
    case "unknown":
      return cond.uses;
  }
}

function lowerBinary(expr: Expr & { type: "BinaryExpression" }): Cond | null {
  const { left, right, operator } = expr;

  return (
    compareVar(left, right, operator) ??
    compareVar(right, left, operator) ??
    compareTypeof(left, right, operator) ??
    compareTypeof(right, left, operator)
  );
}

/**
 * Matches `$x == null`, `$x != undefined`, `$x === undefined`, and the mirrored
 * operand order.
 *
 * Per the design, `$x === null` / `$x !== null` are deliberately unknown.
 */
function compareVar(left: Operand, right: Operand, operator: string): Cond | null {
  const variable = varRef(left);
  if (!variable) return null;

  const nullish = nullishLiteral(right);
  if (!nullish) return null;

  if (nullish === "null") {
    if (operator === "==") return { kind: "undefined", var: variable };
    if (operator === "!=") return { kind: "defined", var: variable };
    return null;
  }

  if (operator === "==" || operator === "===") return { kind: "undefined", var: variable };
  if (operator === "!=" || operator === "!==") return { kind: "defined", var: variable };
  return null;
}

function nullishLiteral(expr: Operand): "null" | "undefined" | null {
  if (expr.type === "Literal" && expr.value === null) return "null";
  if (expr.type === "Identifier" && expr.name === "undefined") return "undefined";
  return null;
}

/** Matches `typeof $x === "undefined"` (both operand orders). */
function compareTypeof(left: Operand, right: Operand, operator: string): Cond | null {
  if (left.type !== "UnaryExpression" || left.operator !== "typeof") return null;
  const variable = varRef(left.argument);
  if (!variable) return null;

  if (right.type !== "Literal" || right.value !== "undefined") return null;

  if (operator === "===" || operator === "==") return { kind: "undefined", var: variable };
  if (operator === "!==" || operator === "!=") return { kind: "defined", var: variable };
  return null;
}
