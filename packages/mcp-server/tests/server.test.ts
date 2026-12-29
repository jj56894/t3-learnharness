import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { TOOL_NAMES } from "../src/server.js";
import {
  createFixture,
  expectToolOk,
  readToolError,
} from "./test-helpers.js";

test("TOOL_NAMES exposes the 7 focused T3-LearnHarness MCP tools", () => {
  assert.deepEqual([...TOOL_NAMES], [
    "learnharness_open_session",
    "learnharness_queue_list",
    "learnharness_queue_cancel",
    "learnharness_list_sessions",
    "learnharness_get_session_digest",
    "learnharness_query_graph",
    "learnharness_config",
  ]);
});

test("learnharness_open_session queues codebase and adhoc requests, resolves graph nodes, and invokes launcher", async (t) => {
  const f = createFixture(t);
  const launchedTargets: string[] = [];
  const handlers = f.createHandlers(
    {},
    {
      launchApp(exePath) {
        launchedTargets.push(exePath);
        return { launched: true, note: `Focused ${exePath}` };
      },
    },
  );

  const openCodebase = expectToolOk<{
    requestId: string;
    status: string;
    title: string;
    mode: string;
    sourceType: string;
    launchNote: string;
    promptPreview: string;
    nextStep: string;
  }>(
    await handlers.learnharness_open_session({
      sourceType: "codebase",
      mode: "teach",
      goal: "Walk through gradient accumulation in train.py",
      projectContext: {
        projectName: "mini-torch",
        projectRoot: f.projectDir,
        repoSummary: "Minimal PyTorch-like training loop",
        focusQuestion: "How does loss scaling keep gradients consistent?",
        keyFiles: [
          { path: "src/train.py", role: "training step", lines: "1-20" },
        ],
        relatedConcepts: ["backpropagation", "micro-batches"],
      },
      graphNodeIds: ["n1", "n2", "missing"],
      language: { explanationLanguage: "hr", terminologyLanguage: "de" },
      priority: "high",
      estimatedMinutes: 35,
    }),
  );

  assert.equal(openCodebase.status, "pending");
  assert.equal(openCodebase.sourceType, "codebase");
  assert.equal(openCodebase.mode, "teach");
  assert.equal(launchedTargets.length, 1);
  assert.match(openCodebase.launchNote, /Focused/);
  assert.ok(openCodebase.promptPreview.length > 0);
  assert.match(openCodebase.nextStep, /Start Session/);

  const saved = f.bridge.getRequest(openCodebase.requestId);
  assert.ok(saved);
  assert.equal(saved.status, "pending");
  assert.deepEqual(saved.language, {
    explanationLanguage: "hr",
    terminologyLanguage: "en",
  });
  assert.equal(saved.graphPropositions?.length, 2);
  assert.equal(saved.projectContext?.projectName, "mini-torch");

  // Defaults sourceType to codebase when projectContext is provided and skips launch when focusApp=false.
  const implicitCodebase = expectToolOk<{
    requestId: string;
    sourceType: string;
    launchNote: string;
  }>(
    await handlers.learnharness_open_session({
      goal: "Trace autograd tape",
      projectContext: {
        projectName: "mini-torch",
        projectRoot: f.projectDir,
        repoSummary: "Minimal autograd",
        focusQuestion: "How are backward hooks registered?",
      },
      focusApp: false,
    }),
  );
  assert.equal(implicitCodebase.sourceType, "codebase");
  assert.equal(launchedTargets.length, 1);
  assert.match(implicitCodebase.launchNote, /focusApp=false/);

  // Adhoc session defaults sourceType to adhoc.
  const adhoc = expectToolOk<{
    requestId: string;
    sourceType: string;
    mode: string;
  }>(
    await handlers.learnharness_open_session({
      mode: "practice",
      goal: "Practice lock-free ring buffer invariants",
      focusApp: false,
    }),
  );
  assert.equal(adhoc.sourceType, "adhoc");
  assert.equal(adhoc.mode, "practice");

  // Rejects relative or filesystem-root projectRoot.
  assert.match(
    readToolError(
      await handlers.learnharness_open_session({
        sourceType: "codebase",
        goal: "Bad root",
        projectContext: {
          projectName: "bad",
          projectRoot: "relative/path",
          repoSummary: "x",
          focusQuestion: "y",
        },
        focusApp: false,
      }),
    ),
    /absolute path/i,
  );
  assert.match(
    readToolError(
      await handlers.learnharness_open_session({
        sourceType: "codebase",
        goal: "Filesystem root",
        projectContext: {
          projectName: "root",
          projectRoot: path.parse(f.rootDir).root,
          repoSummary: "x",
          focusQuestion: "y",
        },
        focusApp: false,
      }),
    ),
    /filesystem root/i,
  );
});

