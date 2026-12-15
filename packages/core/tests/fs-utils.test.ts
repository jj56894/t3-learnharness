import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import {
  atomicWriteFile,
  atomicWriteJson,
  atomicWriteYaml,
  ensureDir,
  isFilesystemRoot,
  isPathInside,
  isSecretFile,
  isSensitiveSecretFile,
  normalizePathForCompare,
  readJsonSafe,
  readYamlSafe,
  shouldSkipIndexDir,
} from "../src/fs-utils.js";
import { createTempDir, writeFile } from "./test-helpers.js";

test("atomicWriteFile creates parents, overwrites, and leaves no temp files", (t) => {
  const dir = createTempDir(t, "t3lh-fs-atomic");
  const target = path.join(dir, "nested", "deep", "file.txt");

  atomicWriteFile(target, "first");
  assert.equal(fs.readFileSync(target, "utf8"), "first");
  atomicWriteFile(target, "second");
  assert.equal(fs.readFileSync(target, "utf8"), "second");
  assert.deepEqual(
    fs.readdirSync(path.dirname(target)).filter((name) =>
      name.includes(".tmp."),
    ),
    [],
  );

  // A failing rename (target is a non-empty directory) must clean up its temp file.
  const blocked = path.join(dir, "blocked");
  writeFile(path.join(blocked, "keep.txt"), "keep");
  assert.throws(() => atomicWriteFile(blocked, "cannot replace dir"));
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.includes(".tmp.")),
    [],
  );
});

test("atomic JSON/YAML helpers round-trip and safe readers fall back", (t) => {
  const dir = createTempDir(t, "t3lh-fs-data");
  const jsonPath = path.join(dir, "data.json");
  atomicWriteJson(jsonPath, { hello: "world", count: 2 });
  assert.deepEqual(readJsonSafe<{ hello: string; count: number }>(jsonPath), {
    hello: "world",
    count: 2,
  });
  assert.equal(
    JSON.stringify(readJsonSafe<unknown>(jsonPath)),
    JSON.stringify({ hello: "world", count: 2 }),
  );

  const missing = path.join(dir, "missing.json");
  let parseErrorCalled = false;
  const fallback = { fallback: true };
  assert.equal(
    readJsonSafe(missing, fallback, {
      onParseError: () => {
        parseErrorCalled = true;
      },
    }),
    fallback,
  );
  assert.equal(parseErrorCalled, false);

  writeFile(jsonPath, "{ broken");
  assert.deepEqual(
    readJsonSafe(jsonPath, fallback, {
      onParseError: () => {
        parseErrorCalled = true;
      },
    }),
    fallback,
  );
  assert.equal(parseErrorCalled, true);

  const yamlPath = path.join(dir, "data.yaml");
  atomicWriteYaml(yamlPath, { name: "course", items: ["a", "b"] });
  assert.deepEqual(
    readYamlSafe<{ name: string; items: string[] }>(yamlPath),
    { name: "course", items: ["a", "b"] },
  );
  assert.deepEqual(readYamlSafe(yamlPath, { fallback: true }), {
    name: "course",
    items: ["a", "b"],
  });

  writeFile(yamlPath, "name: [unterminated");
  assert.deepEqual(readYamlSafe(yamlPath, { fallback: true }), {
    fallback: true,
  });
});

test("normalizePathForCompare normalizes separators, drive case, and trailing slashes", () => {
  assert.equal(
    normalizePathForCompare("C:\\Foo\\Bar\\..\\Baz\\"),
    "c:/Foo/Baz",
  );
  assert.equal(normalizePathForCompare("c:/foo/baz"), "c:/foo/baz");
  assert.equal(normalizePathForCompare("C:\\"), "c:/");
  assert.equal(
    normalizePathForCompare("D:/Some/Path///"),
    "d:/Some/Path",
  );
  assert.equal(
    normalizePathForCompare("/tmp/foo/bar/../baz/"),
    "/tmp/foo/baz",
  );
  assert.equal(normalizePathForCompare("/"), "/");
});

