import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createBackendMock,
  createCodebaseRequest,
  readManifest,
  setupLearningFixture,
  writeFile,
  type BackendMock,
  type LearningFixture,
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

function textOf(result: {
  content: Array<{ type: string; text: string }>;
}): string {
  return result.content
    .map((item) => (item.type === "text" ? item.text : ""))
    .join("\n");
}

function detailsOf(result: {
  details?: Record<string, unknown>;
}): Record<string, unknown> {
  return result.details ?? {};
}

function asRecord(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

async function setupActivated(
  t: TestContext,
): Promise<{ fixture: LearningFixture; ctx: BackendMock }> {
  const fixture = setupLearningFixture(t);
  const mod = loadBuiltBackend();
  const ctx = createBackendMock({
    manifest: readManifest(distDir),
    directory: distDir,
    dataDirectory: fixture.dataDir,
  });
  mod.activate(ctx);
  t.after(() => ctx.disposeByAbort());
  return { fixture, ctx };
}

const TEACHER = "teacher" as const;

test("t3_get_session_brief returns full codebase brief, recent project outcomes, saved notes, and unlinked message", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const request = createCodebaseRequest(fixture);

  await ctx.callOperation("queue.markStarted", {
    requestId: request.id,
    chatId: "chat-brief",
  });
  await ctx.callOperation("session.saveNote", {
    chatId: "chat-brief",
    source: "selection",
    markdown: "Scaling loss by 1/K matches full-batch gradients.",
  });
  fixture.bridgeStore.upsertSessionLink({
    chatId: "prev-chat",
    sourceType: "codebase",
    mode: "teach",
    title: "Previous mini-torch session",
    projectName: "mini-torch",
    projectRoot: fixture.projectRoot,
    linkedAt: new Date().toISOString(),
    outcomes: [
      {
        recordedAt: new Date().toISOString(),
        summary: "Reviewed autograd tape",
        coveredObjectives: ["Trace backward pass"],
        misconceptions: ["Confused grad accumulation with overwrite"],
        confidence: "medium",
        recommendedNext: "Check mixed precision scaling",
      },
    ],
    savedNotes: [],
  });

  const tool = ctx.getTool("t3_get_session_brief", {
    chatId: "chat-brief",
    agent: TEACHER,
  });
  const result = await tool.execute("call-brief", {});
  const text = textOf(result);
  const details = detailsOf(result);

  for (const expected of [
    request.title,
    request.goal,
    "mini-torch",
    fixture.projectRoot,
    fixture.externalRefFile,
    "src/app.ts",
    "gradient accumulation",
    "explanationLanguage=de",
    "terminologyLanguage=en",
    "Reviewed autograd tape",
    "Scaling loss by 1/K",
  ]) {
    assert.ok(text.includes(expected), `brief should include: ${expected}`);
  }

  assert.equal(details.linked, true);
  assert.equal(asRecord(details.request).id, request.id);
  assert.equal(asRecord(details.languagePolicy).terminologyLanguage, "en");
  assert.equal((details.savedNotes as unknown[]).length, 1);

  const unlinkedTool = ctx.getTool("t3_get_session_brief", {
    chatId: "unlinked-chat",
    agent: TEACHER,
  });
  const unlinkedResult = await unlinkedTool.execute("call-unlinked", {});
  assert.match(textOf(unlinkedResult), /not linked to a T3 Code Bridge request/i);
  assert.equal(detailsOf(unlinkedResult).linked, false);

  const explicitResult = await unlinkedTool.execute("call-explicit", {
    requestId: request.id,
  });
  assert.ok(textOf(explicitResult).includes(request.goal));
  assert.equal(detailsOf(explicitResult).linked, true);
});

test("t3_read_project_context reads bounded lines inside projectRoot and external materialRefs and rejects secrets/escapes", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const request = createCodebaseRequest(fixture);
  await ctx.callOperation("queue.markStarted", {
    requestId: request.id,
    chatId: "chat-read",
  });

  const tool = ctx.getTool("t3_read_project_context", {
    chatId: "chat-read",
    agent: TEACHER,
  });

  const excerpt = await tool.execute("call-1", {
    filePath: "src/app.ts",
    startLine: 1,
    endLine: 300,
  });
  const text = textOf(excerpt);
  assert.ok(text.length <= 12_000);
  assert.ok(text.includes("1: export const line1"));
  assert.equal(detailsOf(excerpt).truncated, true);

  // Explicit materialRef outside projectRoot is allowed by exact path.
  const refRes = await tool.execute("call-ref", {
    filePath: fixture.externalRefFile,
  });
  assert.ok(textOf(refRes).includes("Design notes"));

  // Secrets and traversal outside projectRoot are blocked.
  const envFile = path.join(fixture.projectRoot, ".env");
  writeFile(envFile, "API_KEY=secret\n");
  await assert.rejects(
    tool.execute("call-env", { filePath: ".env" }),
    /sensitive or excluded/i,
  );

  const outsideFile = path.join(fixture.rootDir, "outside.txt");
  writeFile(outsideFile, "outside secret\n");
  await assert.rejects(
    tool.execute("call-outside", { filePath: "../outside.txt" }),
    /outside the allowed/i,
  );

  // Symlink escape out of projectRoot is blocked.
  const linkPath = path.join(fixture.projectRoot, "escape-link.txt");
  try {
    fs.symlinkSync(outsideFile, linkPath);
    await assert.rejects(
      tool.execute("call-symlink", { filePath: "escape-link.txt" }),
      /outside the allowed/i,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EPERM") throw error;
  }
});

test("t3_record_outcome persists outcomes on existing or new links and emits session-updated", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const request = createCodebaseRequest(fixture);
  await ctx.callOperation("queue.markStarted", {
    requestId: request.id,
    chatId: "chat-outcome",
  });

  const tool = ctx.getTool("t3_record_outcome", {
    chatId: "chat-outcome",
    agent: TEACHER,
  });
  const result = await tool.execute("call-outcome", {
    summary: "Mastered micro-batch loss scaling",
    coveredObjectives: ["Loss division by K"],
    misconceptions: [],
    confidence: "high",
    recommendedNext: "Inspect gradient clipping",
  });
  assert.ok(textOf(result).includes("Mastered micro-batch loss scaling"));

  const link = fixture.bridgeStore.getSessionByChatId("chat-outcome");
  assert.equal(link?.outcomes.length, 1);
  assert.equal(link?.outcomes[0].confidence, "high");

  // Works even when called on an unlinked chat by creating a minimal session link.
  const adhocTool = ctx.getTool("t3_record_outcome", {
    chatId: "chat-fresh",
    agent: TEACHER,
  });
  const adhocRes = await adhocTool.execute("call-fresh", {
    summary: "Quick recap",
  });
  assert.equal(detailsOf(adhocRes).createdLink, true);
  assert.equal(
    fixture.bridgeStore.getSessionByChatId("chat-fresh")?.outcomes.length,
    1,
  );
});
