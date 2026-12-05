import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  BranchNode,
  Cond,
  CoreNode,
  DefNode,
  IncludeNode,
  KillNode,
  LinkNode,
} from "../src/lower/ir.js";
import { lower, lowerCond, collectVarUses } from "../src/lower/index.js";
import { parse } from "../src/parser/index.js";
import { parseStrictExpression } from "../src/parser/twinescript.js";

function parseAndLower(source: string) {
  return lower(parse(source).ast);
}

function bodyOf(source: string): CoreNode[] {
  const result = parseAndLower(source);
  expect(result.diagnostics).toEqual([]);
  return result.file.passages[0]!.body;
}

function asDef(node: CoreNode | undefined): DefNode {
  expect(node).toMatchObject({ kind: "def" });
  return node as DefNode;
}

function asKill(node: CoreNode | undefined): KillNode {
  expect(node).toMatchObject({ kind: "kill" });
  return node as KillNode;
}

function asBranch(node: CoreNode | undefined): BranchNode {
  expect(node).toMatchObject({ kind: "branch" });
  return node as BranchNode;
}

function asInclude(node: CoreNode | undefined): IncludeNode {
  expect(node).toMatchObject({ kind: "include" });
  return node as IncludeNode;
}

function asLink(node: CoreNode | undefined): LinkNode {
  expect(node).toMatchObject({ kind: "link" });
  return node as LinkNode;
}

function cond(expression: string): Cond {
  const parsed = parseStrictExpression(expression, 0, expression.length);
  expect(parsed.error).toBeUndefined();
  expect(parsed.expr).not.toBeNull();
  return lowerCond(parsed.expr!);
}

describe("lower / config", () => {
  it("parses require/effect and prefixes the sigil", () => {
    const result = parseAndLower(
      [
        ":: A",
        '/% { "require": ["foo", "bar"], "effect": ["baz"] } %/',
        "body",
      ].join("\n"),
    );

    expect(result.diagnostics).toEqual([]);
    const config = result.file.passages[0]!.config;
    expect(config?.require).toEqual(["$foo", "$bar"]);
    expect(config?.effect).toEqual(["$baz"]);
  });

  it("only considers the first leading comment", () => {
    const blockFirst = parseAndLower(
      [':: A', '/* block */ /% { "require": ["foo"] } %/'].join("\n"),
    );
    expect(blockFirst.file.passages[0]!.config).toBeUndefined();

    const twineFirst = parseAndLower(
      [':: A', '/% { "require": ["foo"] } %/', '/% { "require": ["bar"] } %/'].join("\n"),
    );
    expect(twineFirst.file.passages[0]!.config?.require).toEqual(["$foo"]);
  });

  it("ignores malformed JSON silently", () => {
    const result = parseAndLower([':: A', "/% { nope } %/"].join("\n"));
    expect(result.diagnostics).toEqual([]);
    expect(result.file.passages[0]!.config).toBeUndefined();
  });

  it("warns when valid JSON is not an object", () => {
    const result = parseAndLower([':: A', "/% [] %/"].join("\n"));
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "config-not-object", severity: "warning" }),
    ]);
    expect(result.file.passages[0]!.config).toBeUndefined();
  });

  it("reports invalid fields and variables", () => {
    const result = parseAndLower(
      [':: A', '/% { "require": "foo", "effect": [1] } %/'].join("\n"),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "invalid-config-field" }),
      expect.objectContaining({ code: "invalid-config-variable" }),
    ]);
  });

  it("warns about unknown fields and duplicates", () => {
    const result = parseAndLower(
      [':: A', '/% { "require": ["foo", "foo"], "other": [] } %/'].join("\n"),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "unknown-config-field" }),
      expect.objectContaining({ code: "duplicate-config-variable" }),
    ]);
    expect(result.file.passages[0]!.config?.require).toHaveLength(1);
  });
});

