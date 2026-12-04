import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  CommentNode,
  ExprArg,
  LinkArg,
  LinkNode,
  MacroNode,
  TextNode,
} from "../src/ast.js";
import { parse } from "../src/parser/index.js";

function parseOk(source: string) {
  const result = parse(source);
  expect(result.diagnostics).toEqual([]);
  return result;
}

function firstPassage(source: string) {
  const result = parseOk(source);
  const passage = result.ast.passages[0];
  expect(passage).toBeDefined();
  return passage!;
}

function asMacro(node: unknown): MacroNode {
  expect(node).toMatchObject({ kind: "macro" });
  return node as MacroNode;
}

function asLink(node: unknown): LinkNode {
  expect(node).toMatchObject({ kind: "link" });
  return node as LinkNode;
}

function asExprArg(arg: unknown): ExprArg {
  expect(arg).toMatchObject({ kind: "expr" });
  return arg as ExprArg;
}

function asLinkArg(arg: unknown): LinkArg {
  expect(arg).toMatchObject({ kind: "link" });
  return arg as LinkArg;
}

describe("parser / passages", () => {
  it("splits passages and parses tags", () => {
    const source = ':: Start\nHello\n:: Next [tag1 "two words"]\nWorld';
    const result = parseOk(source);
    expect(result.ast.passages).toHaveLength(2);

    const [start, next] = result.ast.passages;
    expect(start!.name).toBe("Start");
    expect(start!.tags).toEqual([]);
    expect(start!.start).toBe(0);
    expect(start!.end).toBe(source.indexOf(":: Next"));
    expect(start!.body).toEqual([
      { kind: "text", text: "Hello\n", start: source.indexOf("Hello"), end: source.indexOf(":: Next") },
    ]);

    expect(next!.name).toBe("Next");
    expect(next!.tags).toEqual(["tag1", "two words"]);
    expect(next!.body).toEqual([
      { kind: "text", text: "World", start: source.indexOf("World"), end: source.length },
    ]);
  });

  it("ignores text before the first passage header", () => {
    const result = parseOk("prefix\n:: A\nbody");
    expect(result.ast.passages).toHaveLength(1);
    expect(result.ast.passages[0]!.name).toBe("A");
  });

  it("returns an empty file when there are no headers", () => {
    expect(parseOk("just text").ast.passages).toEqual([]);
  });

  it("leaves passage configs for the lower stage", () => {
    const passage = firstPassage(':: A\n/% { "requires": ["$x"] } %/\nbody');
    expect(passage.body[0]).toMatchObject({ kind: "comment", style: "twine1" });
  });

  it("accepts a BOM before the first header", () => {
    const passage = firstPassage("\uFEFF:: A\nbody");
    expect(passage.name).toBe("A");
    expect(passage.start).toBe(1);
  });
});

describe("parser / comments", () => {
  it("preserves all three comment styles", () => {
    const source = ":: A\n/* block */ /% twine1 %/ <!-- html -->";
    const passage = firstPassage(source);
    const comments = passage.body.filter((node): node is CommentNode => node.kind === "comment");
    expect(comments.map((c) => c.style)).toEqual(["block", "twine1", "html"]);
    expect(comments.map((c) => c.text)).toEqual([" block ", " twine1 ", " html "]);
    expect(comments[0]!.contentStart).toBe(source.indexOf(" block "));
  });

  it("does not parse macros inside comments", () => {
    const passage = firstPassage(":: A\n/% <<set $x = 1>> %/");
    expect(passage.body.some((node) => node.kind === "macro")).toBe(false);
  });

  it("reports unterminated comments", () => {
    const result = parse(":: A\n/* oops");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "unterminated-comment", severity: "error" }),
    ]);
    const comment = result.ast.passages[0]!.body[0] as CommentNode;
    expect(comment.kind).toBe("comment");
    expect(comment.text).toBe(" oops");
  });
});

