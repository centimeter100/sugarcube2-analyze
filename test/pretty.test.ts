import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lower } from "../src/lower/index.js";
import { parse } from "../src/parser/index.js";
import { formatAst, formatCond, formatIr } from "../src/pretty/index.js";

const SOURCE = [
  ":: Start [tag one]",
  '/% { "require": ["foo"], "effect": ["bar"] } %/',
  "<<set $x = $y + 1>>",
  "<<if $x != null>>[[Go|Next][$z = 2]]<</if>>",
].join("\n");

describe("pretty / AST", () => {
  it("prints passages, tags, macros, args and links", () => {
    const text = formatAst(parse(SOURCE).ast);

    expect(text).toContain('TweeFile passages=1');
    expect(text).toContain('Passage "Start" tags=[tag, one]');
    expect(text).toContain('Macro "set" args="$x = $y + 1"');
    expect(text).toContain('Arg expr "$x = $y + 1" -> ($x = ($y + 1))');
    expect(text).toContain('Link text="Go" target="Next" external=false');
    expect(text).toContain("setter: ($z = 2)");
  });

  it("can include spans and omit text nodes", () => {
    const withSpans = formatAst(parse(SOURCE).ast, { spans: true });
    expect(withSpans).toMatch(/TweeFile passages=1 \[\d+\.\.\d+\)/);

    const withoutText = formatAst(parse(SOURCE).ast, { text: false });
    expect(withoutText).not.toContain("Text ");
  });
});

describe("pretty / IR", () => {
  const file = lower(parse(SOURCE).ast).file;

  it("prints config, defs, branches and links", () => {
    const text = formatIr(file);

    expect(text).toContain('LoweredFile passages=1');
    expect(text).toContain('config require=[$foo] effect=[$bar]');
    expect(text).toContain("def $x");
    expect(text).toContain("branch");
    expect(text).toContain("if defined($x):");
    expect(text).toContain('link "Next"');
    expect(text).toContain("setter:");
    expect(text).toContain("def $z");
  });

  it("prints an empty container link body explicitly", () => {
    const empty = lower(parse(':: A\n<<link "text" "Target">><</link>>').ast).file;
    expect(formatIr(empty)).toContain("body: []");
  });

  it("prints an empty link setter explicitly", () => {
    const empty = lower(parse(":: A\n[[Text|Target][$x]]").ast).file;
    expect(formatIr(empty)).toContain("setter: []");
  });

  it("formats conditions", () => {
    expect(formatCond({ kind: "unknown", uses: [] })).toBe("unknown");
    expect(formatCond({ kind: "truthy", var: { name: "$a", start: 0, end: 2 } })).toBe(
      "truthy($a)",
    );
    expect(formatCond({ kind: "falsy", var: { name: "$b", start: 3, end: 5 } })).toBe(
      "falsy($b)",
    );
    expect(
      formatCond({
        kind: "and",
        left: { kind: "defined", var: { name: "$a", start: 0, end: 2 } },
        right: { kind: "undefined", var: { name: "$b", start: 3, end: 5 } },
      }),
    ).toBe("(defined($a) && undefined($b))");
  });

  it("prints unknown macro calls", () => {
    const text = formatIr(lower(parse(':: A\n<<myWidget $x>>').ast).file);
    expect(text).toContain('macro "myWidget" args="$x"');
  });

  it("formats the fixture", () => {
    const source = readFileSync(new URL("../fixture/0-basic.twee", import.meta.url), "utf8");
    const fixture = lower(parse(source).ast).file;
    const text = formatIr(fixture);

    expect(text).toContain('Passage "FallenStar Basic Research Item"');
    expect(text).toContain('link "FallenStar Basic Research"');
    expect(text).toContain("def $fsRsStatus");
  });
});