test("learnharness_queue_list and learnharness_queue_cancel filter and cancel pending requests", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const req1 = expectToolOk<{ requestId: string }>(
    await handlers.learnharness_open_session({
      sourceType: "codebase",
      mode: "teach",
      goal: "Goal 1",
      projectContext: {
        projectName: "mini-torch",
        projectRoot: f.projectDir,
        repoSummary: "Summary",
        focusQuestion: "Q1?",
      },
      focusApp: false,
    }),
  );
  const req2 = expectToolOk<{ requestId: string }>(
    await handlers.learnharness_open_session({
      sourceType: "adhoc",
      mode: "practice",
      goal: "Goal 2",
      focusApp: false,
    }),
  );

  const allPending = expectToolOk<{ count: number; requests: Array<{ id: string }> }>(
    await handlers.learnharness_queue_list({ status: "pending" }),
  );
  assert.equal(allPending.count, 2);

  const byProject = expectToolOk<{ count: number; requests: Array<{ id: string }> }>(
    await handlers.learnharness_queue_list({ projectName: "mini-torch" }),
  );
  assert.deepEqual(
    byProject.requests.map((r) => r.id),
    [req1.requestId],
  );

  const cancelled = expectToolOk<{ cancelled: boolean; status: string }>(
    await handlers.learnharness_queue_cancel({ requestId: req2.requestId }),
  );
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.status, "cancelled");

  // Cancelling a non-pending request fails clearly.
  assert.match(
    readToolError(
      await handlers.learnharness_queue_cancel({ requestId: req2.requestId }),
    ),
    /Only pending requests can be cancelled/i,
  );
  assert.match(
    readToolError(
      await handlers.learnharness_queue_cancel({ requestId: "req_missing" }),
    ),
    /not found/i,
  );
});

test("learnharness_list_sessions, learnharness_get_session_digest, and learnharness_query_graph read chats, graph, outcomes, and saved notes", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const all = expectToolOk<{ total: number; sessions: Array<{ id: string }> }>(
    await handlers.learnharness_list_sessions({}),
  );
  assert.equal(all.total, 3);

  const byProject = expectToolOk<{ total: number; sessions: Array<{ id: string }> }>(
    await handlers.learnharness_list_sessions({ projectName: "mini-torch" }),
  );
  assert.deepEqual(
    byProject.sessions.map((s) => s.id),
    ["chat_a"],
  );

  const riskOnly = expectToolOk<{ total: number; sessions: Array<{ id: string }> }>(
    await handlers.learnharness_list_sessions({ compactionRiskOnly: true }),
  );
  assert.deepEqual(
    riskOnly.sessions.map((s) => s.id),
    ["chat_big"],
  );

  const digest = expectToolOk<{
    chatId: string;
    outcomes: Array<{ summary: string }>;
    savedNotes: Array<{ id: string; markdown: string; source: string }>;
    graphNodes: Array<{ id: string }>;
    graphChains: Array<{ id: string }>;
  }>(await handlers.learnharness_get_session_digest({ chatId: "chat_a" }));
  assert.equal(digest.chatId, "chat_a");
  assert.equal(digest.outcomes.length, 1);
  assert.match(digest.outcomes[0].summary, /loss scaling/i);
  assert.equal(digest.savedNotes.length, 1);
  assert.equal(digest.savedNotes[0].id, "note-saved-1");
  assert.equal(digest.savedNotes[0].source, "selection");
  assert.deepEqual(
    digest.graphNodes.map((n) => n.id),
    ["n1", "n2"],
  );
  assert.deepEqual(
    digest.graphChains.map((c) => c.id),
    ["c1"],
  );

  assert.match(
    readToolError(
      await handlers.learnharness_get_session_digest({ chatId: "chat_nope" }),
    ),
    /not found/i,
  );

  const graph = expectToolOk<{
    totalMatched: number;
    nodes: Array<{ id: string; projectNames: string[] }>;
    chains: Array<{ id: string }>;
  }>(
    await handlers.learnharness_query_graph({
      projectName: "mini-torch",
    }),
  );
  assert.equal(graph.totalMatched, 2);
  assert.deepEqual(graph.nodes[0].projectNames, ["mini-torch"]);
  assert.deepEqual(
    graph.chains.map((c) => c.id),
    ["c1"],
  );
});

test("learnharness_config reads/updates config, pins terminology to English, and blocks learnHarnessExePath writes", async (t) => {
  const f = createFixture(t);
  const handlers = createFixture(t).createHandlers();

  const initial = expectToolOk<{
    updated: boolean;
    config: { terminologyLanguage: string; defaultExplanationLanguage: string };
  }>(await handlers.learnharness_config({}));
  assert.equal(initial.updated, false);
  assert.equal(initial.config.terminologyLanguage, "en");

  const updated = expectToolOk<{
    updated: boolean;
    configFilePath: string;
    config: { terminologyLanguage: string; defaultExplanationLanguage: string };
  }>(
    await handlers.learnharness_config({
      defaultExplanationLanguage: "hr",
      terminologyLanguage: "de",
    }),
  );
  assert.equal(updated.updated, true);
  assert.equal(updated.config.defaultExplanationLanguage, "hr");
  assert.equal(updated.config.terminologyLanguage, "en");
  const disk = JSON.parse(fs.readFileSync(updated.configFilePath, "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(disk.defaultExplanationLanguage, "hr");
  assert.equal(disk.terminologyLanguage, "en");

  assert.match(
    readToolError(
      await handlers.learnharness_config({
        learnHarnessExePath: "/usr/bin/learnharness",
      }),
    ),
    /cannot be modified via MCP/i,
  );
  assert.match(
    readToolError(
      await handlers.learnharness_config({
        bridgeDir: path.parse(f.rootDir).root,
      }),
    ),
    /filesystem root/i,
  );
});
