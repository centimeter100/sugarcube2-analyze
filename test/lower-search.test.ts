import { describe, expect, it } from "vitest";
import { findCoreNode } from "../src/lower/search.js";
import { parseAndLower } from "../src/pipeline.js";

function fileOf(source: string) {
  return parseAndLower(source).file;
}

describe("findCoreNode", () => {
  it("returns the deepest matching node", () => {
    const source = ":: A\n<<if $x>><<set $a = 1>><</if>>";
    const file = fileOf(source);
    const offset = source.indexOf("$a");

    expect(findCoreNode(file, offset, "def")).toMatchObject({ kind: "def" });
    expect(findCoreNode(file, offset, null)).toMatchObject({ kind: "def" });
  });

  it("finds an enclosing node of a specific kind", () => {
    const source = ":: A\n<<if $x>><<set $a = 1>><</if>>";
    const file = fileOf(source);
    const offset = source.indexOf("$a");

    expect(findCoreNode(file, offset, "branch")).toMatchObject({ kind: "branch" });
  });

  it("searches inside link bodies", () => {
    const source = ':: A\n<<link "Text" "Target">><<set $a = 1>><</link>>';
    const file = fileOf(source);
    const offset = source.indexOf("$a");

    expect(findCoreNode(file, offset, "def")).toMatchObject({ kind: "def" });
    expect(findCoreNode(file, offset, "link")).toMatchObject({ kind: "link", target: "Target" });
  });

  it("returns the innermost link when links are nested", () => {
    const source =
      ':: A\n<<link "Outer" "OuterTarget">><<link "Inner" "InnerTarget">><</link>><</link>>';
    const file = fileOf(source);
    const offset = source.indexOf("InnerTarget");

    expect(findCoreNode(file, offset, "link")).toMatchObject({
      kind: "link",
      target: "InnerTarget",
    });
  });

  it("returns null outside every core node", () => {
    const source = ":: A\nplain text\n<<set $x = 1>>";
    const file = fileOf(source);

    expect(findCoreNode(file, 0, null)).toBeNull();
    expect(findCoreNode(file, source.indexOf("plain"), null)).toBeNull();
  });
});
