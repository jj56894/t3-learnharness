import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import {
  BridgeStore,
  type CreateRequestInput,
} from "../src/bridge-store.js";
import type { SessionLink } from "../src/schemas.js";
import { createTempDir, writeFile } from "./test-helpers.js";

test("BridgeStore creates, reads, lists, starts, and updates requests", (t) => {
  const bridgeDir = createTempDir(t, "t3lh-bridge-requests");
  let currentTime = new Date("2025-01-01T10:00:00.000Z");
  const advance = (ms = 1000): void => {
    currentTime = new Date(currentTime.getTime() + ms);
  };
  const store = new BridgeStore(bridgeDir, { now: () => currentTime });

  const first = store.createRequest({
    sourceType: "adhoc",
    mode: "teach",
    title: "Recursion basics",
    goal: "Understand recursion",
    openingPrompt: "Let's study recursion",
    priority: "high",
    language: { explanationLanguage: "bs" },
  });
  assert.match(first.id, /^req_/);
  assert.equal(first.status, "pending");
  assert.equal(first.createdAt, "2025-01-01T10:00:00.000Z");
  assert.equal(first.updatedAt, "2025-01-01T10:00:00.000Z");
  assert.deepEqual(first.language, {
    explanationLanguage: "bs",
    terminologyLanguage: "en",
  });
  const firstFile = path.join(bridgeDir, "requests", `${first.id}.json`);
  assert.equal(fs.existsSync(firstFile), true);

  advance();
  const secondInput: CreateRequestInput = {
    id: "req-b",
    status: "started",
    sourceType: "codebase",
    mode: "practice",
    title: "Bridge store",
    goal: "Trace request persistence",
    openingPrompt: "Practice with the bridge store",
    projectContext: {
      projectName: "T3 LearnHarness",
      projectRoot: "/workspace/repo",
      repoSummary: "Workspace",
      focusQuestion: "How are requests stored?",
      keyFiles: [{ path: "packages/core/src/bridge-store.ts", role: "store" }],
    },
    priority: "low",
  };
  const second = store.createRequest(secondInput);
  assert.equal(second.id, "req-b");
  assert.equal(second.createdAt, "2025-01-01T10:00:01.000Z");

  assert.deepEqual(store.getRequest(first.id), first);
  assert.equal(store.getRequest("does-not-exist"), null);
  assert.throws(() => store.getRequest("../escape"), /Invalid session request id/);

  assert.deepEqual(
    store.listRequests().map((request) => request.id),
    ["req-b", first.id],
  );
  assert.deepEqual(
    store.listRequests({ status: "pending" }).map((request) => request.id),
    [first.id],
  );
  assert.deepEqual(
    store.listRequests({ mode: "practice" }).map((request) => request.id),
    ["req-b"],
  );
  assert.deepEqual(
    store.listRequests({ projectName: "t3 learnharness" }).map((request) => request.id),
    ["req-b"],
  );
  assert.deepEqual(
    store.listRequests({ priority: "low" }).map((request) => request.id),
    ["req-b"],
  );
  assert.deepEqual(
    store
      .listRequests({ sourceType: "adhoc", mode: "teach" })
      .map((request) => request.id),
    [first.id],
  );
  assert.deepEqual(store.listRequests({ projectName: "missing" }), []);

  // Corrupt and unrelated files in requests/ are ignored.
  writeFile(path.join(bridgeDir, "requests", "broken.json"), "{ nope");
  writeFile(path.join(bridgeDir, "requests", "notes.txt"), "ignore me");
  assert.equal(store.listRequests().length, 2);

  advance();
  const started = store.markStarted("req-b", "chat-2");
  assert.equal(started.status, "started");
  assert.equal(started.chatId, "chat-2");
  assert.equal(started.startedAt, "2025-01-01T10:00:02.000Z");
  assert.equal(started.updatedAt, "2025-01-01T10:00:02.000Z");

  advance();
  const startedAgain = store.markStarted("req-b", "chat-2");
  assert.equal(startedAgain.startedAt, "2025-01-01T10:00:02.000Z");
  assert.equal(startedAgain.updatedAt, "2025-01-01T10:00:03.000Z");
  assert.throws(() => store.markStarted("missing-request", "chat-x"));
  assert.throws(() => store.markStarted("req-b", "   "));

  advance();
  const dismissed = store.updateRequestStatus(first.id, "dismissed");
  assert.equal(dismissed.status, "dismissed");
  assert.equal(dismissed.updatedAt, "2025-01-01T10:00:04.000Z");
  assert.throws(() => store.updateRequestStatus(first.id, "bogus" as never));
  assert.throws(() => store.updateRequestStatus("missing-request", "started"));

  const reloaded = new BridgeStore(bridgeDir).getRequest(first.id);
  assert.equal(reloaded?.status, "dismissed");
});