describe("lower / conditions", () => {
  it("recognizes nullish and undefined comparisons", () => {
    expect(cond("$x == null")).toMatchObject({ kind: "undefined", var: { name: "$x" } });
    expect(cond("null != $x")).toMatchObject({ kind: "defined", var: { name: "$x" } });
    expect(cond("$x === undefined")).toMatchObject({ kind: "undefined", var: { name: "$x" } });
    expect(cond("$x !== undefined")).toMatchObject({ kind: "defined", var: { name: "$x" } });
    expect(cond('typeof $x === "undefined"')).toMatchObject({
      kind: "undefined",
      var: { name: "$x" },
    });
  });

  it("recognizes def and ndef", () => {
    expect(cond("def $x")).toMatchObject({ kind: "defined", var: { name: "$x" } });
    expect(cond("ndef $x")).toMatchObject({ kind: "undefined", var: { name: "$x" } });
  });

  it("refines && and collapses || to unknown", () => {
    expect(cond("$x == null && $y != null")).toMatchObject({
      kind: "and",
      left: { kind: "undefined", var: { name: "$x" } },
      right: { kind: "defined", var: { name: "$y" } },
    });
    expect(cond("$x == null || $y == null")).toEqual({ kind: "unknown", uses: [] });
  });

  it("negates definedness facts", () => {
    expect(cond("!($x == null)")).toMatchObject({ kind: "defined", var: { name: "$x" } });
    expect(cond("!($x != null)")).toMatchObject({ kind: "undefined", var: { name: "$x" } });
    expect(cond("!($x && $y)")).toMatchObject({
      kind: "or",
      left: { kind: "falsy", var: { name: "$x" } },
      right: { kind: "falsy", var: { name: "$y" } },
    });
  });

  it("lowers bare tracked variables to truthiness", () => {
    expect(cond("$x")).toMatchObject({ kind: "truthy", var: { name: "$x" } });
    expect(cond("_x")).toMatchObject({ kind: "truthy", var: { name: "_x" } });
    expect(cond("!$x")).toMatchObject({ kind: "falsy", var: { name: "$x" } });
    expect(cond("!!$x")).toMatchObject({ kind: "truthy", var: { name: "$x" } });
    expect(cond("!_x")).toMatchObject({ kind: "falsy", var: { name: "_x" } });
  });

  it("treats unsupported patterns as unknown and keeps their variable uses", () => {
    expect(cond("$x === null")).toMatchObject({
      kind: "unknown",
      uses: [{ name: "$x", mode: "read" }],
    });
    expect(cond("$x.foo == null")).toMatchObject({
      kind: "unknown",
      uses: [{ name: "$x", mode: "read" }],
    });
    expect(cond("$x == 0")).toMatchObject({
      kind: "unknown",
      uses: [{ name: "$x", mode: "read" }],
    });
    expect(cond("$x.foo")).toMatchObject({
      kind: "unknown",
      uses: [{ name: "$x", mode: "read" }],
    });
    expect(cond("foo")).toEqual({ kind: "unknown", uses: [] });
  });

  it("keeps reads but drops probes when collapsing ||", () => {
    expect(cond("$x != null || $x.foo")).toMatchObject({
      kind: "unknown",
      uses: [{ name: "$x", mode: "read" }],
    });

    expect(cond("$x != null || $y != null")).toEqual({ kind: "unknown", uses: [] });

    expect(cond("$x != null && $x.foo")).toMatchObject({
      kind: "and",
      left: { kind: "defined", var: { name: "$x" } },
      right: {
        kind: "unknown",
        uses: [{ name: "$x", mode: "read" }],
      },
    });
  });

  it("collects every tracked variable inside unknown expressions", () => {
    expect(cond("foo($a, $b + _c)")).toMatchObject({
      kind: "unknown",
      uses: [
        { name: "$a", mode: "read" },
        { name: "$b", mode: "read" },
        { name: "_c", mode: "read" },
      ],
    });

    expect(cond("$obj[$key]")).toMatchObject({
      kind: "unknown",
      uses: [
        { name: "$obj", mode: "read" },
        { name: "$key", mode: "read" },
      ],
    });

    expect(cond("typeof $x === 'string'")).toMatchObject({
      kind: "unknown",
      uses: [{ name: "$x", mode: "probe" }],
    });
  });

  it("distinguishes reads from plain assignment targets", () => {
    const usesOf = (expression: string): string[] => {
      const parsed = parseStrictExpression(expression, 0, expression.length);
      expect(parsed.error).toBeUndefined();
      return collectVarUses(parsed.expr!).map((use) => `${use.name}:${use.mode}`);
    };

    expect(usesOf("$x = $y + 1")).toEqual(["$y:read"]);
    expect(usesOf("$x += $y")).toEqual(["$x:read", "$y:read"]);
    expect(usesOf("$x.foo = $y")).toEqual(["$x:read", "$y:read"]);
    expect(usesOf("$x[$key] = $y")).toEqual(["$x:read", "$key:read", "$y:read"]);
    expect(usesOf("$x++")).toEqual(["$x:read"]);
    expect(usesOf("typeof $x")).toEqual(["$x:probe"]);
  });
});

