import { describe, expect, it } from "vitest";
import { diagnostic, error, info, warning } from "../src/diagnostics.js";

describe("diagnostics", () => {
  it("creates a diagnostic with the given fields", () => {
    expect(diagnostic("error", "E_TEST", "boom", 1, 3)).toEqual({
      severity: "error",
      code: "E_TEST",
      message: "boom",
      start: 1,
      end: 3,
    });
  });

  it("provides severity helpers", () => {
    expect(error("E", "e", 0, 0).severity).toBe("error");
    expect(warning("W", "w", 0, 0).severity).toBe("warning");
    expect(info("I", "i", 0, 0).severity).toBe("info");
  });
});