describe("parser / macros", () => {
  it("parses a set macro with TwineScript `to` sugar", () => {
    const source = ":: A\n<<set $x to 1>>";
    const macro = asMacro(firstPassage(source).body[0]);
    expect(macro.name).toBe("set");
    expect(macro.rawArgs).toBe("$x to 1");

    const arg = asExprArg(macro.args[0]);
    expect(arg.raw).toBe("$x to 1");
    expect(arg.node).toMatchObject({
      type: "AssignmentExpression",
      operator: "=",
      left: { type: "Identifier", name: "$x" },
      right: { type: "Literal", value: 1 },
    });
    expect(arg.node.start).toBe(source.indexOf("$x"));
    expect((arg.node as { left: { start: number; end: number } }).left).toMatchObject({
      start: source.indexOf("$x"),
      end: source.indexOf("$x") + 2,
    });
  });

  it("parses an if / elseif / else chain as nested body nodes", () => {
    const source = ":: A\n<<if $x>>a<<elseif $y>>b<<else>>c<</if>>";
    const macro = asMacro(firstPassage(source).body[0]);
    expect(macro.name).toBe("if");
    expect(macro.end).toBe(source.length);
    expect(macro.body?.map((node) => (node.kind === "macro" ? node.name : node.kind))).toEqual([
      "text",
      "elseif",
      "text",
      "else",
      "text",
    ]);

    const elseif = asMacro(macro.body![1]);
    expect(elseif.args).toHaveLength(1);
    expect(asExprArg(elseif.args[0]).node).toMatchObject({ type: "Identifier", name: "$y" });
  });

  it("parses a link container macro", () => {
    const source = ':: A\n<<link "Go">>body<</link>>';
    const macro = asMacro(firstPassage(source).body[0]);
    expect(macro.name).toBe("link");
    expect(macro.args).toHaveLength(1);
    expect(asExprArg(macro.args[0]).node).toMatchObject({ type: "Literal", value: "Go" });
    expect(macro.body).toEqual([
      { kind: "text", text: "body", start: source.indexOf("body"), end: source.indexOf("<</link>>") },
    ]);
  });

  it("parses bare-word arguments as passage-name literals", () => {
    const source = ":: A\n<<include SomePassage>>";
    const macro = asMacro(firstPassage(source).body[0]);
    const arg = asExprArg(macro.args[0]);
    expect(arg.node).toMatchObject({ type: "Literal", value: "SomePassage", raw: "SomePassage" });
  });

  it("parses widget definitions as containers", () => {
    const source = ':: A\n<<widget "foo">>x<</widget>>';
    const macro = asMacro(firstPassage(source).body[0]);
    expect(macro.name).toBe("widget");
    expect(macro.body?.map((node) => (node.kind === "text" ? (node as TextNode).text : node.kind))).toEqual(["x"]);
  });

  it("treats unknown macros as self-closing widget calls", () => {
    const source = ":: A\n<<custom>>x";
    const result = parse(source);
    expect(result.diagnostics).toEqual([]);
    const [macroNode, textNode] = result.ast.passages[0]!.body;
    const macro = asMacro(macroNode);
    expect(macro.body).toBeUndefined();
    expect((textNode as TextNode).text).toBe("x");
  });

  it("does not let an unknown widget call swallow an outer closing tag", () => {
    const source = ":: A\n<<link [[Go|Target]]>>\n<<tiredness 5>>\n<</link>>";
    const result = parse(source);
    expect(result.diagnostics).toEqual([]);

    const link = asMacro(result.ast.passages[0]!.body[0]);
    expect(link.body?.map((node) => (node.kind === "macro" ? node.name : node.kind))).toEqual([
      "text",
      "tiredness",
      "text",
    ]);
  });

  it("reports a closing tag for an unknown widget call", () => {
    const result = parse(":: A\n<<custom>>x<</custom>>");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "unexpected-closing-tag", severity: "error" }),
    ]);
  });

  it("parses DOM container macros", () => {
    for (const name of ["append", "prepend", "replace", "type"]) {
      const source = `:: A\n<<${name} "x">>body<</${name}>>`;
      const macro = asMacro(firstPassage(source).body[0]);
      expect(macro.name).toBe(name);
      expect(macro.body?.map((node) => (node.kind === "text" ? node.text : node.kind))).toEqual(["body"]);
    }
  });

  it("swallows script, for and switch blocks without parsing their contents", () => {
    const source = [
      ":: A",
      "<<script>>",
      "<<set $a = 1>>",
      "if (a >> b) {}",
      "<</script>>",
      "<<for $i = 0; $i < 3; $i++>>",
      "<<set $b = 1>>",
      "<</for>>",
      "<<switch $x>>",
      "<<case 1>>one",
      "<</switch>>",
    ].join("\n");
    const passage = firstPassage(source);
    expect(passage.body.filter((node) => node.kind === "macro").map((node) => asMacro(node).name)).toEqual([
      "script",
      "for",
      "switch",
    ]);
    expect(passage.body.some((node) => node.kind === "macro" && asMacro(node).name === "set")).toBe(false);
  });

  it("finds the tag end through strings and regex literals", () => {
    const source = ':: A\n<<set $x = "a >> b">>\n<<set $re = />>/.test($x)>>';
    const passage = firstPassage(source);
    const macros = passage.body.filter((node) => node.kind === "macro").map(asMacro);
    expect(macros).toHaveLength(2);
    expect(asExprArg(macros[0]!.args[0]).node).toMatchObject({ type: "AssignmentExpression" });
    expect(asExprArg(macros[1]!.args[0]).node).toMatchObject({ type: "AssignmentExpression" });
  });

  it("reports invalid expressions and returns invalid args", () => {
    const result = parse(":: A\n<<set $x = >>");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "twinescript-parse-error", severity: "error" }),
    ]);
    const macro = asMacro(result.ast.passages[0]!.body[0]);
    expect(macro.args[0]).toMatchObject({ kind: "invalid", raw: "$x =" });
  });

  it("reports unterminated macro tags", () => {
    const result = parse(":: A\n<<set $x = 1");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "unterminated-macro", severity: "error" }),
    ]);
    expect(result.ast.passages[0]!.body[0]).toMatchObject({ kind: "text", text: "<<set $x = 1" });
  });
});

