import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { VaultStore } from "@t3-learnharness/core/vault-store";
import {
  createBackendMock,
  createCurriculumRequest,
  readManifest,
  setupLearningFixture,
  sleep,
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
    vaultDir: string;
    bridgeDir: string;
    learnHarnessDataDir: string;
    learnHarnessExePath: string;
    terminologyLanguage: string;
    defaultExplanationLanguage: string;
  };
  configFilePath: string;
  pendingCount: number;
  courseCount: number;
  linkedSessionCount: number;
  bridgeDirExists: boolean;
  vaultDirExists: boolean;
}

interface QueueListPayload {
  pending: Array<{ id: string; status: string; title: string }>;
  recent: Array<{ id: string; status: string; title: string }>;
}

/* -------------------------------------------------------------------------- */
/* status / queue.list / queue.dismiss                                        */
/* -------------------------------------------------------------------------- */

test("status, queue.list and queue.dismiss behave consistently", async (t) => {
  const { fixture, ctx } = await setupActivated(t);

  const status = await ctx.callOperation<StatusPayload>("status");
  assert.equal(status.config.vaultDir, fixture.vaultDir);
  assert.equal(status.config.bridgeDir, fixture.bridgeDir);
  assert.equal(status.config.terminologyLanguage, "en");
  assert.equal(status.config.defaultExplanationLanguage, "auto");
  assert.equal(status.configFilePath, fixture.configPath);
  assert.equal(status.pendingCount, 0);
  assert.equal(status.courseCount, 1);
  assert.equal(status.linkedSessionCount, 0);
  assert.equal(status.bridgeDirExists, true);
  assert.equal(status.vaultDirExists, true);

  const req1 = createCurriculumRequest(fixture);
  const req2 = fixture.bridgeStore.createRequest({
    sourceType: "adhoc",
    mode: "practice",
    title: "Practice sorting",
    goal: "Practice insertion sort",
    openingPrompt: "Give me sorting practice.",
  });

  const list = await ctx.callOperation<QueueListPayload>("queue.list");
  assert.deepEqual(
    list.pending.map((item) => item.id).sort(),
    [req1.id, req2.id].sort(),
  );
  assert.equal(list.recent.length, 0);

  const statusWithPending = await ctx.callOperation<StatusPayload>("status");
  assert.equal(statusWithPending.pendingCount, 2);

  const dismissed = await ctx.callOperation<{
    request: { id: string; status: string };
  }>("queue.dismiss", { requestId: req1.id });
  assert.equal(dismissed.request.id, req1.id);
  assert.equal(dismissed.request.status, "dismissed");

  const listAfterDismiss = await ctx.callOperation<QueueListPayload>(
    "queue.list",
  );
  assert.deepEqual(
    listAfterDismiss.pending.map((item) => item.id),
    [req2.id],
  );
  assert.ok(
    listAfterDismiss.recent.some(
      (item) => item.id === req1.id && item.status === "dismissed",
    ),
  );
  assert.ok(
    ctx.notifications.some(
      (note) =>
        note.topic === "queue-changed" &&
        (note.data as { pendingCount?: number }).pendingCount === 1,
    ),
  );

  await assert.rejects(
    ctx.callOperation("queue.dismiss", {}),
    /requestId/i,
  );
  await assert.rejects(
    ctx.callOperation("queue.dismiss", { requestId: "  " }),
    /requestId/i,
  );
  await assert.rejects(
    ctx.callOperation("queue.dismiss", { requestId: "req_missing" }),
    /Session request not found/i,
  );
});

/* -------------------------------------------------------------------------- */
/* queue.markStarted                                                          */
/* -------------------------------------------------------------------------- */

