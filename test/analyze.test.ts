import { describe, expect, it } from "vitest";
import {
  AssociatedKey,
  ProgramPoint,
  ProgramPointSet,
  analyzeBody,
  type GlobalEnv,
} from "../src/analyze/dataflow.js";
import { lower } from "../src/lower/index.js";
import { parse } from "../src/parser/index.js";

interface AnalyzeResult {
  defined: Set<string>;
  keys: number[];
}

function analyze(source: string, initial: string[] = []): AnalyzeResult {
  const parsed = parse(source);
  const lowered = lower(parsed.ast);

  expect(parsed.diagnostics).toEqual([]);
  expect(lowered.diagnostics).toEqual([]);

  const global: GlobalEnv = {
    passages: Object.fromEntries(
      lowered.file.passages.map((passage) => [passage.name, passage]),
    ),
    widgets: {},
  };

  const keyGen = new AssociatedKey();
  const main = new ProgramPoint(keyGen.next(), new Set(initial));
  const init = new ProgramPointSet(main, []);
  expect(keyGen.counter).toBe(1);

  const passage = lowered.file.passages[0]!;
  const result = analyzeBody(init, passage.body, global, keyGen, () => {});
  expect(result.main.key).toBe(0);

  return {
    defined: result.main.defined,
    keys: [result.main.key, ...result.pps.map((point) => point.key)],
  };
}

describe("analyzeBody", () => {
  it("starts from a single key-0 program point", () => {
    const result = analyze(":: A\n<<set $x = 1>>");
    expect(result.keys).toEqual([0]);
  });

  it("applies def and kill", () => {
    expect([...analyze(":: A\n<<set $x = 1>>").defined]).toEqual(["$x"]);
    expect([...analyze(":: A\n<<set $x = 1, $y = 2>>").defined]).toEqual(["$x", "$y"]);

    const killed = analyze(":: A\n<<set $x = 1, $y = 2>><<unset $x>>");
    expect(killed.defined.has("$x")).toBe(false);
    expect(killed.defined.has("$y")).toBe(true);
  });

  it("treats set to null as kill", () => {
    const result = analyze(":: A\n<<set $x = 1>><<set $x = null>>");
    expect(result.defined.has("$x")).toBe(false);
  });

  it("treats a missing else as an implicit empty else", () => {
    const result = analyze(":: A\n<<if $x>><<set $y = 1>><</if>>");

    expect(result.defined.has("$y")).toBe(false);
    expect(result.defined.has("$x")).toBe(false);
  });

  it("keeps variables defined on every branch", () => {
    const withElse = analyze(
      ":: A\n<<if $x>><<set $y = 1>><<else>><<set $y = 2>><</if>>",
    );
    expect(withElse.defined.has("$y")).toBe(true);

    const withElseIf = analyze(
      [
        ":: A",
        "<<if $a == null>><<set $y = 1>>",
        "<<elseif $b != null>><<set $y = 2>>",
        "<<else>><<set $y = 3>>",
        "<</if>>",
      ].join("\n"),
    );
    expect(withElseIf.defined.has("$y")).toBe(true);
  });

  it("drops variables not defined on every branch", () => {
    const thenOnly = analyze(
      ":: A\n<<if $a == null>><<set $y = 1>><<elseif $b != null>><<set $z = 2>><</if>>",
    );
    expect(thenOnly.defined.has("$y")).toBe(false);
    expect(thenOnly.defined.has("$z")).toBe(false);
  });

  it("intersects branch writes with the incoming state", () => {
    const result = analyze(
      ":: A\n<<if $cond>><<unset $x>><<else>><<set $x = 1>><</if>>",
      ["$x"],
    );

    expect(result.defined.has("$x")).toBe(false);
  });

  it("keeps incoming definitions that survive every path", () => {
    const result = analyze(":: A\n<<if $cond>><<set $y = 1>><</if>>", ["$x"]);

    expect(result.defined.has("$x")).toBe(true);
    expect(result.defined.has("$y")).toBe(false);
  });

  it("treats unknown macros as black boxes", () => {
    const result = analyze(
      ':: A\n<<set $x = 1>><<myWidget "arg">><<anotherWidget $x>>',
    );

    expect([...result.defined]).toEqual(["$x"]);
  });
});
