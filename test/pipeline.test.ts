import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAndLower } from "../src/pipeline.js";

describe("parseAndLower", () => {
  it("combines parser and lower diagnostics", () => {
    const result = parseAndLower(
      [
        ":: A",
        '/% { "require": ["foo"], "other": [] } %/',
        "<<set $x = >>",
        "<<if $x == null>>",
      ].join("\n"),
    );

    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "twinescript-parse-error",
      "unclosed-macro",
      "unknown-config-field",
    ]);
    expect(result.ast.passages).toHaveLength(1);
    expect(result.file.passages).toHaveLength(1);
  });

  it("lowers the fixture without diagnostics", () => {
    const source = readFileSync(new URL("../fixture/0-basic.twee", import.meta.url), "utf8");
    const result = parseAndLower(source);

    expect(result.diagnostics).toEqual([]);
    expect(result.file.passages).toHaveLength(8);
    expect(result.ast.passages).toHaveLength(8);

    const kinds = new Set<string>();
    const walk = (nodes: typeof result.file.passages[number]["body"]): void => {
      for (const node of nodes) {
        kinds.add(node.kind);
        if (node.kind === "branch") {
          for (const [, body] of node.arms) walk(body);
          if (node.else) walk(node.else);
        } else if (node.kind === "link") {
          if (node.body) walk(node.body);
          if (node.setter) walk(node.setter);
        }
      }
    };

    for (const passage of result.file.passages) walk(passage.body);

    expect([...kinds].sort()).toEqual(["branch", "def", "link", "macro"]);
  });
});
