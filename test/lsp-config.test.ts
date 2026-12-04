import { describe, expect, it } from "vitest";
import { mergeT3ltConfigs, parseT3ltConfig } from "../src/lsp/config.js";

describe("parseT3ltConfig", () => {
  it("reads widget effects from YAML and normalizes variable names", () => {
    const result = parseT3ltConfig(
      [
        "sugarcube-2:",
        "  macros:",
        "    myWidget:",
        "      container: true",
        '      effect: ["foo", "$bar", "foo"]',
      ].join("\n"),
      "t3lt.twee-config.yml",
    );

    expect(result.widgets).toEqual({
      myWidget: { effect: ["$foo", "$bar"] },
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "t3lt-config-duplicate-effect",
        filename: "t3lt.twee-config.yml",
      }),
    ]);
  });

  it("reads widget effects from JSON", () => {
    const result = parseT3ltConfig(
      JSON.stringify({
        "sugarcube-2": {
          macros: {
            myWidget: { effect: ["foo"] },
          },
        },
      }),
      "t3lt.twee-config.json",
    );

    expect(result.widgets).toEqual({ myWidget: { effect: ["$foo"] } });
    expect(result.diagnostics).toEqual([]);
  });

  it("supports YAML merge keys", () => {
    const result = parseT3ltConfig(
      [
        "defaults: &defaults",
        '  effect: ["foo"]',
        "sugarcube-2:",
        "  macros:",
        "    myWidget:",
        "      <<: *defaults",
      ].join("\n"),
      "t3lt.twee-config.yml",
    );

    expect(result.widgets).toEqual({ myWidget: { effect: ["$foo"] } });
  });

  it("reports invalid effects and invalid variable names", () => {
    const result = parseT3ltConfig(
      [
        "sugarcube-2:",
        "  macros:",
        "    notAnArray:",
        '      effect: "foo"',
        "    badEntry:",
        "      effect: [1]",
        "    badName:",
        '      effect: ["1bad"]',
      ].join("\n"),
      "t3lt.twee-config.yml",
    );

    expect(result.widgets).toEqual({
      badEntry: { effect: [] },
      badName: { effect: [] },
    });
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "t3lt-config-invalid-effect",
      "t3lt-config-invalid-effect",
      "t3lt-config-invalid-effect",
    ]);
  });

  it("reports YAML parse errors", () => {
    const result = parseT3ltConfig("sugarcube-2: [", "broken.twee-config.yml");

    expect(result.widgets).toEqual({});
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "t3lt-config-parse-error",
        severity: "error",
        filename: "broken.twee-config.yml",
      }),
    ]);
  });

  it("ignores configs without sugarcube-2.macros", () => {
    const result = parseT3ltConfig("sugarcube-2:\n  macros:\n", "empty.twee-config.yml");
    expect(result.widgets).toEqual({});
    expect(result.diagnostics).toEqual([]);
  });
});

describe("mergeT3ltConfigs", () => {
  it("uses last-wins and warns on duplicate widgets", () => {
    const first = parseT3ltConfig(
      ["sugarcube-2:", "  macros:", "    myWidget:", '      effect: ["foo"]'].join("\n"),
      "a.twee-config.yml",
    );
    const second = parseT3ltConfig(
      ["sugarcube-2:", "  macros:", "    myWidget:", '      effect: ["bar"]'].join("\n"),
      "b.twee-config.yml",
    );

    const merged = mergeT3ltConfigs([second, first]);

    expect(merged.widgets).toEqual({ myWidget: { effect: ["$bar"] } });
    expect(merged.diagnostics).toEqual([
      expect.objectContaining({
        code: "t3lt-config-duplicate-widget",
        filename: "b.twee-config.yml",
      }),
    ]);
  });
});
