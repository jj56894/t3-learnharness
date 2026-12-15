import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getDefaultConfigFilePath,
  resolveConfig,
  saveUserConfig,
} from "@t3-learnharness/core/config";
import { readJsonSafe } from "@t3-learnharness/core/fs-utils";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(packageRoot, "..", "..");
const sourceDist = path.join(packageRoot, "dist");
const repoVaultDir = path.resolve(repoRoot, "vault");
const REQUIRED_FILES = [
  "manifest.json",
  "backend.cjs",
  "main.js",
  "styles.css",
  "THIRD-PARTY-LICENSES.txt",
];

function isDirectory(candidate) {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function nonEmpty(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isTruthyEnv(value) {
  if (typeof value !== "string") return false;
  return /^(?:1|true|yes)$/i.test(value.trim());
}

function persistRepoVaultDirIfNeeded() {
  if (process.argv.slice(2).includes("--no-config")) {
    return;
  }
  if (isTruthyEnv(process.env.T3_LH_SKIP_CONFIG)) {
    return;
  }
  if (nonEmpty(process.env.T3_LH_VAULT_DIR) !== undefined) {
    return;
  }
  if (!isDirectory(repoVaultDir)) {
    return;
  }

  const envConfigPath = nonEmpty(process.env.T3_LH_CONFIG);
  const configFilePath = envConfigPath ?? getDefaultConfigFilePath();
  const existingRaw = readJsonSafe(configFilePath);
  const existingVaultDir =
    existingRaw &&
    typeof existingRaw === "object" &&
    !Array.isArray(existingRaw)
      ? nonEmpty(existingRaw.vaultDir)
      : undefined;
  if (existingVaultDir !== undefined) {
    return;
  }

  saveUserConfig({ vaultDir: repoVaultDir }, configFilePath);
  console.log(`Saved vaultDir to ${configFilePath}`);
}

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
  if (manifest.id !== "t3-curriculum-bridge") {
    throw new Error(
      `Unexpected plugin id in manifest.json: ${String(manifest.id)}`,
    );
  }

  const config = resolveConfig();
  const targetPluginDir = path.join(
    config.learnHarnessDataDir,
    "plugins",
    "t3-curriculum-bridge",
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

  persistRepoVaultDirIfNeeded();

  const mcpEntry = path
    .join(repoRoot, "packages", "mcp-server", "dist", "index.js")
    .replace(/\\/g, "/");
  console.log(`Installed t3-curriculum-bridge to ${targetDist}`);
  console.log("plugins-state.json was not modified; enable the plugin in LearnHarness and restart if needed.");
  console.log("Next steps:");
  console.log("1. In LearnHarness, open Settings -> Community plugins, click Refresh, enable \"T3 Curriculum Bridge\", and restart LearnHarness.");
  console.log(`2. Register the global MCP server in T3 Code with: node ${mcpEntry}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
