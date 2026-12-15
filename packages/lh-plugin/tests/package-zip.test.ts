import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as zlib from "node:zlib";
import { createTempDir, readManifest } from "./test-helpers.js";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(testsDir, "..", "..");
const repoRoot = path.resolve(packageRoot, "..", "..");
const distDir = path.join(packageRoot, "dist");
const packageZipScriptPath = path.join(
  packageRoot,
  "scripts",
  "package-zip.mjs",
);
const installPluginScriptPath = path.join(
  packageRoot,
  "scripts",
  "install-plugin.mjs",
);

interface ZipEntryInput {
  name: string;
  data: string | Uint8Array;
}

interface VerifiedZip {
  manifest: Record<string, unknown>;
  entries: string[];
  prefix: string;
}

interface PackageZipResult {
  zipPath: string;
  sha256Path: string;
  sha256: string;
  sizeBytes: number;
  entries: string[];
  manifest: Record<string, unknown>;
}

interface PackageZipModule {
  createZipArchive(
    entries: ZipEntryInput[] | Record<string, string | Uint8Array>,
  ): Buffer;
  verifyLearnHarnessPluginZip(
    zipBuffer: Buffer | Uint8Array,
    expectedId: string,
  ): VerifiedZip;
  packagePluginZip(options?: {
    layout?: "plugin-dir" | "root";
    outPath?: string;
    packageRoot?: string;
    repoRoot?: string;
    distDir?: string;
  }): PackageZipResult;
}

async function loadPackageZipModule(): Promise<PackageZipModule> {
  const moduleUrl = `${pathToFileURL(packageZipScriptPath).href}?test=${Date.now()}`;
  return (await import(moduleUrl)) as PackageZipModule;
}

function sha256Hex(buffer: Uint8Array): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function minimalPluginFiles(id: string): Array<{ name: string; data: string }> {
  const manifest = {
    apiVersion: 1,
    id,
    name: "Test Plugin",
    version: "0.1.0",
    minAppVersion: "0.8.0",
    description: "Test plugin",
    author: "test",
    main: "main.js",
    backend: "backend.cjs",
    styles: "styles.css",
  };
  return [
    { name: "manifest.json", data: JSON.stringify(manifest) },
    { name: "main.js", data: "export function activate() {}\n" },
    { name: "backend.cjs", data: "module.exports = { activate() {} };\n" },
    { name: "styles.css", data: ".t3cb-root { color: inherit; }\n" },
  ];
}

function crc32ForRawZip(buffer: Buffer): number {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buffer) >>> 0;
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc ^= buffer[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a simple stored ZIP without path-name validation (for negative tests). */
function buildRawStoredZip(
  entries: Array<{ name: string; data: Buffer | string }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let cursor = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data, "utf8");
    const nameBuffer = Buffer.from(entry.name, "utf8");
    const checksum = crc32ForRawZip(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x0021, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);
    const localOffset = cursor;
    localParts.push(localHeader, nameBuffer, data);
    cursor += localHeader.length + nameBuffer.length + data.length;

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x0021, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, nameBuffer);
  }
  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(cursor, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

function createIsolatedInstallEnv(rootDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "T3_LH_VAULT_DIR",
    "T3_LH_BRIDGE_DIR",
    "T3_LH_DATA_DIR",
    "T3_LH_EXE_PATH",
    "T3_LH_CONFIG",
    "LH_DATA_DIR",
    "T3_LH_SKIP_CONFIG",
  ]) {
    delete env[key];
  }
  env.T3_LH_DATA_DIR = path.join(rootDir, "lh-data");
  env.T3_LH_CONFIG = path.join(rootDir, "config.json");
  env.APPDATA = path.join(rootDir, "appdata");
  env.LOCALAPPDATA = path.join(rootDir, "localappdata");
  env.XDG_CONFIG_HOME = path.join(rootDir, "xdg-config");
  return env;
}