describe("lower / data-flow nodes", () => {
  it("lowers set and unset", () => {
    const def = asDef(bodyOf(":: A\n<<set $x to 1>>")[0]);
    expect(def.vars.map((v) => v.name)).toEqual(["$x"]);

    const memberDef = asDef(bodyOf(":: A\n<<set $obj.foo = 1>>")[0]);
    expect(memberDef.vars.map((v) => v.name)).toEqual(["$obj"]);

    const kill = asKill(bodyOf(":: A\n<<unset $x>>")[0]);
    expect(kill.vars.map((v) => v.name)).toEqual(["$x"]);
  });

  it("lowers comma-separated assignments and unset targets", () => {
    const defs = bodyOf(":: A\n<<set $x = 1, $y = 2>>");
    expect(defs.map((node) => node.kind)).toEqual(["def", "def"]);
    expect((defs[0] as DefNode).vars.map((v) => v.name)).toEqual(["$x"]);
    expect((defs[1] as DefNode).vars.map((v) => v.name)).toEqual(["$y"]);

    const kills = bodyOf(":: A\n<<unset $x, $y>>");
    expect(kills.map((node) => node.kind)).toEqual(["kill", "kill"]);
  });

  it("drops assignments to non-story variables", () => {
    expect(bodyOf(':: A\n<<set V.daily["x"] = true>>')).toEqual([]);
    expect(bodyOf(":: A\n<<set setup.foo = 1>>")).toEqual([]);
  });

  it("treats set to null as kill", () => {
    expect(bodyOf(":: A\n<<set $x = null>>")[0]).toMatchObject({
      kind: "kill",
      vars: [{ name: "$x" }],
    });

    expect(bodyOf(":: A\n<<set $x to null>>")[0]).toMatchObject({ kind: "kill" });

    const mixed = bodyOf(":: A\n<<set $x = null, $y = 1>>");
    expect(mixed.map((node) => node.kind)).toEqual(["kill", "def"]);

    const member = asDef(bodyOf(":: A\n<<set $obj.foo = null>>")[0]);
    expect(member.vars.map((v) => v.name)).toEqual(["$obj"]);
  });

  it("lowers an if / elseif / else chain", () => {
    const branch = asBranch(
      bodyOf(
        ":: A\n<<if $a == null>><<set $x = 1>><<elseif $b != null>><<set $y = 2>><<else>><<set $z = 3>><</if>>",
      )[0],
    );

    expect(branch.arms).toHaveLength(2);

    const [firstCond, firstBody] = branch.arms[0]!;
    expect(firstCond).toMatchObject({ kind: "undefined", var: { name: "$a" } });
    expect(asDef(firstBody[0]).vars.map((v) => v.name)).toEqual(["$x"]);

    const [secondCond, secondBody] = branch.arms[1]!;
    expect(secondCond).toMatchObject({ kind: "defined", var: { name: "$b" } });
    expect(asDef(secondBody[0]).vars.map((v) => v.name)).toEqual(["$y"]);

    expect(asDef(branch.else?.[0]).vars.map((v) => v.name)).toEqual(["$z"]);
  });

  it("omits else when the chain has no else arm", () => {
    const branch = asBranch(bodyOf(":: A\n<<if $a>><<set $x = 1>><</if>>")[0]);
    expect(branch.arms).toHaveLength(1);
    expect(branch.else).toBeUndefined();
  });

  it("uses truthy conditions for bare variables in branches", () => {
    const branch = asBranch(bodyOf(":: A\n<<if $a && $b>><<set $x = 1>><</if>>")[0]);

    expect(branch.arms[0]![0]).toMatchObject({
      kind: "and",
      left: { kind: "truthy", var: { name: "$a" } },
      right: { kind: "truthy", var: { name: "$b" } },
    });
  });

  it("lowers include and markup links", () => {
    const include = asInclude(bodyOf(":: A\n<<include Target>>")[0]);
    expect(include).toMatchObject({ target: "Target" });

    const dynamicInclude = asInclude(bodyOf(":: A\n<<include $target>>")[0]);
    expect(dynamicInclude).toMatchObject({ target: null });

    const link = asLink(bodyOf(":: A\n[[Text|Target][$x = 1]]")[0]);
    expect(link).toMatchObject({ target: "Target" });
    expect(asDef(link.setter?.[0]).vars.map((v) => v.name)).toEqual(["$x"]);

    const dynamicTarget = asLink(bodyOf(":: A\n[[$go]]")[0]);
    expect(dynamicTarget).toMatchObject({ target: null });
  });

  it("treats external links as non-passage targets but keeps setters", () => {
    const usage = asLink(bodyOf(":: A\n[[Text|https://example.com][$x = 1]]")[0]);
    expect(usage).toMatchObject({ target: null });
    expect(asDef(usage.setter?.[0]).vars.map((v) => v.name)).toEqual(["$x"]);
  });

  it("lowers link macros with markup or string targets", () => {
    const markup = asLink(
      bodyOf(
        ":: A\n<<link [[Text|Target][$x = 1]]>><<set $y = 2>><</link>>",
      )[0],
    );
    expect(markup).toMatchObject({ target: "Target" });
    expect(asDef(markup.setter?.[0]).vars.map((v) => v.name)).toEqual(["$x"]);
    expect(asDef(markup.body?.[0]).vars.map((v) => v.name)).toEqual(["$y"]);

    const strings = asLink(
      bodyOf(':: A\n<<link "返回" "FallenStar Park">><<set $x = 1>><</link>>')[0],
    );
    expect(strings).toMatchObject({ target: "FallenStar Park" });
    expect(strings.body).toHaveLength(1);

    const noTarget = asLink(bodyOf(':: A\n<<link "Only text">><<set $x = 1>><</link>>')[0]);
    expect(noTarget).toMatchObject({ target: null });
  });

  it("always gives container links a body array", () => {
    const empty = asLink(bodyOf(':: A\n<<link "text" "Target">><</link>>')[0]);
    expect(empty).toMatchObject({ target: "Target", body: [] });

    const emptyMarkup = asLink(bodyOf(":: A\n<<link [[Text|Target]]>><</link>>")[0]);
    expect(emptyMarkup).toMatchObject({ target: "Target", body: [] });

    const emptyWithSetter = asLink(
      bodyOf(":: A\n<<link [[Text|Target][$x = 1]]>><</link>>")[0],
    );
    expect(emptyWithSetter).toMatchObject({ target: "Target", body: [] });
    expect(asDef(emptyWithSetter.setter?.[0]).vars.map((v) => v.name)).toEqual(["$x"]);

    const markup = asLink(bodyOf(":: A\n[[Text|Target][$x = 1]]")[0]);
    expect(markup.body).toBeUndefined();
    expect(markup.setter).toBeDefined();

    const button = asLink(bodyOf(':: A\n<<button "text">><</button>>')[0]);
    expect(button).toMatchObject({ target: null, body: [] });
  });

  it("refines setter nodes and preserves empty setters", () => {
    const kill = asLink(bodyOf(":: A\n[[Text|Target][$x = null]]")[0]);
    expect(kill.setter?.[0]).toMatchObject({ kind: "kill" });

    const unsupported = asLink(bodyOf(":: A\n[[Text|Target][$x]]")[0]);
    expect(unsupported.setter).toEqual([]);

    const macroUnsupported = asLink(
      bodyOf(":: A\n<<link [[Text|Target][$x]]>><</link>>")[0],
    );
    expect(macroUnsupported.setter).toEqual([]);
  });

  it("preserves unknown macro calls as black boxes", () => {
    const nodes = bodyOf(':: A\n<<myWidget $x, "foo">>');

    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      kind: "macro",
      name: "myWidget",
      rawArgs: '$x, "foo"',
    });

    const link = asLink(
      bodyOf(":: A\n<<link [[Text|Target]]>><<myWidget>><</link>>")[0],
    );
    expect(link.body?.[0]).toMatchObject({ kind: "macro", name: "myWidget" });
  });

  it("still drops known macros without data-flow meaning", () => {
    expect(bodyOf(':: A\n<<print $x>><<goto "X">>')).toEqual([]);
    expect(bodyOf(":: A\n<<nobr>><<set $x = 1>><</nobr>>").map((node) => node.kind)).toEqual([
      "def",
    ]);
  });

  it("drops widget definitions and opaque macros", () => {
    expect(bodyOf(':: A\n<<widget "foo">><<set $x = 1>><</widget>>')).toEqual([]);
    expect(
      bodyOf(
        ":: A\n<<script>><<set $x = 1>><</script>><<run $y = 1>><<for $i = 0; $i < 1; $i++>><<set $z = 1>><</for>>",
      ),
    ).toEqual([]);
  });
});

