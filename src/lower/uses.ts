import type {
  AssignmentExpression,
  ArrowFunctionExpression,
  FunctionDeclaration,
  FunctionExpression,
  Identifier,
  Node,
  Pattern,
} from "estree";
import type { VarUse } from "./ir.js";

/** True for identifiers the analysis tracks (`$foo` and `_foo`). */
export function isTrackedVariable(name: string): boolean {
  return name.startsWith("$") || name.startsWith("_");
}

/**
 * Collects every `$` / `_` variable reference inside an expression or statement.
 *
 * Assignment targets are handled specially: `$x = ...` writes `$x`, while
 * `$x.foo = ...` and `$x[$key] = ...` still read `$x` / `$key`. Bare `$x`
 * under `typeof` is a probe rather than a read.
 */
export function collectVarUses(node: Node): VarUse[] {
  const uses: VarUse[] = [];
  visit(node, uses);
  return uses;
}

/**
 * Collects reads performed by an assignment / `unset` target.
 *
 * A bare `$x` target is a pure write and produces nothing; member targets such
 * as `$x.foo` / `$x[$key]` still read `$x` and `$key`.
 */
export function collectTargetUses(target: Node): VarUse[] {
  const uses: VarUse[] = [];
  visitAssignmentTarget(target, uses, false);
  return uses;
}

function addIdentifier(
  identifier: Identifier,
  uses: VarUse[],
  mode: VarUse["mode"],
): void {
  if (!isTrackedVariable(identifier.name)) return;

  uses.push({
    name: identifier.name,
    start: identifier.start ?? 0,
    end: identifier.end ?? 0,
    mode,
  });
}

function visit(node: Node | null | undefined, uses: VarUse[]): void {
  if (node == null) return;

  switch (node.type) {
    case "Identifier":
      addIdentifier(node, uses, "read");
      return;

    case "MemberExpression":
      visit(node.object, uses);
      if (node.computed) visit(node.property, uses);
      return;

    case "ChainExpression":
      visit(node.expression, uses);
      return;

    case "AssignmentExpression":
      visitAssignment(node, uses);
      return;

    case "UpdateExpression":
      visitAssignmentTarget(node.argument, uses, true);
      return;

    case "UnaryExpression":
      // `typeof $x` only probes definedness; `typeof $x.foo` still reads `$x`.
      if (node.operator === "typeof" && node.argument.type === "Identifier") {
        addIdentifier(node.argument, uses, "probe");
      } else {
        visit(node.argument, uses);
      }
      return;

    case "BinaryExpression":
    case "LogicalExpression":
      visit(node.left, uses);
      visit(node.right, uses);
      return;

    case "ConditionalExpression":
      visit(node.test, uses);
      visit(node.consequent, uses);
      visit(node.alternate, uses);
      return;

    case "SequenceExpression":
      for (const expression of node.expressions) visit(expression, uses);
      return;

    case "CallExpression":
    case "NewExpression":
      visit(node.callee, uses);
      for (const argument of node.arguments) visit(argument, uses);
      return;

    case "TemplateLiteral":
      for (const expression of node.expressions) visit(expression, uses);
      return;

    case "TaggedTemplateExpression":
      visit(node.tag, uses);
      visit(node.quasi, uses);
      return;

    case "ArrayExpression":
      for (const element of node.elements) visit(element, uses);
      return;

    case "ObjectExpression":
      for (const property of node.properties) {
        if (property.type === "SpreadElement") {
          visit(property.argument, uses);
        } else {
          if (property.computed) visit(property.key, uses);
          visit(property.value, uses);
        }
      }
      return;

    case "SpreadElement":
      visit(node.argument, uses);
      return;

    case "AwaitExpression":
      visit(node.argument, uses);
      return;

    case "YieldExpression":
      visit(node.argument, uses);
      return;

    case "ImportExpression":
      visit(node.source, uses);
      return;

    case "ArrowFunctionExpression":
    case "FunctionExpression":
      visitFunction(node, uses);
      return;

    case "BlockStatement":
      for (const statement of node.body) visit(statement, uses);
      return;

    case "ExpressionStatement":
      visit(node.expression, uses);
      return;

    case "ReturnStatement":
    case "ThrowStatement":
      visit(node.argument, uses);
      return;

    case "IfStatement":
      visit(node.test, uses);
      visit(node.consequent, uses);
      visit(node.alternate, uses);
      return;

    case "VariableDeclaration":
      for (const declaration of node.declarations) {
        visit(declaration.init, uses);
        visitBindingPattern(declaration.id, uses);
      }
      return;

    case "ForStatement":
      visit(node.init, uses);
      visit(node.test, uses);
      visit(node.update, uses);
      visit(node.body, uses);
      return;

    case "ForInStatement":
    case "ForOfStatement":
      visit(node.right, uses);
      if (node.left.type === "VariableDeclaration") {
        visit(node.left, uses);
      } else {
        visitBindingPattern(node.left, uses);
      }
      visit(node.body, uses);
      return;

    case "WhileStatement":
    case "DoWhileStatement":
      visit(node.test, uses);
      visit(node.body, uses);
      return;

    case "SwitchStatement":
      visit(node.discriminant, uses);
      for (const switchCase of node.cases) {
        visit(switchCase.test, uses);
        for (const statement of switchCase.consequent) visit(statement, uses);
      }
      return;

    case "TryStatement":
      visit(node.block, uses);
      if (node.handler != null) {
        if (node.handler.param !== null) visitBindingPattern(node.handler.param, uses);
        visit(node.handler.body, uses);
      }
      visit(node.finalizer, uses);
      return;

    case "LabeledStatement":
      visit(node.body, uses);
      return;

    case "WithStatement":
      visit(node.object, uses);
      visit(node.body, uses);
      return;

    case "FunctionDeclaration":
      visitFunction(node, uses);
      return;

    default:
      return;
  }
}