test("BridgeStore manages session links, outcomes, saved notes, and persistence", (t) => {
  const bridgeDir = createTempDir(t, "t3lh-bridge-sessions");
  let currentTime = new Date("2025-02-01T08:00:00.000Z");
  const advance = (ms = 1000): void => {
    currentTime = new Date(currentTime.getTime() + ms);
  };
  const store = new BridgeStore(bridgeDir, { now: () => currentTime });

  assert.deepEqual(store.readSessionsMap(), { version: 1, links: {} });
  assert.equal(store.getSessionByChatId("chat-1"), null);
  assert.deepEqual(store.getSessionsForProject("T3 LearnHarness"), []);
  assert.throws(() =>
    store.recordOutcome("chat-1", { summary: "no link yet" }),
  );
  assert.throws(() =>
    store.addSavedNote("chat-1", { source: "selection", markdown: "note" }),
  );

  advance();
  const chatOne = store.upsertSessionLink({
    chatId: "chat-1",
    requestId: "req-1",
    sourceType: "codebase",
    mode: "teach",
    title: "Bridge store deep dive",
    linkedAt: "2025-02-01T08:00:05.000Z",
    projectName: "T3 LearnHarness",
    projectRoot: "/workspace/t3-learnharness",
  });
  assert.equal(chatOne.linkedAt, "2025-02-01T08:00:05.000Z");
  assert.deepEqual(chatOne.outcomes, []);
  assert.deepEqual(chatOne.savedNotes, []);
  assert.equal(chatOne.lastSyncedAt, undefined);

  advance();
  const withOutcome = store.recordOutcome("chat-1", {
    summary: "Covered atomic writes",
    coveredObjectives: ["Explain atomic rename"],
    misconceptions: ["Confused sync vs async fsync"],
    confidence: "medium",
    recommendedNext: "Trace session-map locking",
  });
  assert.equal(withOutcome.outcomes.length, 1);
  assert.equal(withOutcome.outcomes[0].recordedAt, "2025-02-01T08:00:02.000Z");
  assert.equal(withOutcome.outcomes[0].confidence, "medium");
  assert.equal(withOutcome.lastSyncedAt, "2025-02-01T08:00:02.000Z");

  advance();
  const withNote = store.addSavedNote("chat-1", {
    source: "selection",
    markdown: "**Key insight:** `atomicWriteJson` writes a temp file then renames.",
    messageId: "msg-42",
  });
  assert.equal(withNote.savedNotes.length, 1);
  assert.match(withNote.savedNotes[0].id, /^note_/);
  assert.equal(withNote.savedNotes[0].source, "selection");
  assert.equal(withNote.savedNotes[0].messageId, "msg-42");

  advance();
  const merged = store.upsertSessionLink({
    chatId: "chat-1",
    requestId: "req-1",
    sourceType: "codebase",
    mode: "teach",
    title: "Bridge store renamed",
    projectName: "T3 LearnHarness",
    projectRoot: "/workspace/t3-learnharness",
    linkedAt: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(merged.title, "Bridge store renamed");
  assert.equal(merged.linkedAt, "2025-02-01T08:00:05.000Z");
  assert.equal(merged.outcomes.length, 1);
  assert.equal(merged.savedNotes.length, 1);

  advance();
  const afterDeleteNote = store.deleteSavedNote("chat-1", withNote.savedNotes[0].id);
  assert.equal(afterDeleteNote.savedNotes.length, 0);

  advance();
  store.upsertSessionLink({
    chatId: "chat-2",
    sourceType: "codebase",
    mode: "practice",
    title: "MCP handlers",
    projectName: "T3 LearnHarness",
    projectRoot: "/workspace/t3-learnharness",
    linkedAt: "2025-02-01T09:00:00.000Z",
  });
  advance();
  store.upsertSessionLink({
    chatId: "chat-3",
    sourceType: "codebase",
    mode: "teach",
    title: "Embeddings",
    projectName: "PyTorch Fork",
    projectRoot: "/workspace/pytorch-fork",
    linkedAt: "2025-02-01T10:00:00.000Z",
  });

  assert.equal(store.getSessionByChatId("chat-1")?.title, "Bridge store renamed");
  assert.deepEqual(
    store.getSessionsForProject("T3 LearnHarness").map((link) => link.chatId),
    ["chat-2", "chat-1"],
  );
  assert.deepEqual(
    store.getSessionsForProject("/workspace/pytorch-fork").map((link) => link.chatId),
    ["chat-3"],
  );
  assert.deepEqual(
    store.listSessionLinks().map((link) => link.chatId),
    ["chat-3", "chat-2", "chat-1"],
  );

  assert.throws(() => store.recordOutcome("chat-missing", { summary: "x" }));

  const persisted = new BridgeStore(bridgeDir);
  const map = persisted.readSessionsMap();
  assert.equal(map.version, 1);
  assert.equal(Object.keys(map.links).length, 3);
  assert.equal(map.links["chat-1"].outcomes.length, 1);

  writeFile(path.join(bridgeDir, "sessions-map.json"), "{ broken json");
  assert.deepEqual(store.readSessionsMap(), { version: 1, links: {} });
});

test("BridgeStore reads and writes the LH snapshot", (t) => {
  const bridgeDir = createTempDir(t, "t3lh-bridge-snapshot");
  const store = new BridgeStore(bridgeDir);

  assert.equal(store.readSnapshot(), null);
  const snapshot = {
    generatedAt: "2025-01-01T00:00:00.000Z",
    chats: [{ id: "c1" }],
    nested: { ok: true, count: 2 },
  };
  store.writeSnapshot(snapshot);
  assert.deepEqual(store.readSnapshot(), snapshot);

  const updated = { generatedAt: "2025-01-02T00:00:00.000Z", chats: [] };
  store.writeSnapshot(updated);
  assert.deepEqual(new BridgeStore(bridgeDir).readSnapshot(), updated);
  assert.throws(() => store.writeSnapshot([] as unknown as Record<string, unknown>));

  writeFile(path.join(bridgeDir, "lh-snapshot.json"), "null");
  assert.equal(store.readSnapshot(), null);
});

test("BridgeStore link inputs are validated", (t) => {
  const bridgeDir = createTempDir(t, "t3lh-bridge-validate");
  const store = new BridgeStore(bridgeDir);
  assert.throws(() =>
    store.upsertSessionLink({
      chatId: "",
      sourceType: "codebase",
      mode: "teach",
      title: "Invalid",
      linkedAt: "2025-01-01T00:00:00.000Z",
    }),
  );
  const valid = store.upsertSessionLink({
    chatId: "chat-valid",
    sourceType: "adhoc",
    mode: "teach",
    title: "Valid",
    linkedAt: "2025-01-01T00:00:00.000Z",
  });
  assert.equal(valid.chatId, "chat-valid");
  assert.ok(valid satisfies SessionLink);

  assert.equal(store.getSessionByChatId("toString"), null);
  assert.equal(store.getSessionByChatId("constructor"), null);
  assert.equal(store.getSessionByChatId("__proto__"), null);
  assert.throws(() =>
    store.upsertSessionLink({
      chatId: "__proto__",
      sourceType: "adhoc",
      mode: "teach",
      title: "Bad",
      linkedAt: "2025-01-01T00:00:00.000Z",
    }),
  );
  assert.throws(() => store.recordOutcome("constructor", { summary: "bad" }));
});
