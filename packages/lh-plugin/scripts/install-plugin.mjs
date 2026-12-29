import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "@t3-learnharness/core/config";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(packageRoot, "..", "..");
const sourceDist = path.join(packageRoot, "dist");
const PLUGIN_ID = "t3-code-bridge";
const REQUIRED_FILES = [
  "manifest.json",
  "backend.cjs",
  "main.js",
  "styles.css",
  "THIRD-PARTY-LICENSES.txt",
];

function main() {
  for (const name of REQUIRED_FILES) {
    const sourcePath = path.join(sourceDist, name);
    if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
      throw new Error(
        `Missing built file dist/${name}. Run "npm run build -w packages/lh-plugin" first.`,
      );
    }
  }

  const manifest = JSON.parse(
    fs.readFileSync(path.join(sourceDist, "manifest.json"), "utf8"),
  );
  if (manifest.id !== PLUGIN_ID) {
    throw new Error(
      `Unexpected plugin id in manifest.json: ${String(manifest.id)}`,
    );
  }

  const config = resolveConfig();
  const targetPluginDir = path.join(
    config.learnHarnessDataDir,
    "plugins",
    PLUGIN_ID,
  );
  const targetDist = path.join(targetPluginDir, "dist");

  fs.mkdirSync(targetPluginDir, { recursive: true });
  if (fs.existsSync(targetDist)) {
    const stat = fs.lstatSync(targetDist);
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Refusing to replace symlinked target dist directory: ${targetDist}`,
      );
    }
    fs.rmSync(targetDist, { recursive: true, force: true });
  }
  fs.cpSync(sourceDist, targetDist, { recursive: true });

  for (const name of REQUIRED_FILES) {
    const targetPath = path.join(targetDist, name);
    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      throw new Error(`Installed package is missing ${targetPath}`);
    }
  }

  const mcpEntry = path
    .join(repoRoot, "packages", "mcp-server", "dist", "index.js")
    .replace(/\\/g, "/");
  console.log(`Installed ${PLUGIN_ID} to ${targetDist}`);
  console.log(
    "plugins-state.json was not modified; enable the plugin in LearnHarness and restart if needed.",
  );
  console.log("Next steps:");
  console.log(
    '1. In LearnHarness, open Settings -> Community plugins, click Refresh, enable "T3 Code Bridge", and restart LearnHarness.',
  );
  console.log(
    `2. Register the global MCP server in T3 Code with: node ${mcpEntry}`,
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
