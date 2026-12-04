import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  analyzePassage,
  type GlobalEnv,
  type ProgramPoint,
  type ProgramPointSet,
} from "../src/analyze/dataflow.js";
import type { DataflowError } from "../src/analyze/error.js";
import type { LoweredPassage } from "../src/lower/ir.js";
import { parseAndLower } from "../src/pipeline.js";

interface PassageAnalysis {
  passage: LoweredPassage;
  points: ProgramPointSet;
  errors: DataflowError[];
}

function analyzeFixture(name: string): PassageAnalysis[] {
  const source = readFileSync(new URL(`../fixture/${name}`, import.meta.url), "utf8");
  const { file, diagnostics } = parseAndLower(source);

  expect(diagnostics).toEqual([]);

  const global: GlobalEnv = {
    passages: Object.fromEntries(
      file.passages.map((passage) => [passage.name, passage]),
    ),
    widgets: {},
  };

  return file.passages.map((passage) => {
    const errors: DataflowError[] = [];
    const points = analyzePassage(passage, global, (error) => errors.push(error));
    return { passage, points, errors };
  });
}

function pointSnapshot(point: ProgramPoint): {
  key: number;
  defined: string[];
  usage: string | null;
} {
  return {
    key: point.key,
    defined: [...point.defined].sort(),
    usage:
      point.usage == null
        ? null
        : `${point.usage.kind} -> ${point.usage.target ?? "<none>"}`,
  };
}

function snapshot(result: PassageAnalysis): {
  name: string;
  main: ReturnType<typeof pointSnapshot>;
  pps: ReturnType<typeof pointSnapshot>[];
  errors: DataflowError[];
} {
  return {
    name: result.passage.name,
    main: pointSnapshot(result.points.main),
    pps: result.points.pps.map(pointSnapshot),
    errors: result.errors,
  };
}

function variableErrors(errors: DataflowError[]): string[] {
  return errors
    .filter((error) => error.kind === "VariableNotAvailable")
    .map((error) => error.variable);
}

describe("analyze / fixture 1-va-test", () => {
  const results = analyzeFixture("1-va-test.twee");

  it("applies require at the start of a passage", () => {
    const require0 = snapshot(results[0]!);
    expect(require0.main.defined).toEqual(["$bar", "$foo"]);

    const require1 = snapshot(results[1]!);
    expect(require1.main.defined).toEqual(["$bar", "$baz", "$foo"]);
  });

  it("applies include requirements and effects", () => {
    const good = snapshot(results[2]!);
    expect(good.main.defined).toEqual(["$bar", "$baz", "$foo"]);
    expect(good.errors).toEqual([]);

    const bad = snapshot(results[3]!);
    expect(variableErrors(bad.errors)).toEqual(["$baz"]);
  });

  it("checks links against the state at click time", () => {
    const link = snapshot(results[4]!);
    expect(link.main.defined).toEqual(["$bar", "$baz"]);
    expect(link.pps).toEqual([
      {
        key: 1,
        defined: ["$bar", "$baz"],
        usage: "link -> Require 1",
      },
    ]);
    expect(link.errors).toEqual([]);

    const callback = snapshot(results[5]!);
    expect(callback.main.defined).toEqual(["$bar"]);
    expect(callback.pps).toEqual([
      {
        key: 1,
        defined: ["$bar"],
        usage: "link -> Require 1",
      },
    ]);
    expect(callback.errors).toEqual([]);
  });

  it("checks links inside branches with branch-local definitions", () => {
    const branch = snapshot(results[6]!);
    expect(branch.main.defined).toEqual([]);
    expect(branch.pps).toEqual([
      {
        key: 1,
        defined: ["$bar", "$baz"],
        usage: "link -> Require 1",
      },
    ]);
    expect(branch.errors).toEqual([]);
  });
});