describe("lower / target spans", () => {
  it("records spans for static include targets", () => {
    const bare = ":: A\n<<include Target>>";
    const bareInclude = asInclude(parseAndLower(bare).file.passages[0]!.body[0]);
    expect(bare.slice(bareInclude.targetSpan!.start, bareInclude.targetSpan!.end)).toBe("Target");

    const quoted = ':: A\n<<include "Target Name">>';
    const quotedInclude = asInclude(parseAndLower(quoted).file.passages[0]!.body[0]);
    expect(
      quoted.slice(quotedInclude.targetSpan!.start, quotedInclude.targetSpan!.end),
    ).toBe('"Target Name"');

    const dynamic = ":: A\n<<include $target>>";
    expect(asInclude(parseAndLower(dynamic).file.passages[0]!.body[0]).targetSpan).toBeUndefined();
  });

  it("records spans for static link targets", () => {
    const markup = ":: A\n[[Text|Target]]";
    const markupLink = asLink(parseAndLower(markup).file.passages[0]!.body[0]);
    expect(markup.slice(markupLink.targetSpan!.start, markupLink.targetSpan!.end)).toBe("Target");

    const self = ":: A\n[[Target]]";
    const selfLink = asLink(parseAndLower(self).file.passages[0]!.body[0]);
    expect(self.slice(selfLink.targetSpan!.start, selfLink.targetSpan!.end)).toBe("Target");

    const macro = ':: A\n<<link "Text" "Target Name">><</link>>';
    const macroLink = asLink(parseAndLower(macro).file.passages[0]!.body[0]);
    expect(macro.slice(macroLink.targetSpan!.start, macroLink.targetSpan!.end)).toBe(
      '"Target Name"',
    );

    const dynamic = ":: A\n[[$target]]";
    expect(asLink(parseAndLower(dynamic).file.passages[0]!.body[0]).targetSpan).toBeUndefined();

    const external = ":: A\n[[Text|https://example.com]]";
    expect(asLink(parseAndLower(external).file.passages[0]!.body[0]).targetSpan).toBeUndefined();
  });
});