describe("parser / links", () => {
  it("parses the basic link forms", () => {
    const source =
      ":: A\n[[Passage]] [[Text|Passage]] [[Text][Passage]] [[Text->Passage]] [[Passage<-Text]]";
    const passage = firstPassage(source);
    const links = passage.body.filter((node): node is LinkNode => node.kind === "link");

    expect(links).toHaveLength(5);
    expect(links.map((link) => link.link.text && (link.link.text as { value?: unknown }).value)).toEqual([
      "Passage",
      "Text",
      "Text",
      "Text",
      "Text",
    ]);
    expect(links.map((link) => link.link.target && (link.link.target as { value?: unknown }).value)).toEqual([
      "Passage",
      "Passage",
      "Passage",
      "Passage",
      "Passage",
    ]);
  });

  it("parses dynamic targets as expressions", () => {
    const link = asLink(firstPassage(":: A\n[[$go]]").body[0]);
    expect(link.link.target).toMatchObject({ type: "Identifier", name: "$go" });
  });

  it("parses external links", () => {
    const link = asLink(firstPassage(":: A\n[[Text|https://example.com/a]]").body[0]);
    expect(link.link.external).toBe(true);
    expect(link.link.target).toMatchObject({ type: "Literal", value: "https://example.com/a" });
  });

  it("parses link setters", () => {
    const source = ":: A\n[[Text][Passage][$x to 1; $y = 2]]";
    const link = asLink(firstPassage(source).body[0]);
    expect(link.link.setter).toHaveLength(2);
    expect(link.link.setter![0]).toMatchObject({ type: "AssignmentExpression", operator: "=" });
    expect(link.link.setter![1]).toMatchObject({ type: "AssignmentExpression", operator: "=" });
  });

  it("supports escaped delimiters in link text", () => {
    const link = asLink(firstPassage(":: A\n[[A\\|B|Passage]]").body[0]);
    expect(link.link.text).toMatchObject({ type: "Literal", value: "A|B" });
    expect(link.link.target).toMatchObject({ type: "Literal", value: "Passage" });
  });

  it("does not treat image markup as a link", () => {
    const passage = firstPassage(":: A\n[img[src.png]] [[ok]]");
    expect(passage.body.filter((node) => node.kind === "link")).toHaveLength(1);
    expect(passage.body[0]).toMatchObject({ kind: "text", text: "[img[src.png]] " });
  });

  it("merges image markup into surrounding text", () => {
    const passage = firstPassage(":: A\na [img[src.png]] b");
    expect(passage.body).toEqual([
      {
        kind: "text",
        text: "a [img[src.png]] b",
        start: ":: A\n".length,
        end: ":: A\na [img[src.png]] b".length,
      },
    ]);
  });

  it("parses a link literal as a macro argument", () => {
    const macro = asMacro(firstPassage(":: A\n<<link [[Text|Passage]]>>body<</link>>").body[0]);
    const linkArg = asLinkArg(macro.args[0]);
    expect(linkArg.node.target).toMatchObject({ type: "Literal", value: "Passage" });
    expect(macro.body).toHaveLength(1);
  });

  it("reports unterminated links", () => {
    const result = parse(":: A\n[[Text|Passage");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "unterminated-link", severity: "error" }),
    ]);
  });
});

