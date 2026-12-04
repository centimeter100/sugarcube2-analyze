import type {
  LinkLiteral,
  MacroArg,
  MacroNode,
  Node,
  Passage,
  TweeFile,
} from "../ast.js";
import { PrettyPrinter, type PrettyOptions } from "./common.js";
import { formatExpr } from "./expr.js";

/** Formats a parsed `.twee` file as an indented AST tree. */
export function formatAst(file: TweeFile, options: PrettyOptions = {}): string {
  const printer = new PrettyPrinter(options);
  printer.line(0, `TweeFile passages=${file.passages.length}${printer.span(file)}`);
  for (const passage of file.passages) printPassage(printer, passage, 1);
  return printer.finish();
}

/** Prints a parsed `.twee` file to stdout. */
export function printAst(file: TweeFile, options: PrettyOptions = {}): void {
  console.log(formatAst(file, options));
}

function printPassage(printer: PrettyPrinter, passage: Passage, depth: number): void {
  printer.line(
    depth,
    `Passage ${printer.quote(passage.name)} tags=[${passage.tags.join(", ")}]${printer.span(
      passage,
    )}`,
  );
  for (const node of passage.body) printNode(printer, node, depth + 1);
}

function printNode(printer: PrettyPrinter, node: Node, depth: number): void {
  switch (node.kind) {
    case "text":
      if (printer.includeText) {
        printer.line(depth, `Text ${printer.quote(node.text)}${printer.span(node)}`);
      }
      return;

    case "comment":
      printer.line(
        depth,
        `Comment ${node.style} ${printer.quote(node.text)}${printer.span(node)}`,
      );
      return;

    case "macro":
      printMacro(printer, node, depth);
      return;

    case "link":
      printLink(printer, node.link, node, depth);
      return;
  }
}

function printMacro(printer: PrettyPrinter, macro: MacroNode, depth: number): void {
  printer.line(
    depth,
    `Macro ${printer.quote(macro.name)} args=${printer.quote(macro.rawArgs)}${printer.span(macro)}`,
  );

  for (const arg of macro.args) printArg(printer, arg, depth + 1);

  if (macro.body) {
    printer.line(depth + 1, "body:");
    for (const node of macro.body) printNode(printer, node, depth + 2);
  }
}

function printArg(printer: PrettyPrinter, arg: MacroArg, depth: number): void {
  switch (arg.kind) {
    case "expr":
      printer.line(
        depth,
        `Arg expr ${printer.quote(arg.raw)} -> ${formatExpr(arg.node)}${printer.span(arg)}`,
      );
      return;

    case "link":
      printer.line(
        depth,
        `Arg link ${formatLinkLiteral(arg.node)}${printer.span(arg)}`,
      );
      return;

    case "invalid":
      printer.line(depth, `Arg invalid ${printer.quote(arg.raw)}${printer.span(arg)}`);
      return;
  }
}

function printLink(
  printer: PrettyPrinter,
  link: LinkLiteral,
  node: Node,
  depth: number,
): void {
  printer.line(depth, `Link ${formatLinkLiteral(link)}${printer.span(node)}`);

  if (link.setter && link.setter.length > 0) {
    printer.line(depth + 1, `setter: ${link.setter.map(formatExpr).join("; ")}`);
  }
}

function formatLinkLiteral(link: LinkLiteral): string {
  const text = link.text ? formatExpr(link.text) : "<none>";
  const target = link.target ? formatExpr(link.target) : "<none>";
  return `text=${text} target=${target} external=${link.external}`;
}
