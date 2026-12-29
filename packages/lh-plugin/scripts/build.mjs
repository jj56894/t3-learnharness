import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptDir, "..");
const distDir = path.join(packageRoot, "dist");
const require = createRequire(import.meta.url);

function resolveEsbuildCommand() {
  try {
    const mainPath = require.resolve("esbuild");
    const binPath = path.resolve(path.dirname(mainPath), "..", "bin", "esbuild");
    if (fs.existsSync(binPath)) {
      const fd = fs.openSync(binPath, "r");
      const header = Buffer.alloc(2);
      try {
        fs.readSync(fd, header, 0, 2, 0);
      } finally {
        fs.closeSync(fd);
      }
      // On POSIX after postinstall, bin/esbuild is replaced by a native binary;
      // before postinstall (or on Windows) it is a Node JS script with `#!`.
      if (header[0] === 0x23 && header[1] === 0x21) {
        return { command: process.execPath, args: [binPath] };
      }
      return { command: binPath, args: [] };
    }
  } catch {
    // Fall back to an esbuild binary on PATH.
  }
  return {
    command: process.platform === "win32" ? "esbuild.cmd" : "esbuild",
    args: [],
  };
}

function runEsbuild(cliArgs) {
  const { command, args } = resolveEsbuildCommand();
  // stdio: "inherit" avoids pipe-based IPC (which fails under some sandboxes).
  const result = spawnSync(command, [...args, ...cliArgs], {
    cwd: packageRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `esbuild exited with ${result.status === null ? "unknown status" : `code ${result.status}`}`,
    );
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function prepareDistDir() {
  if (fs.existsSync(distDir)) {
    const stat = fs.lstatSync(distDir);
    if (stat.isSymbolicLink()) {
      throw new Error("Refusing to build into a symlinked dist directory");
    }
    fs.rmSync(distDir, { recursive: true, force: true });
  }
  fs.mkdirSync(distDir, { recursive: true });
}

async function main() {
  prepareDistDir();

  runEsbuild([
    path.join(packageRoot, "src", "backend.ts"),
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--target=node24",
    "--external:pdfjs-dist",
    "--external:pdfjs-dist/*",
    // Core config.ts probes import.meta.url then safely falls back to cwd
    // for the default vault lookup; CJS has no import.meta so silence it.
    "--log-override:empty-import-meta=silent",
    "--log-level=warning",
    `--outfile=${path.join(distDir, "backend.cjs")}`,
  ]);

  const backendBundle = fs.readFileSync(
    path.join(distDir, "backend.cjs"),
    "utf8",
  );
  if (backendBundle.includes("pdfjs-dist")) {
    throw new Error(
      "dist/backend.cjs must not reference pdfjs-dist; PDF indexing code was bundled unexpectedly",
    );
  }

  runEsbuild([
    path.join(packageRoot, "src", "main.ts"),
    "--bundle",
    "--platform=browser",
    "--format=esm",
    "--target=es2022",
    "--log-level=warning",
    `--outfile=${path.join(distDir, "main.js")}`,
  ]);

  fs.copyFileSync(
    path.join(packageRoot, "manifest.json"),
    path.join(distDir, "manifest.json"),
  );
  fs.copyFileSync(
    path.join(packageRoot, "src", "styles.css"),
    path.join(distDir, "styles.css"),
  );
  fs.copyFileSync(
    path.join(packageRoot, "THIRD-PARTY-LICENSES.txt"),
    path.join(distDir, "THIRD-PARTY-LICENSES.txt"),
  );

  const required = [
    "manifest.json",
    "backend.cjs",
    "main.js",
    "styles.css",
    "THIRD-PARTY-LICENSES.txt",
  ];
  for (const name of required) {
    const filePath = path.join(distDir, name);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Build did not produce dist/${name}`);
    }
  }

  console.log("Built packages/lh-plugin/dist:");
  for (const name of required) {
    const filePath = path.join(distDir, name);
    console.log(
      `  ${name.padEnd(14)} ${formatBytes(fs.statSync(filePath).size)}`,
    );
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