test("queue.markStarted updates the request, creates a session link, updates topic linkedChatIds and emits queue-changed", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const req = createCurriculumRequest(fixture);

  await assert.rejects(
    ctx.callOperation("queue.markStarted", {}),
    /requestId/i,
  );
  await assert.rejects(
    ctx.callOperation("queue.markStarted", { requestId: req.id }),
    /chatId/i,
  );
  await assert.rejects(
    ctx.callOperation("queue.markStarted", {
      requestId: "req_missing",
      chatId: "chat-1",
    }),
    /Session request not found/i,
  );

  const result = await ctx.callOperation<{
    request: {
      id: string;
      status: string;
      chatId: string;
      startedAt?: string;
    };
    link: { chatId: string; requestId?: string; courseId?: string; topicId?: string };
  }>("queue.markStarted", { requestId: req.id, chatId: "chat-marked" });

  assert.equal(result.request.status, "started");
  assert.equal(result.request.chatId, "chat-marked");
  assert.equal(typeof result.request.startedAt, "string");
  assert.equal(result.link.chatId, "chat-marked");
  assert.equal(result.link.requestId, req.id);
  assert.equal(result.link.courseId, "cs101");
  assert.equal(result.link.topicId, "arrays");

  const persistedRequest = fixture.bridgeStore.getRequest(req.id);
  assert.equal(persistedRequest?.status, "started");
  assert.equal(persistedRequest?.chatId, "chat-marked");

  const persistedLink = fixture.bridgeStore.getSessionByChatId("chat-marked");
  assert.ok(persistedLink);
  assert.equal(persistedLink.requestId, req.id);
  assert.equal(persistedLink.sourceType, "curriculum");
  assert.equal(persistedLink.mode, "teach");
  assert.equal(persistedLink.title, req.title);
  assert.equal(persistedLink.courseId, "cs101");
  assert.equal(persistedLink.topicId, "arrays");

  const syllabus = fixture.vaultStore.getSyllabus("cs101");
  const arraysTopic = syllabus?.units
    .flatMap((unit) => unit.topics)
    .find((topic) => topic.id === "arrays");
  assert.deepEqual(arraysTopic?.linkedChatIds, ["chat-marked"]);

  assert.ok(
    ctx.notifications.some((note) => note.topic === "queue-changed"),
    "markStarted emits queue-changed",
  );

  // Re-marking another request with the same chat does not duplicate linkedChatIds.
  const req2 = createCurriculumRequest(fixture, {
    title: "Arrays second session",
  });
  await ctx.callOperation("queue.markStarted", {
    requestId: req2.id,
    chatId: "chat-marked",
  });
  const updatedTopic = fixture.vaultStore
    .getSyllabus("cs101")
    ?.units.flatMap((unit) => unit.topics)
    .find((topic) => topic.id === "arrays");
  assert.deepEqual(updatedTopic?.linkedChatIds, ["chat-marked"]);
  assert.equal(
    fixture.bridgeStore.getSessionByChatId("chat-marked")?.requestId,
    req2.id,
  );

  // projectContext fields are copied into the session link.
  const codeRequest = fixture.bridgeStore.createRequest({
    sourceType: "codebase",
    mode: "practice",
    title: "Explore plugin code",
    goal: "Understand plugin entry point",
    openingPrompt: "Walk me through the plugin code.",
    projectContext: {
      projectName: "t3-learnharness",
      projectRoot: fixture.projectRoot,
      repoSummary: "Monorepo",
      focusQuestion: "Where does activate live?",
    },
  });
  const codeResult = await ctx.callOperation<{
    link: {
      projectName?: string;
      projectRoot?: string;
      sourceType: string;
      mode: string;
    };
  }>("queue.markStarted", {
    requestId: codeRequest.id,
    chatId: "chat-code",
  });
  assert.equal(codeResult.link.projectName, "t3-learnharness");
  assert.equal(codeResult.link.projectRoot, fixture.projectRoot);
  assert.equal(codeResult.link.sourceType, "codebase");
  assert.equal(codeResult.link.mode, "practice");

  // Missing course/topic in the vault must not fail markStarted.
  const missingCourseRequest = fixture.bridgeStore.createRequest({
    sourceType: "curriculum",
    mode: "teach",
    title: "Unknown course",
    goal: "Goal",
    openingPrompt: "Prompt",
    courseId: "unknown-course",
    topicId: "unknown-topic",
  });
  const missingCourseResult = await ctx.callOperation<{
    request: { status: string };
  }>("queue.markStarted", {
    requestId: missingCourseRequest.id,
    chatId: "chat-missing-course",
  });
  assert.equal(missingCourseResult.request.status, "started");
});

/* -------------------------------------------------------------------------- */
/* courses.list                                                               */
/* -------------------------------------------------------------------------- */