test("isPathInside rejects prefix tricks, traversal, and symlink escapes", (t) => {
  const dir = createTempDir(t, "t3lh-fs-inside");
  const vault = path.join(dir, "vault");
  const sibling = path.join(dir, "vault-evil");
  const outside = path.join(dir, "outside");
  fs.mkdirSync(vault, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const insideFile = path.join(vault, "notes", "a.md");
  writeFile(insideFile, "ok");
  writeFile(path.join(sibling, "secret.md"), "no");
  writeFile(path.join(outside, "escape.md"), "no");

  assert.equal(isPathInside(insideFile, vault), true);
  assert.equal(isPathInside(vault, [vault]), true);
  assert.equal(isPathInside(path.join(vault, "new", "sub", "x.md"), vault), true);
  assert.equal(
    isPathInside(path.join(vault, "..", "vault-evil", "secret.md"), vault),
    false,
  );
  assert.equal(isPathInside(path.join(sibling, "secret.md"), vault), false);
  assert.equal(
    isPathInside(insideFile, [path.join(dir, "other"), vault]),
    true,
  );
  assert.equal(isPathInside(insideFile, []), false);

  // Windows paths are compared case-insensitively.
  if (process.platform === "win32") {
    assert.equal(
      isPathInside(insideFile.toUpperCase(), vault.toUpperCase()),
      true,
    );
  }

  const linkPath = path.join(vault, "link-out");
  let linkCreated = false;
  try {
    fs.symlinkSync(
      outside,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );
    linkCreated = true;
  } catch {
    linkCreated = false;
  }
  if (linkCreated) {
    assert.equal(isPathInside(path.join(linkPath, "escape.md"), vault), false);
    assert.equal(
      isPathInside(path.join(linkPath, "does-not-exist.md"), vault),
      false,
    );
  }
});

test("secret and skip helpers block secrets, VCS, and dependency folders", () => {
  const blocked = [
    "auth.json",
    "nested/chatgpt-credentials.json",
    ".env",
    ".env.local",
    ".env.production",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "token.json",
    "tokens.json",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
    "secrets.toml",
    "secrets.env",
    ".secrets",
    ".htpasswd",
    "credentials.json",
    "my-credentials.yaml",
    "secrets/server.pem",
    "server.key",
    "cert.p12",
    "cert.pfx",
    "truststore.jks",
    "release.keystore",
    "terraform.tfvars",
    "id_rsa",
    "id_rsa.pub",
    "id_ed25519",
    "id_ed25519.pub",
    "id_ecdsa",
    "id_dsa.pub",
    "service-account-prod.json",
    "service_account.json",
    "keys/serviceaccount-dev.json",
    ".ssh/config",
    "config/.aws/config",
    ".gnupg/secring.gpg",
    ".kube/config",
  ];
  for (const candidate of blocked) {
    assert.equal(
      isSensitiveSecretFile(candidate),
      true,
      `expected sensitive secret: ${candidate}`,
    );
    assert.equal(isSecretFile(candidate), true, `expected secret: ${candidate}`);
  }

  for (const candidate of [
    ".git/config",
    "repo/.git/HEAD",
    "node_modules/pkg/index.js",
    "project/node_modules/pkg/index.js",
    "/workspace/repo/.git/objects/ab",
  ]) {
    assert.equal(isSecretFile(candidate), true, `expected blocked: ${candidate}`);
  }
  assert.equal(isSensitiveSecretFile(".git/config"), false);
  assert.equal(isSensitiveSecretFile("node_modules/pkg/index.js"), false);

  for (const candidate of [
    "notes.md",
    "src/main.ts",
    ".envrc",
    "environment.md",
    "id_card.md",
    "/workspace/repo/.gitignore",
    "secret-sharing.md",
    "crypto/shamir-secret.pdf",
  ]) {
    assert.equal(isSecretFile(candidate), false, `expected allowed: ${candidate}`);
  }

  for (const directory of [
    ".git",
    "node_modules",
    "dist",
    "build",
    ".next",
    "project/node_modules",
    "/course/build",
  ]) {
    assert.equal(shouldSkipIndexDir(directory), true, directory);
  }
  assert.equal(shouldSkipIndexDir("src"), false);
  assert.equal(shouldSkipIndexDir("distribution"), false);
  assert.equal(shouldSkipIndexDir("rebuild-notes"), false);
});

test("isFilesystemRoot detects POSIX, Windows, and UNC roots while allowing nested dirs", () => {
  for (const root of [
    "/",
    "///",
    "C:\\",
    "C:/",
    "c:\\\\",
    "D:\\a\\..",
    "/a/..",
    "\\\\server\\share",
    "//server/share/",
  ]) {
    assert.equal(isFilesystemRoot(root), true, `expected root: ${root}`);
  }

  for (const nonRoot of [
    "",
    "   ",
    "/workspace",
    "/workspace/repo",
    "C:\\repo",
    "C:/repo/sub",
    "\\\\server\\share\\sub",
  ]) {
    assert.equal(
      isFilesystemRoot(nonRoot),
      false,
      `expected non-root: ${nonRoot}`,
    );
  }
});

test("ensureDir and atomic write helpers accept optional POSIX mode options", (t) => {
  const dir = createTempDir(t, "t3lh-fs-mode");
  const subDir = path.join(dir, "private");
  ensureDir(subDir, 0o700);
  const filePath = path.join(subDir, "secret-config.json");
  atomicWriteJson(filePath, { ok: true }, { mode: 0o600, dirMode: 0o700 });
  assert.deepEqual(readJsonSafe(filePath), { ok: true });
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  }
});
