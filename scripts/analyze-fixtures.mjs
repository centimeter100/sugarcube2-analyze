import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzePassage } from "../dist/analyze/dataflow.js";
import { parseAndLower } from "../dist/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = ["1-va-test.twee"];

mkdirSync(resolve(root, "out"), { recursive: true });

for (const fixture of fixtures) {
  const source = readFileSync(resolve(root, "fixture", fixture), "utf8");
  const { file, diagnostics } = parseAndLower(source);
  const global = {
    passages: Object.fromEntries(
      file.passages.map((passage) => [passage.name, passage]),
    ),
    widgets: {},
  };

  const lines = [`parse + lower diagnostics: ${diagnostics.length}`, ""];

  for (const passage of file.passages) {
    const errors = [];
    const points = analyzePassage(passage, global, (error) => errors.push(error));

    lines.push(`=== ${passage.name} ===`);
    for (const point of [points.main, ...points.pps]) {
      const usage =
        point.usage == null
          ? "<none>"
          : `${point.usage.kind} -> ${point.usage.target ?? "<none>"}`;
      const defined = [...point.defined].sort().join(", ");
      lines.push(`key=${point.key} usage=${usage} defined=[${defined}]`);
    }

    if (errors.length === 0) {
      lines.push("errors: none");
    } else {
      lines.push("errors:");
      for (const error of errors) {
        if (error.kind === "VariableNotAvailable") {
          lines.push(`  VariableNotAvailable ${error.variable}`);
        } else {
          lines.push(`  UnknownPassage ${error.passage}`);
        }
      }
    }

    lines.push("");
  }

  const target = resolve(root, "out", fixture.replace(/\.twee$/, ".analysis.txt"));
  writeFileSync(target, lines.join("\n"));
  console.log(`wrote ${target}`);
}
