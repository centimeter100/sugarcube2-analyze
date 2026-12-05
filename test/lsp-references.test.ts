import { describe, expect, it } from "vitest";
import { findPassageReference } from "../src/lsp/references.js";
import { parseAndLower } from "../src/pipeline.js";

function referenceAt(source: string, needle: string) {
  const offset = source.indexOf(needle);
  expect(offset).toBeGreaterThanOrEqual(0);
  return findPassageReference(parseAndLower(source).file, offset);
}

describe("findPassageReference", () => {
  it("finds bare and quoted include targets", () => {
    expect(referenceAt(":: A\n<<include Target>>", "Target")).toMatchObject({
      target: "Target",
    });
    expect(referenceAt(':: A\n<<include "Target Name">>', "Target Name")).toMatchObject({
      target: "Target Name",
    });
  });

  it("finds markup link targets", () => {
    expect(referenceAt(":: A\n[[Text|Target]]", "Target")).toMatchObject({ target: "Target" });
    expect(referenceAt(":: A\n[[Target]]", "Target")).toMatchObject({ target: "Target" });
    expect(referenceAt(":: A\n[[Text][Target]]", "Target")).toMatchObject({
      target: "Target",
    });
  });

  it("resolves when the caret is immediately after the target", () => {
    const source = ":: A\n[[Text|Target]]";
    const offset = source.indexOf("Target") + "Target".length;

    expect(findPassageReference(parseAndLower(source).file, offset)).toMatchObject({
      target: "Target",
    });
  });

  it("finds link macro targets", () => {
    expect(referenceAt(':: A\n<<link "Text" "Target Name">><</link>>', "Target Name")).toMatchObject(
      { target: "Target Name" },
    );
    expect(referenceAt(":: A\n<<link [[Text|Target]]>><</link>>", "Target")).toMatchObject({
      target: "Target",
    });
  });

  it("searches nested if arms and link bodies", () => {
    expect(
      referenceAt(":: A\n<<if $x>><<include Inner>><</if>>", "Inner"),
    ).toMatchObject({ target: "Inner" });

    expect(
      referenceAt(
        ':: A\n<<link "Text" "Target">><<include Inner>><</link>>',
        "Inner",
      ),
    ).toMatchObject({ target: "Inner" });

    const nested =
      ':: A\n<<link "Outer" "OuterTarget">><<link "Inner" "InnerTarget">><</link>><</link>>';
    expect(referenceAt(nested, "InnerTarget")).toMatchObject({ target: "InnerTarget" });
  });

  it("ignores link text, link bodies, and passages headers", () => {
    expect(referenceAt(":: A\n[[Text|Target]]", "Text")).toBeNull();
    expect(
      referenceAt(':: A\n<<link "Text" "Target">>body text<</link>>', "body text"),
    ).toBeNull();
    expect(referenceAt(":: Target\nplain", "Target")).toBeNull();
  });

  it("ignores dynamic and external targets", () => {
    expect(referenceAt(":: A\n<<include $target>>", "$target")).toBeNull();
    expect(referenceAt(":: A\n[[$target]]", "$target")).toBeNull();
    expect(referenceAt(":: A\n[[Text|https://example.com]]", "https://example.com")).toBeNull();
  });
});