function visitAssignment(expr: AssignmentExpression, uses: VarUse[]): void {
  // `=` writes the target; compound assignments (`+=`, `||=`, ...) read it too.
  visitAssignmentTarget(expr.left, uses, expr.operator !== "=");
  visit(expr.right, uses);
}

function visitAssignmentTarget(
  target: Node,
  uses: VarUse[],
  readRoot: boolean,
): void {
  switch (target.type) {
    case "Identifier":
      if (readRoot) addIdentifier(target, uses, "read");
      return;

    case "MemberExpression":
      // Writing `$obj.foo` / `$obj[$key]` still dereferences `$obj` and `$key`.
      visit(target.object, uses);
      if (target.computed) visit(target.property, uses);
      return;

    case "ArrayPattern":
      for (const element of target.elements) {
        if (element !== null) visitAssignmentTarget(element, uses, false);
      }
      return;

    case "ObjectPattern":
      for (const property of target.properties) {
        if (property.type === "RestElement") {
          visitAssignmentTarget(property.argument, uses, false);
        } else {
          if (property.computed) visit(property.key, uses);
          visitAssignmentTarget(property.value, uses, false);
        }
      }
      return;

    case "AssignmentPattern":
      visit(target.right, uses);
      visitAssignmentTarget(target.left, uses, false);
      return;

    case "RestElement":
      visitAssignmentTarget(target.argument, uses, false);
      return;
  }
}

function visitFunction(
  node: FunctionDeclaration | FunctionExpression | ArrowFunctionExpression,
  uses: VarUse[],
): void {
  for (const param of node.params) visitBindingPattern(param, uses);

  if (node.body.type === "BlockStatement") {
    for (const statement of node.body.body) visit(statement, uses);
  } else {
    visit(node.body, uses);
  }
}

/** Visits default values / computed keys in a binding pattern, not the bindings. */
function visitBindingPattern(pattern: Pattern, uses: VarUse[]): void {
  switch (pattern.type) {
    case "Identifier":
      return;

    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element !== null) visitBindingPattern(element, uses);
      }
      return;

    case "ObjectPattern":
      for (const property of pattern.properties) {
        if (property.type === "RestElement") {
          visitBindingPattern(property.argument, uses);
        } else {
          if (property.computed) visit(property.key, uses);
          visitBindingPattern(property.value, uses);
        }
      }
      return;

    case "AssignmentPattern":
      visit(pattern.right, uses);
      visitBindingPattern(pattern.left, uses);
      return;

    case "RestElement":
      visitBindingPattern(pattern.argument, uses);
      return;

    case "MemberExpression":
      // Not a binding pattern in ESTree, but accepted defensively.
      visit(pattern.object, uses);
      if (pattern.computed) visit(pattern.property, uses);
      return;
  }
}