test("courses.list returns courses with stats, deadlines, recommendations and recent linked sessions", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const req = createCurriculumRequest(fixture);
  await ctx.callOperation("queue.markStarted", {
    requestId: req.id,
    chatId: "chat-course-list",
  });

  const payload = await ctx.callOperation<{
    courses: Array<Record<string, unknown>>;
    upcomingDeadlines: Array<Record<string, unknown>>;
    recentSessions: Array<Record<string, unknown>>;
  }>("courses.list");

  assert.equal(payload.courses.length, 1);
  const course = payload.courses[0];
  assert.equal(course.id, "cs101");
  assert.equal(course.code, "CS101");
  assert.equal(course.title, "Intro to Computer Science");
  assert.equal(course.term, "Fall 2026");
  assert.deepEqual(course.stats, {
    total: 4,
    mastered: 1,
    in_progress: 1,
    needs_practice: 1,
    not_started: 1,
  });
  assert.deepEqual(course.progress, { mastered: 1, total: 4 });
  assert.equal((course.deadlines as unknown[]).length, 2);
  assert.ok(
    (course.upcomingDeadlines as Array<Record<string, unknown>>).some(
      (deadline) => deadline.id === "midterm" && deadline.daysUntil === 3,
    ),
  );
  assert.deepEqual(
    (course.recommendedNextTopics as Array<Record<string, unknown>>).map(
      (topic) => topic.id,
    ),
    ["arrays", "graphs"],
  );
  const courseSessions = course.recentSessions as Array<
    Record<string, unknown>
  >;
  assert.ok(courseSessions.some((link) => link.chatId === "chat-course-list"));
  assert.ok(
    payload.recentSessions.some(
      (link) => link.chatId === "chat-course-list",
    ),
  );
  assert.ok(
    payload.upcomingDeadlines.some((deadline) => deadline.id === "midterm"),
  );

  // A course with no syllabus still lists with zeroed stats.
  fixture.vaultStore.upsertCourse({
    id: "math101",
    title: "Discrete Math",
  });
  const withEmpty = await ctx.callOperation<{
    courses: Array<Record<string, unknown>>;
  }>("courses.list");
  const math = withEmpty.courses.find((item) => item.id === "math101");
  assert.ok(math);
  assert.deepEqual(math.stats, {
    total: 0,
    mastered: 0,
    in_progress: 0,
    needs_practice: 0,
    not_started: 0,
  });
  assert.deepEqual(math.progress, { mastered: 0, total: 0 });
  assert.deepEqual(math.recommendedNextTopics, []);
});

/* -------------------------------------------------------------------------- */
/* config.save                                                                */
/* -------------------------------------------------------------------------- */

test("config.save persists config with fixed English terminology and takes effect immediately", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const newVaultDir = path.join(fixture.rootDir, "vault2");
  const newVault = new VaultStore(newVaultDir);
  newVault.upsertCourse({
    id: "math101",
    code: "MATH101",
    title: "Discrete Math",
  });

  const before = await ctx.callOperation<StatusPayload>("status");
  assert.equal(before.config.vaultDir, fixture.vaultDir);
  assert.equal(before.courseCount, 1);

  const after = await ctx.callOperation<StatusPayload>("config.save", {
    vaultDir: newVaultDir,
    defaultExplanationLanguage: "de",
  });
  assert.equal(after.config.vaultDir, newVaultDir);
  assert.equal(after.config.defaultExplanationLanguage, "de");
  assert.equal(after.config.terminologyLanguage, "en");
  assert.equal(after.vaultDirExists, true);
  assert.equal(after.courseCount, 1);
  assert.equal(after.configFilePath, fixture.configPath);

  const saved = JSON.parse(
    fs.readFileSync(fixture.configPath, "utf8"),
  ) as Record<string, unknown>;
  assert.equal(saved.vaultDir, newVaultDir);
  assert.equal(saved.defaultExplanationLanguage, "de");
  assert.equal(saved.terminologyLanguage, "en");

  // Dynamic resolveConfig: subsequent calls see the new vault without restart.
  const statusAfter = await ctx.callOperation<StatusPayload>("status");
  assert.equal(statusAfter.config.vaultDir, newVaultDir);
  const coursesAfter = await ctx.callOperation<{
    courses: Array<Record<string, unknown>>;
  }>("courses.list");
  assert.equal(coursesAfter.courses.length, 1);
  assert.equal(coursesAfter.courses[0].id, "math101");

  // Partial update keeps vaultDir and still pins terminology.
  const partial = await ctx.callOperation<StatusPayload>("config.save", {
    defaultExplanationLanguage: "auto",
  });
  assert.equal(partial.config.vaultDir, newVaultDir);
  assert.equal(partial.config.defaultExplanationLanguage, "auto");
  assert.equal(partial.config.terminologyLanguage, "en");

  await assert.rejects(
    ctx.callOperation("config.save", { vaultDir: "   " }),
    /vaultDir/i,
  );
  await assert.rejects(
    ctx.callOperation("config.save", { vaultDir: 123 }),
    /vaultDir/i,
  );
  await assert.rejects(
    ctx.callOperation("config.save", { defaultExplanationLanguage: 5 }),
    /defaultExplanationLanguage/i,
  );
  await assert.rejects(
    ctx.callOperation("config.save", { learnHarnessExePath: "/bin/sh" }),
    /learnHarnessExePath cannot be modified/i,
  );
  await assert.rejects(
    ctx.callOperation("config.save", { vaultDir: path.parse(fixture.rootDir).root }),
    /filesystem root/i,
  );
});

