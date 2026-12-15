import fs from "node:fs";
import path from "node:path";

// `tsconfig.json` compiles both `src/` and `tests/` from the package root,
// which places modules under `dist/src/` and tests under `dist/tests/`.
// The package `exports` map intentionally points at `./dist/<module>.js` and
// `./dist/<module>.d.ts`, so emit tiny re-export entrypoints there. This keeps
// the published layout flat without duplicating compiled code or source maps.
const packageDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(packageDir, "dist");

const moduleNames = [
  "index",
  "config",
  "schemas",
  "fs-utils",
  "bridge-store",
  "vault-store",
  "material-indexer",
  "learnharness-reader",
  "prompt-builder",
];

for (const name of moduleNames) {
  const sourcePath = path.join(distDir, "src", `${name}.js`);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Expected compiled module missing: ${sourcePath}`);
  }
  const contents = `export * from "./src/${name}.js";\n`;
  fs.writeFileSync(path.join(distDir, `${name}.js`), contents, "utf8");
  fs.writeFileSync(path.join(distDir, `${name}.d.ts`), contents, "utf8");
}
