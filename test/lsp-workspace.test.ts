import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Diagnostic as LspDiagnostic } from "vscode-languageserver";
import { WorkspaceIndex } from "../src/lsp/workspace.js";

let directory: string | undefined;

afterEach(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
    directory = undefined;
  }
});

async function createWorkspace(files: Record<string, string>): Promise<string> {
  directory = await mkdtemp(join(tmpdir(), "sugarcube-lsp-"));
  const root = directory;

  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
  }

  return root;
}

function codes(diagnostics: readonly LspDiagnostic[]): string[] {
  return diagnostics.map((diagnostic) => String(diagnostic.code));
}

function createIndex(log: (message: string) => void = () => {}): WorkspaceIndex {
  return new WorkspaceIndex({ log });
}

describe("WorkspaceIndex", () => {
  it("applies widget effects from T3LT configs to include requirements", async () => {
    const root = await createWorkspace({
      "main.twee": [':: Start', '<<myWidget>>', '<<include "Target">>'].join("\n"),
      "target.twee": [':: Target', '/% { "require": ["foo"] } %/'].join("\n"),
      "t3lt.twee-config.yml": [
        "sugarcube-2:",
        "  macros:",
        "    myWidget:",
        '      effect: ["foo"]',
      ].join("\n"),
    });

    const index = createIndex();
    await index.setWorkspaceFolders([root]);

    const main = pathToFileURL(join(root, "main.twee")).href;
    expect(index.getDiagnostics(main)).toEqual([]);

    const config = pathToFileURL(join(root, "t3lt.twee-config.yml")).href;
    await rm(join(root, "t3lt.twee-config.yml"));
    await index.handleWatchedFiles([{ uri: config, type: 3 }]);

    expect(index.getDiagnostics(main)).toEqual([
      expect.objectContaining({
        code: "variable-not-available",
        message: expect.stringContaining("$foo"),
      }),
    ]);
  });

  it("reports missing variables required by included passages", async () => {
    const root = await createWorkspace({
      "main.twee": [":: Start", '<<include "Target">>'].join("\n"),
      "target.twee": [":: Target", '/% { "require": ["foo"] } %/'].join("\n"),
    });

    const index = createIndex();
    await index.setWorkspaceFolders([root]);

    const main = pathToFileURL(join(root, "main.twee")).href;
    expect(codes(index.getDiagnostics(main))).toContain("variable-not-available");
  });

  it("uses open document text until the document is closed", async () => {
    const root = await createWorkspace({
      "main.twee": [":: Start", "<<set $foo = 1>>", '<<include "Target">>'].join("\n"),
      "target.twee": [":: Target", '/% { "require": ["foo"] } %/'].join("\n"),
    });

    const index = createIndex();
    await index.setWorkspaceFolders([root]);

    const main = pathToFileURL(join(root, "main.twee")).href;
    expect(codes(index.getDiagnostics(main))).not.toContain("variable-not-available");

    index.updateDocument(main, [":: Start", '<<include "Target">>'].join("\n"), 1);
    expect(codes(index.getDiagnostics(main))).toContain("variable-not-available");

    await index.closeDocument(main);
    expect(codes(index.getDiagnostics(main))).not.toContain("variable-not-available");
  });

  it("resolves include and link references to passage definitions", async () => {
    const mainSource = [":: Start", '<<include "Target">>', "[[Text|Other]]"].join("\n");
    const root = await createWorkspace({
      "main.twee": mainSource,
      "target.twee": [":: Target", "<<set $x = 1>>"].join("\n"),
      "other.twee": [":: Other", "<<set $y = 1>>"].join("\n"),
    });

    const index = createIndex();
    await index.setWorkspaceFolders([root]);

    const main = pathToFileURL(join(root, "main.twee")).href;
    const target = pathToFileURL(join(root, "target.twee")).href;
    const other = pathToFileURL(join(root, "other.twee")).href;

    const includeStart = mainSource.indexOf('"Target"');
    expect(index.getReferenceAt(main, mainSource.indexOf("Target"))).toEqual({
      target: "Target",
      span: { start: includeStart, end: includeStart + '"Target"'.length },
    });

    const linkStart = mainSource.indexOf("Other");
    expect(index.getReferenceAt(main, mainSource.indexOf("Other"))).toEqual({
      target: "Other",
      span: { start: linkStart, end: linkStart + "Other".length },
    });

    expect(index.findPassageDefinition("Target")).toEqual({
      uri: target,
      range: {
        start: { line: 0, character: 3 },
        end: { line: 0, character: 9 },
      },
    });

    expect(index.findPassageDefinition("Other")?.uri).toBe(other);
    expect(index.findPassageDefinition("Missing")).toBeNull();
  });

  it("warns about duplicate passages with all definition locations", async () => {
    const root = await createWorkspace({
      "a.twee": [":: Same", "<<set $x = 1>>"].join("\n"),
      "b.twee": [":: Same", "<<set $y = 1>>"].join("\n"),
    });

    const logs: string[] = [];
    const index = createIndex((message) => logs.push(message));
    await index.setWorkspaceFolders([root]);

    const first = pathToFileURL(join(root, "a.twee")).href;
    const second = pathToFileURL(join(root, "b.twee")).href;

    expect(codes(index.getDiagnostics(first))).not.toContain("duplicate-passage");
    expect(codes(index.getDiagnostics(second))).toContain("duplicate-passage");
    expect(index.findPassageDefinition("Same")?.uri).toBe(first);

    const duplicate = index
      .getDiagnostics(second)
      .find((diagnostic) => diagnostic.code === "duplicate-passage");
    expect(duplicate?.message).toContain("a.twee:1:1");
    expect(duplicate?.message).toContain("using the definition from");
    expect(duplicate?.range.start).toEqual({ line: 0, character: 0 });

    expect(logs).toEqual(
      expect.arrayContaining([
        expect.stringContaining('loaded passage "Same"'),
        expect.stringContaining("a.twee:1:1"),
        expect.stringContaining("b.twee:1:1"),
      ]),
    );
  });

  it("only indexes .twee files under the t3lt config directory", async () => {
    const root = await createWorkspace({
      "project/t3lt.twee-config.yml": ["sugarcube-2:", "  macros:"].join("\n"),
      "project/inside.twee": [":: Same", "<<set $x = 1>>"].join("\n"),
      "outside/outside.twee": [':: Same', '<<include "Missing">>'].join("\n"),
    });

    const index = createIndex();
    await index.setWorkspaceFolders([root]);

    const inside = pathToFileURL(join(root, "project/inside.twee")).href;
    const outside = pathToFileURL(join(root, "outside/outside.twee")).href;

    expect(codes(index.getDiagnostics(inside))).not.toContain("duplicate-passage");
    expect(index.getDiagnostics(outside)).toEqual([]);
  });

  it("reports config parse diagnostics on the config file", async () => {
    const root = await createWorkspace({
      "main.twee": [":: Start", "<<set $x = 1>>"].join("\n"),
      "broken.twee-config.yml": "sugarcube-2: [",
    });

    const index = createIndex();
    await index.setWorkspaceFolders([root]);

    const config = pathToFileURL(join(root, "broken.twee-config.yml")).href;
    expect(codes(index.getConfigDiagnostics().get(config) ?? [])).toContain(
      "t3lt-config-parse-error",
    );
  });
});
