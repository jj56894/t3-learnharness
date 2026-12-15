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

test("dist/manifest.json validates against LearnHarness manifest rules", () => {
  const manifestPath = path.join(distDir, "manifest.json");
  assert.ok(fs.existsSync(manifestPath), "dist/manifest.json must exist");
  assert.ok(
    fs.existsSync(path.join(distDir, "THIRD-PARTY-LICENSES.txt")),
    "dist/THIRD-PARTY-LICENSES.txt must exist",
  );
  const manifest = readManifest(distDir) as unknown as Record<string, unknown>;

  assert.equal(manifest.apiVersion, 1);
  assert.equal(manifest.id, "t3-curriculum-bridge");
  assert.equal(typeof manifest.name, "string");
  assert.ok(String(manifest.name).trim().length > 0);
  assert.equal(typeof manifest.description, "string");
  assert.equal(typeof manifest.author, "string");

  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  assert.match(String(manifest.version), semver);
  assert.match(String(manifest.minAppVersion), semver);
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.minAppVersion, "0.8.0");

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

  assert.ok(manifest.main, "main entry required");
  assert.ok(manifest.backend, "backend entry required");
});

test("dist/backend.cjs has zero pdfjs-dist references and loads standalone without node_modules", async (t) => {
  const backendPath = path.join(distDir, "backend.cjs");
  const backendSource = fs.readFileSync(backendPath, "utf8");
  assert.equal(
    backendSource.includes("pdfjs-dist"),
    false,
    "backend bundle must not contain any pdfjs-dist reference",
  );

  // Copy dist alone into a directory with no node_modules anywhere above it
  // that belongs to this project, then require it via createRequire.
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
    T3_LH_VAULT_DIR: path.join(isolatedRoot, "vault"),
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

  // Loading main.js as a real ES module must also work and export activate.
  const mainModule = (await import(
    `${pathToFileURL(path.join(distDir, "main.js")).href}?test=${Date.now()}`
  )) as { activate?: unknown };
  assert.equal(typeof mainModule.activate, "function");
});

test("activate registers instructions, native tools and RPC handlers and cleans up", (t) => {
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
  assert.ok(
    ctx.cleanups.length >= 1,
    "activate registers cleanup with ctx.cleanup",
  );

  // Requests directory is created during activation.
  assert.ok(
    fs.existsSync(path.join(fixture.bridgeDir, "requests")) &&
      fs.statSync(path.join(fixture.bridgeDir, "requests")).isDirectory(),
  );

  // Instructions: non-intrusive and covers the required methodology/tools.
  assert.equal(ctx.instructions.length, 1);
  const instructions = ctx.instructions[0];
  assert.deepEqual([...instructions.agents].sort(), [
    "practice",
    "prober",
    "teacher",
  ]);
  assert.ok(instructions.text.trim().length > 0);
  for (const expected of [
    "t3_get_session_brief",
    "t3_search_materials",
    "t3_read_project_context",
    "t3_record_outcome",
    "T3 Curriculum Bridge",
    "unrelated sessions",
    "English",
    "Measure",
    "Plan",
    "Teach",
    "Practice",
    "pdf_extract",
    "pdf_render",
    "explanationLanguage",
  ]) {
    assert.ok(
      instructions.text.includes(expected),
      `instructions should mention ${expected}`,
    );
  }

  // Native tool contributions.
  assert.equal(ctx.toolContributions.length, 1);
  assert.deepEqual([...ctx.toolContributions[0].agents].sort(), [
    "practice",
    "prober",
    "teacher",
  ]);

  // RPC handlers.
  for (const operation of [
    "status",
    "queue.list",
    "queue.markStarted",
    "queue.dismiss",
    "courses.list",
    "config.save",
  ]) {
    assert.ok(
      ctx.handlers.has(operation),
      `handler ${operation} must be registered`,
    );
  }

  // create(toolCtx) must return synchronously (not a Promise).
  const syncResult = ctx.createTools({ chatId: "chat-sync", agent: "teacher" });
  assert.equal(Array.isArray(syncResult), true);
  assert.equal(
    typeof (syncResult as unknown as { then?: unknown }).then,
    "undefined",
  );
  const expectedNames = [
    "t3_get_session_brief",
    "t3_search_materials",
    "t3_get_course_status",
    "t3_read_project_context",
    "t3_record_outcome",
  ];
  const names = syncResult.map((tool) => tool.name).sort();
  assert.deepEqual(names, [...expectedNames].sort());
  for (const tool of syncResult) {
    assert.match(tool.name, /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);
    assert.equal(typeof tool.label, "string");
    assert.ok(tool.label.trim().length > 0);
    assert.equal(typeof tool.description, "string");
    assert.ok(tool.description.trim().length > 0);
    assert.equal(typeof tool.execute, "function");
    assert.equal(tool.parameters.type, "object");
    assert.equal(typeof tool.parameters.properties, "object");
    assert.equal(tool.parameters.additionalProperties, false);
  }
  const proberTools = ctx.createTools({
    chatId: "chat-sync",
    agent: "prober",
  });
  const practiceTools = ctx.createTools({
    chatId: "chat-sync",
    agent: "practice",
  });
  assert.equal(proberTools.length, 5);
  assert.equal(practiceTools.length, 5);
  assert.notEqual(proberTools, syncResult);

  // Cleanup removes all registrations and subscriptions.
  assert.equal(ctx.appEventListeners.length, 1);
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
  assert.ok(ctx.handlers.size > 0);
  assert.equal(ctx.appEventListeners.length, 1);

  ctx.disposeByAbort();
  assert.equal(ctx.handlers.size, 0);
  assert.equal(ctx.instructions.length, 0);
  assert.equal(ctx.toolContributions.length, 0);
  assert.equal(ctx.appEventListeners.length, 0);

  const notificationCount = ctx.notifications.length;
  const req = fixture.bridgeStore.createRequest({
    sourceType: "adhoc",
    mode: "teach",
    title: "After cleanup",
    goal: "Should not notify",
    openingPrompt: "Prompt",
  });
  await new Promise((resolve) => setTimeout(resolve, 350));
  // No new notifications once disposed.
  assert.equal(ctx.notifications.length, notificationCount);
  assert.ok(fixture.bridgeStore.getRequest(req.id)?.status === "pending");
});
