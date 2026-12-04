import type {
  ArrayPattern,
  Expression,
  Literal,
  ObjectPattern,
  Pattern,
  PrivateIdentifier,
  Property,
  SpreadElement,
  Super,
  TemplateLiteral,
} from "estree";
import type { Expr } from "../ast.js";

/** Formats an ESTree expression from a Twee AST as compact JavaScript-like text. */
export function formatExpr(expr: Expr): string {
  switch (expr.type) {
    case "Identifier":
      return expr.name;

    case "Literal":
      return formatLiteral(expr);

    case "ThisExpression":
      return "this";

    case "ArrayExpression":
      return `[${expr.elements.map(formatElement).join(", ")}]`;

    case "ObjectExpression":
      return `{${expr.properties.map(formatProperty).join(", ")}}`;

    case "FunctionExpression":
      return `function${expr.id ? ` ${expr.id.name}` : ""}(${expr.params
        .map(formatPattern)
        .join(", ")}) {…}`;

    case "ArrowFunctionExpression":
      return `(${expr.params.map(formatPattern).join(", ")}) => ${
        expr.expression ? formatExpr(expr.body as Expr) : "{…}"
      }`;

    case "ClassExpression":
      return `class${expr.id ? ` ${expr.id.name}` : ""} {…}`;

    case "SequenceExpression":
      return `(${expr.expressions.map(formatExpr).join(", ")})`;

    case "UnaryExpression":
      return `${expr.operator}${needsWordSpace(expr.operator) ? " " : ""}${formatExpr(
        expr.argument,
      )}`;

    case "UpdateExpression":
      return expr.prefix
        ? `${expr.operator}${formatExpr(expr.argument)}`
        : `${formatExpr(expr.argument)}${expr.operator}`;

    case "BinaryExpression":
    case "LogicalExpression":
      return `(${formatExpressionLike(expr.left)} ${expr.operator} ${formatExpressionLike(
        expr.right,
      )})`;

    case "AssignmentExpression":
      return `(${formatPattern(expr.left)} ${expr.operator} ${formatExpr(expr.right)})`;

    case "ConditionalExpression":
      return `(${formatExpr(expr.test)} ? ${formatExpr(expr.consequent)} : ${formatExpr(
        expr.alternate,
      )})`;

    case "CallExpression":
      return `${formatExpressionLike(expr.callee)}(${expr.arguments
        .map(formatElement)
        .join(", ")})`;

    case "NewExpression":
      return `new ${formatExpressionLike(expr.callee)}(${expr.arguments
        .map(formatElement)
        .join(", ")})`;

    case "MemberExpression":
      return formatMember(expr);

    case "ChainExpression":
      return formatExpr(expr.expression as Expr);

    case "TemplateLiteral":
      return formatTemplate(expr);

    case "TaggedTemplateExpression":
      return `${formatExpr(expr.tag)}${formatTemplate(expr.quasi)}`;

    case "YieldExpression":
      return `yield${expr.delegate ? "*" : ""}${
        expr.argument ? ` ${formatExpr(expr.argument)}` : ""
      }`;

    case "AwaitExpression":
      return `await ${formatExpr(expr.argument)}`;

    case "MetaProperty":
      return `${expr.meta.name}.${expr.property.name}`;

    case "ImportExpression":
      return `import(${formatExpr(expr.source)})`;

    default:
      return `<${(expr as { type: string }).type}>`;
  }
}

function formatLiteral(expr: Literal): string {
  if ("regex" in expr) return `/${expr.regex.pattern}/${expr.regex.flags}`;
  if ("bigint" in expr) return `${expr.bigint}n`;
  if (typeof expr.value === "string") return JSON.stringify(expr.value);
  if (expr.raw !== undefined) return expr.raw;
  return String(expr.value);
}

function formatElement(
  element: Expression | SpreadElement | null,
): string {
  if (element === null) return "";
  if (element.type === "SpreadElement") return `...${formatExpr(element.argument)}`;
  return formatExpr(element);
}

function formatProperty(property: Property | SpreadElement): string {
  if (property.type === "SpreadElement") return `...${formatExpr(property.argument)}`;

  const key = property.computed
    ? `[${formatExpr(property.key)}]`
    : formatExpr(property.key);

  if (property.shorthand) return key;
  return `${key}: ${formatPropertyValue(property.value)}`;
}

function formatPropertyValue(value: Expression | Pattern): string {
  switch (value.type) {
    case "ObjectPattern":
      return formatObjectPattern(value);
    case "ArrayPattern":
      return formatArrayPattern(value);
    case "RestElement":
      return `...${formatPattern(value.argument)}`;
    case "AssignmentPattern":
      return `${formatPattern(value.left)} = ${formatExpr(value.right)}`;
    default:
      return formatExpr(value as Expr);
  }
}

function formatPattern(pattern: Pattern): string {
  switch (pattern.type) {
    case "ObjectPattern":
      return formatObjectPattern(pattern);
    case "ArrayPattern":
      return formatArrayPattern(pattern);
    case "RestElement":
      return `...${formatPattern(pattern.argument)}`;
    case "AssignmentPattern":
      return `${formatPattern(pattern.left)} = ${formatExpr(pattern.right)}`;
    default:
      return formatExpr(pattern as Expr);
  }
}

function formatObjectPattern(pattern: ObjectPattern): string {
  const fields = pattern.properties.map((property) => {
    if (property.type === "RestElement") return `...${formatPattern(property.argument)}`;
    return formatProperty(property);
  });
  return `{${fields.join(", ")}}`;
}

function formatArrayPattern(pattern: ArrayPattern): string {
  const elements = pattern.elements.map((element) =>
    element === null ? "" : formatPattern(element),
  );
  return `[${elements.join(", ")}]`;
}

function formatMember(expr: Expr & { type: "MemberExpression" }): string {
  const object = expr.object.type === "Super" ? "super" : formatExpr(expr.object);
  if (expr.computed) return `${object}[${formatExpr(expr.property as Expr)}]`;
  return `${object}.${formatPrivateOrExpr(expr.property)}`;
}

function formatPrivateOrExpr(expr: Expression | PrivateIdentifier): string {
  return expr.type === "PrivateIdentifier" ? `#${expr.name}` : formatExpr(expr as Expr);
}

function formatExpressionLike(expr: Expression | PrivateIdentifier | Super): string {
  if (expr.type === "PrivateIdentifier") return `#${expr.name}`;
  if (expr.type === "Super") return "super";
  return formatExpr(expr as Expr);
}

function formatTemplate(template: TemplateLiteral): string {
  let out = "`";
  for (let index = 0; index < template.quasis.length; index++) {
    out += template.quasis[index]!.value.raw;
    const expression = template.expressions[index];
    if (expression) out += `\${${formatExpr(expression)}}`;
  }
  return `${out}\``;
}

function needsWordSpace(operator: string): boolean {
  return operator === "typeof" || operator === "void" || operator === "delete";
}
