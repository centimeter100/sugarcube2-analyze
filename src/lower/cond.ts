import type { Expression, PrivateIdentifier } from "estree";
import type { Expr } from "../ast.js";
import type { Cond, VarRef } from "./ir.js";

type Operand = Expression | PrivateIdentifier;

/** True for identifiers the analysis tracks (`$foo` and `_foo`). */
export function isTrackedVariable(name: string): boolean {
  return name.startsWith("$") || name.startsWith("_");
}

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
 * `unknown`.
 */
export function lowerCond(expr: Expr): Cond {
  switch (expr.type) {
    case "LogicalExpression":
      if (expr.operator === "&&") {
        return { kind: "and", left: lowerCond(expr.left), right: lowerCond(expr.right) };
      }
      return { kind: "unknown" };

    case "UnaryExpression":
      // TODO: 考虑 ! (A || B) --> ! A && ! B, 之后再做
      if (expr.operator === "!") return negateCond(lowerCond(expr.argument));
      return { kind: "unknown" };

    case "BinaryExpression":
      return lowerBinary(expr);

    default: {
      const variable = varRef(expr);
      return variable ? { kind: "truthy", var: variable } : { kind: "unknown" };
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
    case "and":
      return { kind: "unknown" };
    case "unknown":
      return cond;
  }
}

function lowerBinary(expr: Expr & { type: "BinaryExpression" }): Cond {
  const { left, right, operator } = expr;

  const direct = compareVar(left, right, operator) ?? compareVar(right, left, operator);
  if (direct) return direct;

  const typeofFact = compareTypeof(left, right, operator) ?? compareTypeof(right, left, operator);
  if (typeofFact) return typeofFact;

  return { kind: "unknown" };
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