/* -------------------------------------------------------------------------- */
/* queue watcher notifications                                                */
/* -------------------------------------------------------------------------- */

test("queue watcher emits queue-changed and session-request when pending requests appear or change", async (t) => {
  const { fixture, ctx } = await setupActivated(t);
  const req = fixture.bridgeStore.createRequest({
    sourceType: "codebase",
    mode: "practice",
    title: "Watcher test request",
    goal: "Observe watcher events",
    openingPrompt: "Prompt",
  });

  const sawRequest = await waitFor(() =>
    ctx.notifications.some(
      (note) =>
        note.topic === "session-request" &&
        (note.data as { requestId?: string }).requestId === req.id,
    ),
  );
  assert.equal(sawRequest, true, "session-request notification was emitted");
  const sessionNote = ctx.notifications.find(
    (note) =>
      note.topic === "session-request" &&
      (note.data as { requestId?: string }).requestId === req.id,
  );
  const data = sessionNote?.data as Record<string, unknown>;
  assert.equal(data.requestId, req.id);
  assert.equal(data.title, req.title);
  assert.equal(data.sourceType, "codebase");
  assert.equal(data.mode, "practice");
  assert.ok(
    ctx.notifications.some(
      (note) =>
        note.topic === "queue-changed" &&
        (note.data as { pendingCount?: number }).pendingCount === 1,
    ),
  );

  // Directly dismissing through the store changes pending count to 0.
  fixture.bridgeStore.updateRequestStatus(req.id, "dismissed");
  const sawEmpty = await waitFor(() =>
    ctx.notifications.some(
      (note) =>
        note.topic === "queue-changed" &&
        (note.data as { pendingCount?: number }).pendingCount === 0,
    ),
  );
  assert.equal(sawEmpty, true, "queue-changed pendingCount 0 was emitted");
});

/* -------------------------------------------------------------------------- */
/* learning snapshot                                                          */
/* -------------------------------------------------------------------------- */

test("chats-changed/graph-changed events write a debounced lh-snapshot.json", async (t) => {
  const sessions = [{ id: "s1", title: "Arrays session" }];
  const graph = { version: 1, nodes: [{ id: "n1" }], chains: [] };
  const { fixture, ctx } = await setupActivated(t, { sessions, graph });

  assert.equal(fixture.bridgeStore.readSnapshot(), null);
  ctx.triggerEvent({ type: "chats-changed" });
  const written = await waitFor(
    () => fixture.bridgeStore.readSnapshot() !== null,
    2000,
  );
  assert.equal(written, true, "snapshot was written after chats-changed");
  const snapshot = fixture.bridgeStore.readSnapshot();
  assert.ok(snapshot);
  assert.equal(typeof snapshot.generatedAt, "string");
  assert.deepEqual(snapshot.sessions, sessions);
  assert.deepEqual(snapshot.graph, graph);

  // String events are handled defensively too.
  ctx.triggerEvent("graph-changed");
  await sleep(700);
  assert.ok(fixture.bridgeStore.readSnapshot());
});

test("snapshot writer is safe when learning reads throw", async (t) => {
  const { fixture, ctx } = await setupActivated(t, { learningThrows: true });
  ctx.triggerEvent({ type: "chats-changed" });
  const written = await waitFor(
    () => fixture.bridgeStore.readSnapshot() !== null,
    2000,
  );
  assert.equal(written, true);
  const snapshot = fixture.bridgeStore.readSnapshot();
  assert.ok(snapshot);
  assert.deepEqual(snapshot.sessions, []);
  assert.equal(snapshot.graph, null);
});
