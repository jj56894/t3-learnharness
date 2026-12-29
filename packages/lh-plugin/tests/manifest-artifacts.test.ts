import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createBackendMock,
  createTempDir,
  readManifest,
  setTestEnv,
  setupLearningFixture,
} from "./test-helpers.js";
import type { PluginBackendContext } from "../src/plugin-types.js";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(testsDir, "..", "..");
const distDir = path.join(packageRoot, "dist");

interface BackendModule {
  activate(ctx: PluginBackendContext): (() => void) | void;
}

function loadBuiltBackend(): BackendModule {
  const require = createRequire(import.meta.url);
  return require(path.join(distDir, "backend.cjs")) as BackendModule;
}

test("dist/manifest.json validates against LearnHarness 0.9.x manifest rules", () => {
  const manifestPath = path.join(distDir, "manifest.json");
  assert.ok(fs.existsSync(manifestPath), "dist/manifest.json must exist");
  assert.ok(
    fs.existsSync(path.join(distDir, "THIRD-PARTY-LICENSES.txt")),
    "dist/THIRD-PARTY-LICENSES.txt must exist",
  );
  const manifest = readManifest(distDir) as unknown as Record<string, unknown>;

  assert.equal(manifest.apiVersion, 1);
  assert.equal(manifest.id, "t3-code-bridge");
  assert.equal(manifest.name, "T3 Code Bridge");
  assert.equal(typeof manifest.description, "string");
  assert.equal(typeof manifest.author, "string");
  assert.equal(manifest.icon, "terminal");
  assert.match(String(manifest.icon), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);

  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  assert.match(String(manifest.version), semver);
  assert.match(String(manifest.minAppVersion), semver);
  assert.equal(manifest.version, "0.2.0");
  assert.equal(manifest.minAppVersion, "0.9.0");

  for (const [key, ext] of [
    ["main", ".js"],
    ["backend", ".cjs"],
    ["styles", ".css"],
  ] as const) {
    const value = manifest[key];
    assert.equal(typeof value, "string");
    assert.match(
      String(value),
      /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
      `${key} must be a root filename`,
    );
    assert.ok(String(value).endsWith(ext), `${key} must end with ${ext}`);
    const artifactPath = path.join(distDir, String(value));
    assert.ok(
      fs.existsSync(artifactPath) && fs.statSync(artifactPath).isFile(),
      `dist/${String(value)} must exist`,
    );
  }
});

test("dist/backend.cjs has zero pdfjs-dist references and loads standalone without node_modules", async (t) => {
  const backendPath = path.join(distDir, "backend.cjs");
  const backendSource = fs.readFileSync(backendPath, "utf8");
  assert.equal(
    backendSource.includes("pdfjs-dist"),
    false,
    "backend bundle must not contain any pdfjs-dist reference",
  );

  const isolatedRoot = createTempDir(t, "lh-plugin-isolated");
  const isolatedDist = path.join(isolatedRoot, "dist");
  fs.cpSync(distDir, isolatedDist, { recursive: true });
  assert.equal(fs.existsSync(path.join(isolatedDist, "backend.cjs")), true);

  const isolatedRequire = createRequire(
    path.join(isolatedDist, "__test_loader__.cjs"),
  );
  const loaded = isolatedRequire(
    path.join(isolatedDist, "backend.cjs"),
  ) as BackendModule;
  assert.equal(typeof loaded.activate, "function");

  setTestEnv(t, {
    T3_LH_CONFIG: path.join(isolatedRoot, "config.json"),
    T3_LH_BRIDGE_DIR: path.join(isolatedRoot, "bridge"),
    T3_LH_DATA_DIR: path.join(isolatedRoot, "data"),
  });
  const ctx = createBackendMock({
    directory: isolatedDist,
    dataDirectory: path.join(isolatedRoot, "data"),
  });
  const dispose = loaded.activate(ctx);
  assert.equal(typeof dispose, "function");
  if (typeof dispose === "function") dispose();

  const mainModule = (await import(
    `${pathToFileURL(path.join(distDir, "main.js")).href}?test=${Date.now()}`
  )) as { activate?: unknown };
  assert.equal(typeof mainModule.activate, "function");
});

test("activate registers instructions, 3 focused tools, and RPC handlers and cleans up", (t) => {
  const fixture = setupLearningFixture(t);
  const manifest = readManifest(distDir);
  const mod = loadBuiltBackend();
  const ctx = createBackendMock({
    manifest,
    directory: distDir,
    dataDirectory: fixture.dataDir,
  });

  const dispose = mod.activate(ctx);
  assert.equal(typeof dispose, "function");
  assert.ok(ctx.cleanups.length >= 1);

  assert.ok(
    fs.existsSync(path.join(fixture.bridgeDir, "requests")) &&
      fs.statSync(path.join(fixture.bridgeDir, "requests")).isDirectory(),
  );

  assert.equal(ctx.instructions.length, 1);
  const instructions = ctx.instructions[0];
  assert.deepEqual([...instructions.agents].sort(), [
    "practice",
    "prober",
    "teacher",
  ]);
  for (const expected of [
    "t3_get_session_brief",
    "t3_read_project_context",
    "t3_record_outcome",
    "T3 Code Bridge",
    "unrelated sessions",
    "English",
    "Measure",
    "Plan",
    "Teach",
    "Practice",
    "explanationLanguage",
  ]) {
    assert.ok(
      instructions.text.includes(expected),
      `instructions should mention ${expected}`,
    );
  }

  for (const operation of [
    "status",
    "queue.list",
    "queue.markStarted",
    "queue.dismiss",
    "sessions.list",
    "session.brief",
    "session.saveNote",
    "session.deleteNote",
    "config.save",
  ]) {
    assert.ok(
      ctx.handlers.has(operation),
      `handler ${operation} must be registered`,
    );
  }

  const syncResult = ctx.createTools({ chatId: "chat-sync", agent: "teacher" });
  assert.equal(Array.isArray(syncResult), true);
  assert.equal(
    typeof (syncResult as unknown as { then?: unknown }).then,
    "undefined",
  );
  const expectedNames = [
    "t3_get_session_brief",
    "t3_read_project_context",
    "t3_record_outcome",
  ];
  assert.deepEqual(
    syncResult.map((tool) => tool.name).sort(),
    [...expectedNames].sort(),
  );
  for (const tool of syncResult) {
    assert.match(tool.name, /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);
    assert.equal(tool.parameters.type, "object");
    assert.equal(tool.parameters.additionalProperties, false);
  }

  if (typeof dispose === "function") dispose();
  assert.equal(ctx.handlers.size, 0);
  assert.equal(ctx.instructions.length, 0);
  assert.equal(ctx.toolContributions.length, 0);
  assert.equal(ctx.appEventListeners.length, 0);
});

test("abort signal triggers cleanup and stops queue notifications", async (t) => {
  const fixture = setupLearningFixture(t);
  const mod = loadBuiltBackend();
  const ctx = createBackendMock({
    manifest: readManifest(distDir),
    directory: distDir,
    dataDirectory: fixture.dataDir,
  });

  mod.activate(ctx);
  ctx.disposeByAbort();
  assert.equal(ctx.handlers.size, 0);

  const notificationCount = ctx.notifications.length;
  const req = fixture.bridgeStore.createRequest({
    sourceType: "adhoc",
    mode: "teach",
    title: "After cleanup",
    goal: "Should not notify",
    openingPrompt: "Prompt",
  });
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(ctx.notifications.length, notificationCount);
  assert.equal(fixture.bridgeStore.getRequest(req.id)?.status, "pending");
});