function runInstallPlugin(
  env: NodeJS.ProcessEnv,
  args: string[] = [],
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [installPluginScriptPath, ...args], {
    cwd: packageRoot,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
}

test("packagePluginZip produces deterministic verified archives in plugin-dir and root layouts", async (t) => {
  const dir = createTempDir(t, "lh-plugin-package-zip");
  const mod = await loadPackageZipModule();
  const manifest = readManifest(distDir);
  const id = manifest.id;

  const outA = path.join(dir, "a.zip");
  const first = mod.packagePluginZip({ layout: "plugin-dir", outPath: outA });
  assert.equal(first.zipPath, outA);
  assert.equal(fs.existsSync(outA), true);

  const firstBuffer = fs.readFileSync(outA);
  const hash = sha256Hex(firstBuffer);
  assert.equal(first.sha256, hash);
  assert.equal(first.sizeBytes, firstBuffer.length);
  assert.equal(
    fs.readFileSync(`${outA}.sha256`, "utf8"),
    `${hash}  a.zip\n`,
  );

  const verified = mod.verifyLearnHarnessPluginZip(firstBuffer, id);
  assert.equal(verified.manifest.id, id);
  assert.equal(verified.prefix, `${id}/dist/`);
  for (const requiredFile of [
    "manifest.json",
    "backend.cjs",
    "main.js",
    "styles.css",
    "THIRD-PARTY-LICENSES.txt",
  ]) {
    assert.ok(
      verified.entries.includes(`${id}/dist/${requiredFile}`),
      `expected ${requiredFile} in archive`,
    );
  }
  for (const entry of verified.entries) {
    assert.ok(!entry.includes("\\"), `entry must use POSIX slashes: ${entry}`);
    assert.ok(
      !entry.split("/").some((segment) => segment.toLowerCase() === "data"),
      `archive must not contain a data segment: ${entry}`,
    );
    assert.ok(!entry.endsWith(".DS_Store"), "archive must not contain .DS_Store");
  }

  // A second run is byte-identical and produces the same SHA-256.
  const outB = path.join(dir, "b.zip");
  const second = mod.packagePluginZip({ layout: "plugin-dir", outPath: outB });
  const secondBuffer = fs.readFileSync(outB);
  assert.equal(second.sha256, hash);
  assert.deepEqual(secondBuffer, firstBuffer);
  assert.equal(
    fs.readFileSync(`${outB}.sha256`, "utf8"),
    `${hash}  b.zip\n`,
  );

  // Root layout places files directly at the archive root.
  const rootOut = path.join(dir, "root.zip");
  mod.packagePluginZip({ layout: "root", outPath: rootOut });
  const rootBuffer = fs.readFileSync(rootOut);
  const rootVerified = mod.verifyLearnHarnessPluginZip(rootBuffer, id);
  assert.equal(rootVerified.prefix, "");
  assert.ok(rootVerified.entries.includes("manifest.json"));
  assert.ok(rootVerified.entries.includes("backend.cjs"));
  assert.ok(rootVerified.entries.includes("main.js"));
  assert.ok(rootVerified.entries.includes("styles.css"));
  assert.ok(rootVerified.entries.includes("THIRD-PARTY-LICENSES.txt"));
  assert.ok(!rootVerified.entries.some((entry) => entry.includes("/dist/")));
});

test("packagePluginZip includes nested assets and skips .DS_Store and symlinks", async (t) => {
  const dir = createTempDir(t, "lh-plugin-package-assets");
  const mod = await loadPackageZipModule();
  const customDist = path.join(dir, "dist");
  fs.mkdirSync(path.join(customDist, "assets", "nested"), { recursive: true });
  for (const file of minimalPluginFiles("t3-curriculum-bridge")) {
    fs.writeFileSync(path.join(customDist, file.name), file.data, "utf8");
  }
  fs.writeFileSync(
    path.join(customDist, "THIRD-PARTY-LICENSES.txt"),
    "license text\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(customDist, "assets", "nested", "icon.txt"),
    "asset\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(customDist, "assets", ".DS_Store"),
    "junk\n",
    "utf8",
  );
  let symlinkCreated = false;
  try {
    fs.symlinkSync(
      path.join(customDist, "assets", "nested", "icon.txt"),
      path.join(customDist, "assets", "link.txt"),
    );
    symlinkCreated = true;
  } catch {
    symlinkCreated = false;
  }

  const outPath = path.join(dir, "assets.zip");
  const result = mod.packagePluginZip({
    layout: "plugin-dir",
    outPath,
    distDir: customDist,
  });
  assert.ok(result.entries.includes("t3-curriculum-bridge/dist/assets/nested/icon.txt"));
  assert.ok(!result.entries.some((entry) => entry.includes(".DS_Store")));
  if (symlinkCreated) {
    assert.ok(!result.entries.some((entry) => entry.endsWith("link.txt")));
  }
  assert.doesNotThrow(() =>
    mod.verifyLearnHarnessPluginZip(fs.readFileSync(outPath), "t3-curriculum-bridge"),
  );
});

test("createZipArchive and verifyLearnHarnessPluginZip reject invalid paths and structures", async (t) => {
  const dir = createTempDir(t, "lh-plugin-zip-invalid");
  const mod = await loadPackageZipModule();
  const id = "t3-curriculum-bridge";

  // Path validation in the writer.
  for (const badName of [
    "../escape.txt",
    "a/../b.txt",
    "bad\\name.txt",
    "trailing./file.txt",
    "double//slash.txt",
    "data/file.txt",
    `${id}/dist/data/file.txt`,
    ".DS_Store",
    `${id}/dist/.DS_Store`,
    "space name.txt",
    "a".repeat(241),
    Array.from({ length: 17 }, (_, index) => `s${index}`).join("/"),
  ]) {
    assert.throws(
      () => mod.createZipArchive([{ name: badName, data: "x" }]),
      /ZIP|DS_Store/i,
      `expected invalid entry name to be rejected: ${badName}`,
    );
  }

  // Corrupted archive bytes.
  const valid = mod.createZipArchive(
    minimalPluginFiles(id).map((entry) => ({
      name: `${id}/dist/${entry.name}`,
      data: entry.data,
    })),
  );
  assert.doesNotThrow(() => mod.verifyLearnHarnessPluginZip(valid, id));

  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(Buffer.from("not a zip"), id),
    /ZIP|EOCD/i,
  );
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(valid.subarray(0, valid.length - 4), id),
    /ZIP|EOCD/i,
  );
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(
      Buffer.concat([valid, Buffer.from([0x00])]),
      id,
    ),
    /ZIP|EOCD|trailing/i,
  );

  // CRC-32 mismatch on a stored entry.
  const stored = mod.createZipArchive([
    { name: "a.txt", data: randomBytes(64) },
  ]);
  const corruptedStored = Buffer.from(stored);
  corruptedStored[35] ^= 0xff;
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(corruptedStored, id),
    /CRC-32/i,
  );

  // Inflate failure/corruption on a deflated entry.
  const deflated = mod.createZipArchive([
    { name: "a.txt", data: "A".repeat(2000) },
  ]);
  const corruptedDeflated = Buffer.from(deflated);
  corruptedDeflated[35] ^= 0xff;
  corruptedDeflated[36] ^= 0xff;
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(corruptedDeflated, id),
    /inflate|CRC-32/i,
  );

  // Non-contiguous local header offsets (overlap/gap).
  const nonContiguous = Buffer.from(valid);
  const eocdOffset = nonContiguous.length - 22;
  const centralOffset = nonContiguous.readUInt32LE(eocdOffset + 16);
  nonContiguous.writeUInt32LE(1, centralOffset + 42);
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(nonContiguous, id),
    /contiguous/i,
  );

  // Two manifest.json entries (root and plugin-dir).
  const bothManifests = mod.createZipArchive([
    ...minimalPluginFiles(id),
    {
      name: `${id}/dist/manifest.json`,
      data: minimalPluginFiles(id)[0].data,
    },
  ]);
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(bothManifests, id),
    /more than one manifest/i,
  );

  // Missing manifest.
  const noManifest = mod.createZipArchive(
    minimalPluginFiles(id)
      .filter((entry) => entry.name !== "manifest.json")
      .map((entry) => ({ name: `${id}/dist/${entry.name}`, data: entry.data })),
  );
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(noManifest, id),
    /manifest\.json/i,
  );

  // Data directory member even when the manifest is otherwise valid.
  const rawWithData = buildRawStoredZip([
    ...minimalPluginFiles(id),
    { name: `${id}/dist/data/secret.txt`, data: "no data dirs\n" },
  ]);
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(rawWithData, id),
    /data/i,
  );

  // Invalid manifest fields.
  const baseManifest = JSON.parse(minimalPluginFiles(id)[0].data) as Record<
    string,
    unknown
  >;
  for (const [label, patch, pattern] of [
    ["apiVersion", { apiVersion: 2 }, /apiVersion/i],
    ["id", { id: "Bad_ID" }, /manifest\.id/i],
    ["version", { version: "01.0.0" }, /version/i],
    ["minAppVersion", { minAppVersion: "0.8" }, /minAppVersion/i],
    ["main", { main: "" }, /manifest\.main/i],
  ] as Array<[string, Record<string, unknown>, RegExp]>) {
    const invalidManifest = { ...baseManifest, ...patch };
    const entries = minimalPluginFiles(id).map((entry) =>
      entry.name === "manifest.json"
        ? { name: `${id}/dist/${entry.name}`, data: JSON.stringify(invalidManifest) }
        : { name: `${id}/dist/${entry.name}`, data: entry.data },
    );
    const bad = mod.createZipArchive(entries);
    assert.throws(
      () => mod.verifyLearnHarnessPluginZip(bad, id),
      pattern,
      `expected manifest validation failure for ${label}`,
    );
  }

  // Empty main artifact.
  const emptyMain = mod.createZipArchive(
    minimalPluginFiles(id).map((entry) => ({
      name: `${id}/dist/${entry.name}`,
      data: entry.name === "main.js" ? "" : entry.data,
    })),
  );
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(emptyMain, id),
    /empty/i,
  );

  // Wrong expected plugin id.
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(valid, "other-plugin"),
    /manifest\.json|manifest\.id/i,
  );

  // Oversized manifest.
  const hugeManifest = {
    ...baseManifest,
    description: "x".repeat(32768),
  };
  const huge = mod.createZipArchive(
    minimalPluginFiles(id).map((entry) => ({
      name: `${id}/dist/${entry.name}`,
      data:
        entry.name === "manifest.json"
          ? JSON.stringify(hugeManifest)
          : entry.data,
    })),
  );
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(huge, id),
    /too large|32768/i,
  );

  // Backend pdfjs-dist reference.
  const withPdfjs = mod.createZipArchive(
    minimalPluginFiles(id).map((entry) => ({
      name: `${id}/dist/${entry.name}`,
      data:
        entry.name === "backend.cjs"
          ? "require('pdfjs-dist');\n"
          : entry.data,
    })),
  );
  assert.throws(
    () => mod.verifyLearnHarnessPluginZip(withPdfjs, id),
    /pdfjs-dist/i,
  );

  assert.ok(fs.existsSync(dir));
});