describe("parser / TwineScript", () => {
  it("desugars logical and equality operators", () => {
    const macro = asMacro(firstPassage(":: A\n<<if $x is 1 and not $y>>yes<</if>>").body[0]);
    const expression = asExprArg(macro.args[0]).node as unknown as {
      type: string;
      operator: string;
      left: { operator: string };
      right: { type: string; operator: string };
    };
    expect(expression.type).toBe("LogicalExpression");
    expect(expression.operator).toBe("&&");
    expect(expression.left.operator).toBe("===");
    expect(expression.right).toMatchObject({ type: "UnaryExpression", operator: "!" });
  });

  it("desugars def and ndef", () => {
    const macro = asMacro(firstPassage(":: A\n<<if def $x and ndef $y>>yes<</if>>").body[0]);
    const expression = asExprArg(macro.args[0]).node as unknown as {
      type: string;
      operator: string;
      left: { operator: string; left: { value: string }; right: { operator: string } };
      right: { operator: string; left: { value: string }; right: { operator: string } };
    };
    expect(expression.operator).toBe("&&");
    expect(expression.left).toMatchObject({
      operator: "!==",
      left: { type: "Literal", value: "undefined" },
      right: { type: "UnaryExpression", operator: "typeof" },
    });
    expect(expression.right).toMatchObject({
      operator: "===",
      left: { type: "Literal", value: "undefined" },
      right: { type: "UnaryExpression", operator: "typeof" },
    });
  });

  it("does not desugar property names", () => {
    const macro = asMacro(firstPassage(":: A\n<<set $obj.to = 1>>").body[0]);
    expect(asExprArg(macro.args[0]).node).toMatchObject({
      type: "AssignmentExpression",
      left: {
        type: "MemberExpression",
        property: { type: "Identifier", name: "to" },
      },
    });
  });

  it("splits macro arguments at top-level whitespace", () => {
    const parenthesized = asMacro(firstPassage(":: A\n<<include ($x + 1)>>").body[0]);
    expect(parenthesized.args).toHaveLength(1);
    expect(asExprArg(parenthesized.args[0]).node).toMatchObject({ type: "BinaryExpression" });

    const split = parse(":: A\n<<include $x + 1>>");
    const macro = asMacro(split.ast.passages[0]!.body[0]);
    expect(macro.args).toHaveLength(3);
    expect(macro.args.map((arg) => arg.kind)).toEqual(["expr", "invalid", "expr"]);
  });

  it("parses backtick arguments as one expression", () => {
    const macro = asMacro(firstPassage(":: A\n<<include `$x + 1`>>").body[0]);
    expect(macro.args).toHaveLength(1);
    expect(asExprArg(macro.args[0]).node).toMatchObject({ type: "BinaryExpression" });
  });

  it("reports template literals used as macro arguments", () => {
    const source = ':: A\n<<include `${State.local["activeRs"]} Status`>>';
    const result = parse(source);
    const substitution = source.indexOf("${");

    expect(result.diagnostics).toEqual([
      {
        severity: "error",
        code: "template-literal-macro-argument",
        message: "template literals cannot be used as macro arguments",
        start: substitution,
        end: substitution + 2,
      },
    ]);
  });

  it("parses multiple bare words as separate literal arguments", () => {
    const macro = asMacro(firstPassage(":: A\n<<include Passage Name>>").body[0]);
    expect(macro.args).toHaveLength(2);
    expect(macro.args.map((arg) => (asExprArg(arg).node as { value?: string }).value)).toEqual([
      "Passage",
      "Name",
    ]);
  });
});

describe("parser / fixture", () => {
  it("parses fixture/0-basic.twee without diagnostics", () => {
    const source = readFileSync(new URL("../fixture/0-basic.twee", import.meta.url), "utf8");
    const result = parse(source);
    expect(result.diagnostics).toEqual([]);
    expect(result.ast.passages).toHaveLength(8);
    expect(result.ast.passages.map((passage) => passage.name)).toEqual([
      "FallenStar Basic Research Item",
      "FallenStar Basic Research Status",
      "FallenStar Basic Research",
      "FallenStar Basic Research Cont",
      "FallenStar Basic Research Park Talk To Yui Option",
      "FallenStar Basic Research Park Talk To Yui",
      "FallenStar Basic Research Park Tell Yui Option",
      "FallenStar Basic Research Park Tell Yui",
    ]);
  });
});
