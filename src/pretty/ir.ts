import type {
  BranchNode,
  Cond,
  CoreNode,
  IncludeNode,
  LinkNode,
  LoweredFile,
  LoweredPassage,
  VarUse,
} from "../lower/ir.js";
import { PrettyPrinter, type PrettyOptions } from "./common.js";

/** Formats a lowered file as an indented data-flow tree. */
export function formatIr(file: LoweredFile, options: PrettyOptions = {}): string {
  const printer = new PrettyPrinter(options);
  printer.line(0, `LoweredFile passages=${file.passages.length}${printer.span(file)}`);
  for (const passage of file.passages) printPassage(printer, passage, 1);
  return printer.finish();
}

/** Prints a lowered file to stdout. */
export function printIr(file: LoweredFile, options: PrettyOptions = {}): void {
  console.log(formatIr(file, options));
}

/** Formats a refined definedness condition. */
export function formatCond(cond: Cond): string {
  switch (cond.kind) {
    case "defined":
      return `defined(${cond.var.name})`;
    case "undefined":
      return `undefined(${cond.var.name})`;
    case "truthy":
      return `truthy(${cond.var.name})`;
    case "falsy":
      return `falsy(${cond.var.name})`;
    case "and":
      return `(${formatCond(cond.left)} && ${formatCond(cond.right)})`;
    case "or":
      return `(${formatCond(cond.left)} || ${formatCond(cond.right)})`;
    case "unknown":
      return cond.uses.length > 0
        ? `unknown(${cond.uses.map((use) => use.name).join(", ")})`
        : "unknown";
  }
}

function printPassage(
  printer: PrettyPrinter,
  passage: LoweredPassage,
  depth: number,
): void {
  printer.line(
    depth,
    `Passage ${printer.quote(passage.name)} tags=[${passage.tags.join(", ")}]${printer.span(
      passage,
    )}`,
  );

  if (passage.config) {
    printer.line(
      depth + 1,
      `config require=[${passage.config.require.join(", ")}] effect=[${passage.config.effect.join(
        ", ",
      )}]`,
    );
  }

  for (const node of passage.body) printNode(printer, node, depth + 1);
}

function printNode(printer: PrettyPrinter, node: CoreNode, depth: number): void {
  switch (node.kind) {
    case "def":
      printer.line(
        depth,
        `def ${node.vars.map((variable) => variable.name).join(", ")}${formatUses(node.uses)}${printer.span(node)}`,
      );
      return;

    case "kill":
      printer.line(
        depth,
        `kill ${node.vars.map((variable) => variable.name).join(", ")}${formatUses(node.uses)}${printer.span(node)}`,
      );
      return;

    case "use":
      printer.line(depth, `use${formatUses(node.uses)}${printer.span(node)}`);
      return;

    case "branch":
      printBranch(printer, node, depth);
      return;

    case "include":
      printer.line(
        depth,
        `include ${formatTarget(node)}${formatUses(node.uses)}${printer.span(node)}`,
      );
      return;

    case "link":
      printLink(printer, node, depth);
      return;

    case "macro":
      printer.line(
        depth,
        `macro ${printer.quote(node.name)} args=${printer.quote(node.rawArgs)}${formatUses(
          node.uses,
        )}${printer.span(node)}`,
      );
      return;
  }
}

function formatUses(uses: VarUse[]): string {
  if (uses.length === 0) return "";
  const names = uses.map((use) => (use.mode === "probe" ? `${use.name}(probe)` : use.name));
  return ` uses=[${names.join(", ")}]`;
}

function printBranch(printer: PrettyPrinter, branch: BranchNode, depth: number): void {
  printer.line(depth, `branch${printer.span(branch)}`);

  branch.arms.forEach(([cond, body], index) => {
    const label = index === 0 ? "if" : "elseif";
    printer.line(depth + 1, `${label} ${formatCond(cond)}:`);
    for (const node of body) printNode(printer, node, depth + 2);
  });

  if (branch.else) {
    printer.line(depth + 1, "else:");
    for (const node of branch.else) printNode(printer, node, depth + 2);
  }
}

function printLink(printer: PrettyPrinter, link: LinkNode, depth: number): void {
  printer.line(depth, `link ${formatTarget(link)}${formatUses(link.uses)}${printer.span(link)}`);

  if (link.body !== undefined) {
    if (link.body.length === 0) {
      printer.line(depth + 1, "body: []");
    } else {
      printer.line(depth + 1, "body:");
      for (const node of link.body) printNode(printer, node, depth + 2);
    }
  }

  if (link.setter !== undefined) {
    if (link.setter.length === 0) {
      printer.line(depth + 1, "setter: []");
    } else {
      printer.line(depth + 1, "setter:");
      for (const node of link.setter) printNode(printer, node, depth + 2);
    }
  }
}

function formatTarget(node: IncludeNode | LinkNode): string {
  return node.target !== null ? JSON.stringify(node.target) : "<none>";
}