test("install-plugin.mjs installs into an isolated data dir and persists vaultDir when missing", (t) => {
  const rootDir = createTempDir(t, "lh-plugin-install-fresh");
  const env = createIsolatedInstallEnv(rootDir);
  const result = runInstallPlugin(env);
  assert.equal(result.status, 0, String(result.stderr));

  const targetDist = path.join(
    rootDir,
    "lh-data",
    "plugins",
    "t3-curriculum-bridge",
    "dist",
  );
  for (const requiredFile of [
    "manifest.json",
    "backend.cjs",
    "main.js",
    "styles.css",
    "THIRD-PARTY-LICENSES.txt",
  ]) {
    assert.equal(
      fs.existsSync(path.join(targetDist, requiredFile)),
      true,
      `installed dist should include ${requiredFile}`,
    );
  }

  const configPath = path.join(rootDir, "config.json");
  assert.equal(fs.existsSync(configPath), true);
  const saved = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(saved.vaultDir, path.join(repoRoot, "vault"));

  const stdout = String(result.stdout);
  assert.ok(stdout.includes("node "));
  assert.ok(stdout.includes("packages/mcp-server/dist/index.js"));
  assert.ok(stdout.includes(repoRoot.replace(/\\/g, "/")));
});

test("install-plugin.mjs preserves an existing custom vaultDir", (t) => {
  const rootDir = createTempDir(t, "lh-plugin-install-existing");
  const env = createIsolatedInstallEnv(rootDir);
  const configPath = path.join(rootDir, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({ vaultDir: "/custom/vault", customKey: true }, null, 2),
    "utf8",
  );

  const result = runInstallPlugin(env);
  assert.equal(result.status, 0, String(result.stderr));
  const saved = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(saved.vaultDir, "/custom/vault");
  assert.equal(saved.customKey, true);
});

test("install-plugin.mjs honors --no-config and leaves the config absent", (t) => {
  const rootDir = createTempDir(t, "lh-plugin-install-no-config");
  const env = createIsolatedInstallEnv(rootDir);
  const result = runInstallPlugin(env, ["--no-config"]);
  assert.equal(result.status, 0, String(result.stderr));
  assert.equal(fs.existsSync(path.join(rootDir, "config.json")), false);
  assert.equal(
    fs.existsSync(
      path.join(
        rootDir,
        "lh-data",
        "plugins",
        "t3-curriculum-bridge",
        "dist",
        "backend.cjs",
      ),
    ),
    true,
  );
});
