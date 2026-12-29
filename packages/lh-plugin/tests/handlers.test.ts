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
  waitFor,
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

async function setupActivated(
  t: TestContext,
  options: {
    sessions?: unknown[];
    graph?: unknown;
    learningThrows?: boolean;
  } = {},
): Promise<{ fixture: LearningFixture; ctx: BackendMock }> {
  const fixture = setupLearningFixture(t);
  const mod = loadBuiltBackend();
  const ctx = createBackendMock({
    manifest: readManifest(distDir),
    directory: distDir,
    dataDirectory: fixture.dataDir,
    ...options,
  });
  mod.activate(ctx);
  t.after(() => ctx.disposeByAbort());
  return { fixture, ctx };
}

interface StatusPayload {
  config: {
    bridgeDir: string;
    learnHarnessDataDir: string;
    learnHarnessExePath: string;
    terminologyLanguage: string;
    defaultExplanationLanguage: string;
  };
  configFilePath: string;
  pendingCount: number;
  linkedSessionCount: number;
  bridgeDirExists: boolean;
}

test("status, queue.list, queue.dismiss, and sessions.list work consistently", async (t) => {
  const { fixture, ctx } = await setupActivated(t);

  const status = await ctx.callOperation<StatusPayload>("status");
  assert.equal(status.config.bridgeDir, fixture.bridgeDir);
  assert.equal(status.config.terminologyLanguage, "en");
  assert.equal(status.config.defaultExplanationLanguage, "auto");
  assert.equal(status.configFilePath, fixture.configPath);
  assert.equal(status.pendingCount, 0);
  assert.equal(status.linkedSessionCount, 0);
  assert.equal(status.bridgeDirExists, true);

  const req1 = createCodebaseRequest(fixture);
  const req2 = fixture.bridgeStore.createRequest({
    sourceType: "adhoc",
    mode: "practice",
    title: "Practice sorting",
    goal: "Practice insertion sort",
    openingPrompt: "Give me sorting practice.",
  });

  const list = await ctx.callOperation<{
    pending: Array<{ id: string }>;
    recent: Array<{ id: string; status: string }>;
  }>("queue.list");
  assert.deepEqual(
    list.pending.map((item) => item.id).sort(),
    [req1.id, req2.id].sort(),
  );

  const dismissed = await ctx.callOperation<{
    request: { id: string; status: string };
  }>("queue.dismiss", { requestId: req1.id });
  assert.equal(dismissed.request.status, "dismissed");

  await assert.rejects(ctx.callOperation("queue.dismiss", {}), /requestId/i);
  await assert.rejects(
    ctx.callOperation("queue.dismiss", { requestId: "req_missing" }),
    /Session request not found/i,
  );
});

test("queue.markStarted, session.brief, session.saveNote, and session.deleteNote round-trip cleanly", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const req = createCodebaseRequest(fixture);

  const started = await ctx.callOperation<{
    request: { id: string; status: string; chatId: string };
    link: { chatId: string; projectName?: string; projectRoot?: string };
  }>("queue.markStarted", { requestId: req.id, chatId: "chat-marked" });

  assert.equal(started.request.status, "started");
  assert.equal(started.request.chatId, "chat-marked");
  assert.equal(started.link.projectName, "mini-torch");
  assert.equal(started.link.projectRoot, fixture.projectRoot);

  const sessions = await ctx.callOperation<{
    linkedChatIds: string[];
    recentSessions: Array<{ chatId: string }>;
  }>("sessions.list");
  assert.deepEqual(sessions.linkedChatIds, ["chat-marked"]);
  assert.equal(sessions.recentSessions.length, 1);

  const saved = await ctx.callOperation<{
    note: { id: string; source: string; markdown: string; messageId?: string };
  }>("session.saveNote", {
    chatId: "chat-marked",
    source: "selection",
    markdown: "**Key insight:** `loss / accum_steps` scales gradients.",
    messageId: "msg-9",
  });
  assert.match(saved.note.id, /^note_/);
  assert.equal(saved.note.source, "selection");
  assert.equal(saved.note.messageId, "msg-9");
  assert.ok(
    ctx.notifications.some(
      (n) =>
        n.topic === "session-updated" &&
        (n.data as { chatId?: string }).chatId === "chat-marked",
    ),
  );

  const brief = await ctx.callOperation<{
    linked: boolean;
    request: { id: string };
    link: { savedNotes: Array<{ id: string }> };
  }>("session.brief", { chatId: "chat-marked" });
  assert.equal(brief.linked, true);
  assert.equal(brief.request.id, req.id);
  assert.equal(brief.link.savedNotes.length, 1);

  const afterDel = await ctx.callOperation<{
    link: { savedNotes: Array<{ id: string }> };
  }>("session.deleteNote", {
    chatId: "chat-marked",
    noteId: saved.note.id,
  });
  assert.equal(afterDel.link.savedNotes.length, 0);

  const unlinkedBrief = await ctx.callOperation<{ linked: boolean }>(
    "session.brief",
    { chatId: "unrelated-chat" },
  );
  assert.equal(unlinkedBrief.linked, false);
});

test("config.save persists settings, pins terminology to en, and blocks learnHarnessExePath", async (t) => {
  const { fixture, ctx } = await setupActivated(t);

  const saved = await ctx.callOperation<StatusPayload>("config.save", {
    defaultExplanationLanguage: "hr",
  });
  assert.equal(saved.config.defaultExplanationLanguage, "hr");
  assert.equal(saved.config.terminologyLanguage, "en");

  const onDisk = JSON.parse(
    fs.readFileSync(fixture.configPath, "utf8"),
  ) as Record<string, unknown>;
  assert.equal(onDisk.defaultExplanationLanguage, "hr");
  assert.equal(onDisk.terminologyLanguage, "en");

  await assert.rejects(
    ctx.callOperation("config.save", {
      learnHarnessExePath: "/usr/bin/learnharness",
    }),
    /cannot be modified via plugin RPC/i,
  );
  await assert.rejects(
    ctx.callOperation("config.save", {
      bridgeDir: path.parse(fixture.rootDir).root,
    }),
    /filesystem root/i,
  );
});

test("file watcher emits queue-changed and session-request for newly queued requests", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const req = createCodebaseRequest(fixture);
  const notified = await waitFor(
    () =>
      ctx.notifications.some(
        (n) =>
          n.topic === "session-request" &&
          (n.data as { requestId?: string }).requestId === req.id,
      ),
    3000,
  );
  assert.equal(notified, true);
});