describe("lower / variable uses", () => {
  it("records reads on set assignments", () => {
    const def = asDef(bodyOf(":: A\n<<set $bar = $foo + 1>>")[0]);
    expect(def.uses).toMatchObject([{ name: "$foo", mode: "read" }]);

    const compound = asDef(bodyOf(":: A\n<<set $x += $y>>")[0]);
    expect(compound.uses).toMatchObject([
      { name: "$x", mode: "read" },
      { name: "$y", mode: "read" },
    ]);

    const member = asDef(bodyOf(":: A\n<<set $obj.foo = $value>>")[0]);
    expect(member.uses).toMatchObject([
      { name: "$obj", mode: "read" },
      { name: "$value", mode: "read" },
    ]);
  });

  it("only kills bare unset targets", () => {
    const plain = asKill(bodyOf(":: A\n<<set $x = null>>")[0]);
    expect(plain.uses).toEqual([]);

    expect(bodyOf(":: A\n<<unset $obj.foo>>")[0]).toMatchObject({
      kind: "use",
      uses: [{ name: "$obj", mode: "read" }],
    });

    expect(bodyOf(":: A\n<<unset $obj[$key]>>")[0]).toMatchObject({
      kind: "use",
      uses: [
        { name: "$obj", mode: "read" },
        { name: "$key", mode: "read" },
      ],
    });

    expect(bodyOf(":: A\n<<unset $x, $obj.foo, $y>>").map((node) => node.kind)).toEqual([
      "kill",
      "use",
      "kill",
    ]);
  });

  it("keeps reads from assignments to untracked targets", () => {
    const [node] = bodyOf(":: A\n<<set setup.foo = $x + 1>>");
    expect(node).toMatchObject({
      kind: "use",
      uses: [{ name: "$x", mode: "read" }],
    });

    expect(bodyOf(":: A\n<<set setup.foo = 1>>")).toEqual([]);
  });

  it("records reads from include and link expressions", () => {
    const include = asInclude(bodyOf(":: A\n<<include $target>>")[0]);
    expect(include.uses).toMatchObject([{ name: "$target", mode: "read" }]);

    const markup = asLink(bodyOf(":: A\n[[$text|$target][$x = $y]]")[0]);
    expect(markup.uses).toMatchObject([
      { name: "$text", mode: "read" },
      { name: "$target", mode: "read" },
    ]);
    expect(asDef(markup.setter?.[0]).uses).toMatchObject([{ name: "$y", mode: "read" }]);

    const macro = asLink(bodyOf(':: A\n<<link $text $target>><</link>>')[0]);
    expect(macro.uses).toMatchObject([
      { name: "$text", mode: "read" },
      { name: "$target", mode: "read" },
    ]);

    const button = asLink(bodyOf(":: A\n<<button $text $target>><</button>>")[0]);
    expect(button.uses).toMatchObject([
      { name: "$text", mode: "read" },
      { name: "$target", mode: "read" },
    ]);
  });

  it("records reads from unknown widget arguments", () => {
    const [node] = bodyOf(':: A\n<<myWidget $x "foo" _tmp>>');
    expect(node).toMatchObject({
      kind: "macro",
      uses: [
        { name: "$x", mode: "read" },
        { name: "_tmp", mode: "read" },
      ],
    });
  });
});

describe("lower / fixture", () => {
  it("lowers fixture/0-basic.twee without diagnostics", () => {
    const source = readFileSync(new URL("../fixture/0-basic.twee", import.meta.url), "utf8");
    const result = lower(parse(source).ast);

    expect(result.diagnostics).toEqual([]);
    expect(result.file.passages).toHaveLength(8);
    expect(result.file.passages.every((passage) => passage.config === undefined)).toBe(true);

    const kinds = new Set(result.file.passages.flatMap((passage) => passage.body.map((node) => node.kind)));
    expect(kinds).toContain("def");
    expect(kinds).toContain("branch");
    expect(kinds).toContain("link");
    expect(kinds).toContain("macro");
  });
});
