import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { MAX_OPENING_PROMPT_CHARS } from "@t3-learnharness/core/prompt-builder";
import {
  TOOL_NAMES,
  createToolHandlers,
  type ToolHandlers,
} from "../src/server.js";
import {
  createFixture,
  expectToolOk,
  readToolError,
  writeFile,
  type ToolCallResultLike,
} from "./test-helpers.js";

function assertNoError(result: ToolCallResultLike): void {
  assert.notEqual(
    result.isError,
    true,
    `unexpected tool error: ${result.content?.[0]?.text ?? ""}`,
  );
}

test("server exposes all 13 named tool handlers", () => {
  const handlers = createToolHandlers({}, { env: {} });
  assert.equal(TOOL_NAMES.length, 13);
  assert.deepEqual(Object.keys(handlers).sort(), [...TOOL_NAMES].sort());
});

test("learnharness_open_session enriches a curriculum request from vault and graph", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const result = await handlers.learnharness_open_session({
    sourceType: "curriculum",
    mode: "teach",
    goal: "Understand recursion basics",
    courseId: "cs101",
    topicId: "t1",
    graphNodeIds: ["n1", "n2", "n1", "missing-node"],
    createdByThread: "thread-xyz",
    focusApp: false,
  });
  assertNoError(result);
  const data = expectToolOk<any>(result);

  assert.match(data.requestId, /^req_/);
  assert.equal(data.status, "pending");
  assert.equal(data.mode, "teach");
  assert.equal(data.sourceType, "curriculum");
  assert.equal(
    data.nextStep,
    "Click 'Start Session' in LearnHarness -> T3 Study sidebar.",
  );
  assert.match(data.launchNote, /focusApp=false/);
  assert.equal(typeof data.promptPreview, "string");
  assert.ok(data.promptPreview.length <= 500);
  assert.ok(data.promptPreview.includes("LearnHarness session"));

  const persisted = f.bridge.getRequest(data.requestId);
  assert.ok(persisted);
  assert.equal(persisted.status, "pending");
  assert.equal(persisted.sourceType, "curriculum");
  assert.equal(persisted.mode, "teach");
  assert.equal(persisted.courseId, "cs101");
  assert.equal(persisted.topicId, "t1");
  assert.ok(persisted.title.includes("Recursion basics"));
  assert.ok(persisted.title.includes("CS101"));
  assert.equal(persisted.goal, "Understand recursion basics");
  assert.deepEqual(persisted.language, {
    explanationLanguage: "bs",
    terminologyLanguage: "en",
  });
  assert.equal(persisted.examConstraints, "Written exam with proofs.");
  assert.deepEqual(persisted.materialRefs, [
    { path: "recursion-notes.md", label: "Recursion notes", kind: "notes" },
  ]);
  assert.deepEqual(persisted.syllabusObjectives, [
    "Explain recursion base and recursive case",
  ]);
  assert.equal(persisted.estimatedMinutes, 45);
  assert.deepEqual(persisted.graphPropositions, [
    {
      id: "n1",
      name: "Recursion",
      statement:
        "Recursion solves a problem by reducing it to smaller subproblems.",
    },
    {
      id: "n2",
      name: "Memoization",
      statement: "Memoization caches recursive results.",
    },
  ]);
  assert.equal(persisted.createdByThread, "thread-xyz");
  assert.ok(persisted.openingPrompt.includes("Course: CS101 — Intro to CS"));
  assert.ok(persisted.openingPrompt.includes("Unit: Foundations"));
  assert.ok(persisted.openingPrompt.includes("Syllabus objectives:"));
  assert.ok(
    persisted.openingPrompt.includes("Exam constraints: Written exam with proofs."),
  );
  assert.ok(persisted.openingPrompt.includes("Graph focus:"));
  assert.ok(persisted.openingPrompt.includes("Materials:"));
  assert.ok(persisted.openingPrompt.length <= MAX_OPENING_PROMPT_CHARS);
});

test("learnharness_open_session language precedence, explicit prompts, and defaults", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const explicitLanguage = await handlers.learnharness_open_session({
    sourceType: "curriculum",
    goal: "Trace recursion",
    courseId: "cs101",
    topicId: "t1",
    language: {
      explanationLanguage: "de",
      terminologyLanguage: "fr",
      notes: "Use simple German.",
    },
    focusApp: false,
  });
  assertNoError(explicitLanguage);
  const explicitLanguageData = expectToolOk<any>(explicitLanguage);
  const reqLanguage = f.bridge.getRequest(explicitLanguageData.requestId);
  assert.deepEqual(reqLanguage?.language, {
    explanationLanguage: "de",
    terminologyLanguage: "en",
    notes: "Use simple German.",
  });
  assert.match(
    reqLanguage?.openingPrompt ?? "",
    /Language rule: explain in German \(de\); keep all CS\/technical terminology in English\./,
  );

  const customPrompt = await handlers.learnharness_open_session({
    sourceType: "adhoc",
    goal: "Quick review",
    openingPrompt: "  Custom prompt line 1\nline 2  ",
    focusApp: false,
  });
  assertNoError(customPrompt);
  const customPromptData = expectToolOk<any>(customPrompt);
  const reqCustom = f.bridge.getRequest(customPromptData.requestId);
  assert.equal(reqCustom?.openingPrompt, "Custom prompt line 1\nline 2");

  const hugePrompt = await handlers.learnharness_open_session({
    sourceType: "adhoc",
    goal: "Huge prompt",
    openingPrompt: "x".repeat(5000),
    focusApp: false,
  });
  assertNoError(hugePrompt);
  const hugePromptData = expectToolOk<any>(hugePrompt);
  const reqHuge = f.bridge.getRequest(hugePromptData.requestId);
  assert.equal(reqHuge?.openingPrompt.length, MAX_OPENING_PROMPT_CHARS);
  assert.ok(reqHuge?.openingPrompt.endsWith("…"));

  const blankPrompt = await handlers.learnharness_open_session({
    sourceType: "adhoc",
    goal: "Blank prompt",
    openingPrompt: "   ",
    focusApp: false,
  });
  assert.match(readToolError(blankPrompt), /openingPrompt must be non-empty/);

  const operations = await handlers.learnharness_open_session({
    sourceType: "adhoc",
    goal: "Operation defaults",
    focusApp: false,
  });
  assertNoError(operations);
  const operationsData = expectToolOk<any>(operations);
  assert.equal(operationsData.mode, "teach");
  const reqDefaults = f.bridge.getRequest(operationsData.requestId);
  assert.equal(reqDefaults?.mode, "teach");
  assert.deepEqual(reqDefaults?.language, {
    explanationLanguage: "auto",
    terminologyLanguage: "en",
  });

  const handlersFr = f.createHandlers({ defaultExplanationLanguage: "fr" });
  const adhocFr = await handlersFr.learnharness_open_session({
    sourceType: "adhoc",
    goal: "Adhoc French",
    focusApp: false,
  });
  const adhocFrReq = f.bridge.getRequest(
    expectToolOk<any>(adhocFr).requestId,
  );
  assert.equal(adhocFrReq?.language.explanationLanguage, "fr");

  const autoCourseFr = await handlersFr.learnharness_open_session({
    sourceType: "curriculum",
    goal: "Auto language course",
    courseId: "cs202",
    topicId: "ds1",
    focusApp: false,
  });
  const autoCourseFrReq = f.bridge.getRequest(
    expectToolOk<any>(autoCourseFr).requestId,
  );
  assert.equal(autoCourseFrReq?.language.explanationLanguage, "fr");

  const bsCourseFr = await handlersFr.learnharness_open_session({
    sourceType: "curriculum",
    goal: "Course language wins",
    courseId: "cs101",
    topicId: "t1",
    focusApp: false,
  });
  const bsCourseFrReq = f.bridge.getRequest(
    expectToolOk<any>(bsCourseFr).requestId,
  );
  assert.equal(bsCourseFrReq?.language.explanationLanguage, "bs");
});

test("learnharness_open_session supports codebase context and focusApp launcher", async (t) => {
  const f = createFixture(t);
  const launchCalls: string[] = [];
  const handlers = f.createHandlers(
    {},
    {
      launchApp: (exePath) => {
        launchCalls.push(exePath);
        return { launched: true, note: "test launch spy" };
      },
    },
  );

  const result = await handlers.learnharness_open_session({
    sourceType: "codebase",
    mode: "practice",
    goal: "Trace how MCP requests are queued",
    projectContext: {
      projectName: "T3 LearnHarness",
      projectRoot: "/workspace/t3-learnharness",
      repoSummary: "TypeScript monorepo with vault and bridge stores.",
      focusQuestion: "How does BridgeStore persist pending requests?",
      keyFiles: [
        {
          path: "packages/core/src/bridge-store.ts",
          role: "persistence",
          lines: "100-180",
        },
      ],
      architectureNotes: "Core package shared by the MCP server.",
      relatedConcepts: ["MCP", "JSON-RPC"],
    },
  });
  assertNoError(result);
  const data = expectToolOk<any>(result);
  assert.equal(data.mode, "practice");
  assert.equal(data.launchNote, "test launch spy");
  assert.deepEqual(launchCalls, [f.exePath]);
  assert.equal(data.title, "T3 LearnHarness: How does BridgeStore persist pending requests?");

  const persisted = f.bridge.getRequest(data.requestId);
  assert.ok(persisted);
  assert.deepEqual(persisted.projectContext, {
    projectName: "T3 LearnHarness",
    projectRoot: "/workspace/t3-learnharness",
    repoSummary: "TypeScript monorepo with vault and bridge stores.",
    focusQuestion: "How does BridgeStore persist pending requests?",
    keyFiles: [
      {
        path: "packages/core/src/bridge-store.ts",
        role: "persistence",
        lines: "100-180",
      },
    ],
    architectureNotes: "Core package shared by the MCP server.",
    relatedConcepts: ["MCP", "JSON-RPC"],
  });
  assert.equal(persisted.goal, "Trace how MCP requests are queued");
  assert.ok(persisted.openingPrompt.includes("Project: T3 LearnHarness"));
  assert.ok(persisted.openingPrompt.includes("Focus question:"));
  assert.ok(persisted.openingPrompt.includes("Repo summary:"));
  assert.ok(persisted.openingPrompt.includes("Key files:"));
  assert.ok(persisted.openingPrompt.includes("Architecture notes:"));
  assert.ok(persisted.openingPrompt.includes("Related concepts: MCP, JSON-RPC"));

  // With no launcher override and a missing executable, the request still
  // succeeds and reports the best-effort launch note.
  const realLauncherHandlers = f.createHandlers();
  const missingExe = await realLauncherHandlers.learnharness_open_session({
    sourceType: "adhoc",
    goal: "Missing exe is non-fatal",
  });
  assertNoError(missingExe);
  const missingExeData = expectToolOk<any>(missingExe);
  assert.match(missingExeData.launchNote, /not found/i);
  assert.equal(missingExeData.status, "pending");
});

test("learnharness_open_session reports validation and resolution errors", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const missingCourse = await handlers.learnharness_open_session({
    sourceType: "curriculum",
    goal: "Missing course",
    courseId: "nope",
    focusApp: false,
  });
  assert.match(readToolError(missingCourse), /Course not found: nope/);

  const missingTopic = await handlers.learnharness_open_session({
    sourceType: "curriculum",
    goal: "Missing topic",
    courseId: "cs101",
    topicId: "missing-topic",
    focusApp: false,
  });
  assert.match(
    readToolError(missingTopic),
    /Topic "missing-topic" not found in syllabus for course "cs101"/,
  );

  const badSlug = await handlers.learnharness_open_session({
    sourceType: "curriculum",
    goal: "Bad slug",
    courseId: "../evil",
    focusApp: false,
  });
  assert.match(readToolError(badSlug), /Invalid course slug/);

  const missingGoal = await handlers.learnharness_open_session({
    sourceType: "adhoc",
    focusApp: false,
  });
  assert.match(readToolError(missingGoal), /Invalid input:.*goal/);
});

test("queue list and cancel tools filter and gate pending requests", async (t) => {
  const f = createFixture(t);
  const handlers: ToolHandlers = f.createHandlers();
  const bridge = f.bridge;

  bridge.createRequest({
    id: "req_pending_cs101",
    status: "pending",
    sourceType: "curriculum",
    mode: "teach",
    title: "Pending cs101",
    goal: "g",
    openingPrompt: "p",
    courseId: "cs101",
  });
  bridge.createRequest({
    id: "req_started",
    status: "started",
    sourceType: "codebase",
    mode: "practice",
    title: "Started codebase",
    goal: "g",
    openingPrompt: "p",
    courseId: "cs202",
  });
  bridge.createRequest({
    id: "req_pending_code",
    status: "pending",
    sourceType: "codebase",
    mode: "practice",
    title: "Pending codebase",
    goal: "g",
    openingPrompt: "p",
  });

  const all = expectToolOk<any>(await handlers.learnharness_queue_list({}));
  assert.equal(all.count, 3);
  assert.deepEqual(
    new Set(all.requests.map((request: any) => request.id)),
    new Set(["req_pending_cs101", "req_started", "req_pending_code"]),
  );

  const pending = expectToolOk<any>(
    await handlers.learnharness_queue_list({ status: "pending" }),
  );
  assert.equal(pending.count, 2);
  assert.ok(pending.requests.every((request: any) => request.status === "pending"));

  const pendingCode = expectToolOk<any>(
    await handlers.learnharness_queue_list({
      status: "pending",
      sourceType: "codebase",
    }),
  );
  assert.deepEqual(
    pendingCode.requests.map((request: any) => request.id),
    ["req_pending_code"],
  );

  const byCourse = expectToolOk<any>(
    await handlers.learnharness_queue_list({ courseId: "cs101" }),
  );
  assert.deepEqual(
    byCourse.requests.map((request: any) => request.id),
    ["req_pending_cs101"],
  );

  const byMode = expectToolOk<any>(
    await handlers.learnharness_queue_list({ mode: "practice" }),
  );
  assert.equal(byMode.count, 2);

  const cancelled = await handlers.learnharness_queue_cancel({
    requestId: "req_pending_cs101",
  });
  assertNoError(cancelled);
  const cancelledData = expectToolOk<any>(cancelled);
  assert.equal(cancelledData.cancelled, true);
  assert.equal(cancelledData.status, "cancelled");
  assert.equal(f.bridge.getRequest("req_pending_cs101")?.status, "cancelled");

  const cancelAgain = await handlers.learnharness_queue_cancel({
    requestId: "req_pending_cs101",
  });
  assert.match(readToolError(cancelAgain), /status is "cancelled"/);

  const cancelStarted = await handlers.learnharness_queue_cancel({
    requestId: "req_started",
  });
  assert.match(readToolError(cancelStarted), /status is "started"/);

  const cancelMissing = await handlers.learnharness_queue_cancel({
    requestId: "req_missing",
  });
  assert.match(readToolError(cancelMissing), /Session request not found/);

  const cancelInvalid = await handlers.learnharness_queue_cancel({
    requestId: "../escape",
  });
  assert.match(readToolError(cancelInvalid), /Invalid session request id/);
});

test("learnharness_list_sessions filters by course, compaction risk, and limit", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const all = expectToolOk<any>(await handlers.learnharness_list_sessions({}));
  assert.equal(all.total, 3);
  assert.equal(all.count, 3);
  assert.deepEqual(
    all.sessions.map((session: any) => session.id),
    ["chat_a", "chat_big", "chat_other"],
  );
  const chatA = all.sessions.find((session: any) => session.id === "chat_a");
  assert.equal(chatA.link.courseId, "cs101");
  assert.equal(chatA.link.outcomes.length, 1);
  const chatBig = all.sessions.find((session: any) => session.id === "chat_big");
  assert.equal(chatBig.compactionRisk, true);
  assert.ok(chatBig.compactionReasons.some((reason: string) => reason.includes("messageCount 121")));

  const cs101 = expectToolOk<any>(
    await handlers.learnharness_list_sessions({ courseId: "cs101" }),
  );
  assert.equal(cs101.total, 1);
  assert.deepEqual(cs101.sessions.map((session: any) => session.id), ["chat_a"]);

  const cs202 = expectToolOk<any>(
    await handlers.learnharness_list_sessions({ courseId: "cs202" }),
  );
  assert.deepEqual(cs202.sessions.map((session: any) => session.id), ["chat_big"]);

  const missingCourse = expectToolOk<any>(
    await handlers.learnharness_list_sessions({ courseId: "missing" }),
  );
  assert.equal(missingCourse.total, 0);
  assert.deepEqual(missingCourse.sessions, []);

  const riskOnly = expectToolOk<any>(
    await handlers.learnharness_list_sessions({ compactionRiskOnly: true }),
  );
  assert.equal(riskOnly.total, 1);
  assert.deepEqual(riskOnly.sessions.map((session: any) => session.id), ["chat_big"]);

  const limited = expectToolOk<any>(
    await handlers.learnharness_list_sessions({ limit: 1 }),
  );
  assert.equal(limited.total, 3);
  assert.equal(limited.count, 1);
  assert.deepEqual(limited.sessions.map((session: any) => session.id), ["chat_a"]);
});

test("learnharness_get_session_digest adds attributed graph nodes and outcomes", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const result = await handlers.learnharness_get_session_digest({
    chatId: "chat_a",
  });
  assertNoError(result);
  const data = expectToolOk<any>(result);
  assert.equal(data.chatId, "chat_a");
  assert.equal(data.title, "Recursion tutoring");
  assert.equal(data.messageCount, 4);
  assert.equal(data.openingGoal, "Help me understand recursion basics");
  assert.deepEqual(data.toolsCalled, ["t3_search_materials"]);
  assert.ok(data.questionsPosed.length > 0);
  assert.ok(
    data.learnerStruggles.some((struggle: string) =>
      struggle.includes("don't understand"),
    ),
  );
  assert.ok(data.latestAssistantSummary.includes("call stack"));
  assert.equal(data.outcomes.length, 1);
  assert.equal(data.outcomes[0].summary, "Covered base case and recurrence.");
  assert.deepEqual(
    data.graphNodes.map((node: any) => node.id),
    ["n1", "n2"],
  );
  assert.equal(data.graphNodes[0].courseIds[0], "cs101");
  assert.deepEqual(data.graphChains.map((chain: any) => chain.id), ["c1"]);
  assert.equal(data.link.chatId, "chat_a");

  const truncated = await handlers.learnharness_get_session_digest({
    chatId: "chat_a",
    maxChars: 400,
  });
  assertNoError(truncated);
  const truncatedData = expectToolOk<any>(truncated);
  assert.equal(truncatedData.truncated, true);

  const missing = await handlers.learnharness_get_session_digest({
    chatId: "chat_missing",
  });
  assert.match(readToolError(missing), /LearnHarness chat not found/);
});

test("learnharness_query_graph filters and attributes graph nodes", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const courseGraph = expectToolOk<any>(
    await handlers.learnharness_query_graph({ courseId: "cs101" }),
  );
  assert.deepEqual(
    courseGraph.nodes.map((node: any) => node.id),
    ["n1", "n2"],
  );
  assert.equal(courseGraph.totalMatched, 2);
  assert.deepEqual(
    courseGraph.chains.map((chain: any) => chain.id),
    ["c1"],
  );
  assert.deepEqual(courseGraph.nodes[0].courseIds, ["cs101"]);
  assert.deepEqual(courseGraph.nodes[0].chatIds, ["chat_a"]);

  const otherCourse = expectToolOk<any>(
    await handlers.learnharness_query_graph({ courseId: "cs202" }),
  );
  assert.deepEqual(otherCourse.nodes.map((node: any) => node.id), ["n3"]);
  assert.equal(otherCourse.totalMatched, 1);
  assert.deepEqual(otherCourse.chains, []);

  const queryResult = expectToolOk<any>(
    await handlers.learnharness_query_graph({ query: "memoization" }),
  );
  assert.deepEqual(queryResult.nodes.map((node: any) => node.id), ["n2"]);
  assert.equal(queryResult.totalMatched, 1);

  const byChat = expectToolOk<any>(
    await handlers.learnharness_query_graph({ chatId: "chat_big" }),
  );
  assert.deepEqual(byChat.nodes.map((node: any) => node.id), ["n3"]);

  const byTopic = expectToolOk<any>(
    await handlers.learnharness_query_graph({ topicId: "t1" }),
  );
  assert.equal(byTopic.totalMatched, 2);

  const limited = expectToolOk<any>(
    await handlers.learnharness_query_graph({ courseId: "cs101", limit: 1 }),
  );
  assert.equal(limited.totalMatched, 2);
  assert.equal(limited.nodes.length, 1);
  assert.deepEqual(limited.chains, []);

  const none = expectToolOk<any>(
    await handlers.learnharness_query_graph({ chatId: "unknown-chat" }),
  );
  assert.equal(none.totalMatched, 0);
  assert.deepEqual(none.nodes, []);
});

test("curriculum_overview aggregates mastery, graph, deadlines, risk, queue, and recommendations", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();
  f.bridge.createRequest({
    id: "req_overview_pending",
    status: "pending",
    sourceType: "adhoc",
    mode: "teach",
    title: "Pending overview request",
    goal: "g",
    openingPrompt: "p",
  });

  const result = await handlers.curriculum_overview({ withinDays: 10 });
  assertNoError(result);
  const data = expectToolOk<any>(result);

  assert.equal(data.generatedAt, f.now.toISOString());
  assert.equal(data.withinDays, 10);
  assert.equal(data.courses.length, 2);

  const cs101 = data.courses.find((course: any) => course.id === "cs101");
  assert.ok(cs101);
  assert.deepEqual(cs101.mastery, {
    total: 5,
    not_started: 1,
    in_progress: 1,
    needs_practice: 2,
    mastered: 1,
  });
  assert.equal(cs101.graphNodeCount, 2);
  assert.equal(cs101.materialsIndexed, 0);
  assert.deepEqual(cs101.recommendedTopicIds, ["g1", "t1"]);
  assert.equal(cs101.recommendations.length, 2);

  const cs202 = data.courses.find((course: any) => course.id === "cs202");
  assert.ok(cs202);
  assert.deepEqual(cs202.mastery, {
    total: 1,
    not_started: 1,
    in_progress: 0,
    needs_practice: 0,
    mastered: 0,
  });
  assert.equal(cs202.graphNodeCount, 1);
  assert.deepEqual(cs202.recommendedTopicIds, ["ds1"]);

  assert.deepEqual(
    data.upcomingDeadlines.map((deadline: any) => deadline.id),
    ["hw1", "midterm"],
  );
  assert.ok(data.upcomingDeadlines.every((deadline: any) => deadline.daysUntil <= 10));

  assert.equal(data.recommendations.length, 3);
  const graphRec = data.recommendations.find(
    (recommendation: any) => recommendation.topicId === "g1",
  );
  assert.ok(graphRec);
  assert.equal(graphRec.courseId, "cs101");
  assert.equal(graphRec.courseTitle, "Intro to CS");
  assert.equal(graphRec.courseCode, "CS101");
  assert.equal(graphRec.status, "needs_practice");
  assert.equal(graphRec.mode, "practice");
  assert.equal(graphRec.priority, "high");
  assert.equal(graphRec.estimatedMinutes, 90);
  assert.equal(graphRec.examWeight, 3);
  assert.equal(typeof graphRec.reason, "string");

  const recursionRec = data.recommendations.find(
    (recommendation: any) => recommendation.topicId === "t1",
  );
  assert.equal(recursionRec.mode, "teach");
  assert.equal(recursionRec.priority, "normal");
  assert.equal(recursionRec.estimatedMinutes, 45);

  const dsRec = data.recommendations.find(
    (recommendation: any) => recommendation.topicId === "ds1",
  );
  assert.equal(dsRec.courseId, "cs202");
  assert.equal(dsRec.mode, "teach");
  assert.equal(dsRec.estimatedMinutes, 25);

  assert.equal(data.compactionRiskChats.length, 1);
  assert.equal(data.compactionRiskChats[0].chatId, "chat_big");
  assert.equal(data.compactionRiskChats[0].courseId, "cs202");
  assert.equal(data.compactionRiskChats[0].topicId, "ds1");
  assert.ok(
    data.compactionRiskChats[0].compactionReasons.some((reason: string) =>
      reason.includes("messageCount 121"),
    ),
  );
  assert.equal(data.pendingQueueCount, 1);
  assert.deepEqual(data.totals, {
    courses: 2,
    topics: 6,
    mastered: 1,
    graphNodesAcrossCourses: 3,
    compactionRiskChats: 1,
    pendingQueue: 1,
  });

  const noWindow = expectToolOk<any>(await handlers.curriculum_overview({}));
  assert.equal(noWindow.withinDays, null);
  assert.deepEqual(
    noWindow.upcomingDeadlines.map((deadline: any) => deadline.id),
    ["hw1", "midterm", "final"],
  );
});

test("curriculum_get_course returns course, syllabus, index summary, sessions, and graph count", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const result = await handlers.curriculum_get_course({ courseId: "cs101" });
  assertNoError(result);
  const data = expectToolOk<any>(result);
  assert.equal(data.course.id, "cs101");
  assert.equal(data.course.title, "Intro to CS");
  assert.equal(data.syllabus.units.length, 2);
  assert.equal(data.unitCount, 2);
  assert.equal(data.topicCount, 5);
  assert.equal(data.materialsIndexSummary.exists, false);
  assert.equal(data.materialsIndexSummary.entryCount, 0);
  assert.equal(data.materialsIndexSummary.pdfCount, 0);
  assert.deepEqual(data.materialsIndexSummary.roots, []);
  assert.equal(data.materialsIndexSummary.lastGeneratedAt, null);
  assert.equal(data.linkedSessions.length, 1);
  assert.equal(data.linkedSessions[0].chatId, "chat_a");
  assert.equal(data.linkedSessions[0].outcomes.length, 1);
  assert.equal(data.graphNodeCount, 2);

  const cs202 = expectToolOk<any>(
    await handlers.curriculum_get_course({ courseId: "cs202" }),
  );
  assert.equal(cs202.course.id, "cs202");
  assert.equal(cs202.graphNodeCount, 1);
  assert.equal(cs202.linkedSessions[0].chatId, "chat_big");

  assert.match(
    readToolError(await handlers.curriculum_get_course({ courseId: "missing" })),
    /Course not found: missing/,
  );
  assert.match(
    readToolError(await handlers.curriculum_get_course({ courseId: "../evil" })),
    /Invalid course slug/,
  );
});

test("curriculum_upsert_course validates slugs, pins terminology, and merges updates", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  assert.match(
    readToolError(
      await handlers.curriculum_upsert_course({
        courseId: "../evil",
        title: "Evil",
      }),
    ),
    /Invalid course slug/,
  );
  assert.match(
    readToolError(
      await handlers.curriculum_upsert_course({
        courseId: "UPPER",
        title: "Upper",
      }),
    ),
    /Invalid course slug/,
  );
  assert.match(
    readToolError(
      await handlers.curriculum_upsert_course({ courseId: "cs505" }),
    ),
    /title is required/,
  );

  const created = await handlers.curriculum_upsert_course({
    courseId: "cs303",
    code: "CS303",
    title: "Algorithms",
    term: "Fall 2025",
    language: {
      explanationLanguage: "hr",
      terminologyLanguage: "de",
      notes: "Croatian explanations",
    },
    examStyle: "Oral exam",
    materialRoots: ["materials"],
    deadlines: [
      {
        id: "quiz1",
        title: "Quiz 1",
        date: "2025-04-01",
        kind: "quiz",
      },
    ],
    syllabus: {
      units: [
        {
          id: "u1",
          title: "Unit 1",
          topics: [
            {
              id: "a1",
              title: "Sorting",
              status: "in_progress",
              examWeight: 4,
              estimatedMinutes: 30,
            },
          ],
        },
      ],
    },
  });
  assertNoError(created);
  const createdData = expectToolOk<any>(created);
  assert.equal(createdData.created, true);
  assert.equal(createdData.courseId, "cs303");
  assert.equal(createdData.syllabusSaved, true);
  assert.deepEqual(createdData.course.language, {
    explanationLanguage: "hr",
    terminologyLanguage: "en",
    notes: "Croatian explanations",
  });
  assert.equal(createdData.course.examStyle, "Oral exam");
  assert.deepEqual(createdData.course.materialRoots, ["materials"]);
  assert.equal(createdData.course.deadlines[0].id, "quiz1");
  assert.equal(createdData.course.deadlines[0].kind, "quiz");
  assert.equal(createdData.syllabus.units[0].topics[0].id, "a1");
  assert.equal(createdData.syllabus.units[0].topics[0].status, "in_progress");
  assert.deepEqual(createdData.syllabus.units[0].topics[0].prerequisites, []);
  assert.equal(
    fs.existsSync(path.join(f.vaultDir, "courses", "cs303", "course.yaml")),
    true,
  );
  assert.equal(
    fs.existsSync(path.join(f.vaultDir, "courses", "cs303", "syllabus.yaml")),
    true,
  );

  const updated = await handlers.curriculum_upsert_course({
    courseId: "cs303",
    title: "Algorithms II",
    notes: "Updated notes",
  });
  assertNoError(updated);
  const updatedData = expectToolOk<any>(updated);
  assert.equal(updatedData.created, false);
  assert.equal(updatedData.syllabusSaved, false);
  assert.equal(updatedData.course.title, "Algorithms II");
  assert.equal(updatedData.course.notes, "Updated notes");
  assert.deepEqual(updatedData.course.language, {
    explanationLanguage: "hr",
    terminologyLanguage: "en",
    notes: "Croatian explanations",
  });
  assert.equal(updatedData.course.examStyle, "Oral exam");
  assert.deepEqual(updatedData.course.materialRoots, ["materials"]);
  assert.equal(updatedData.course.deadlines[0].id, "quiz1");
  assert.equal(updatedData.syllabus.units.length, 1);

  const aliasCreated = await handlers.curriculum_upsert_course({
    id: "cs404",
    title: "Alias Course",
  });
  assertNoError(aliasCreated);
  const aliasData = expectToolOk<any>(aliasCreated);
  assert.equal(aliasData.courseId, "cs404");
  assert.equal(aliasData.created, true);
});

test("curriculum_update_topic updates fields and validates target", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const result = await handlers.curriculum_update_topic({
    courseId: "cs101",
    topicId: "t1",
    status: "mastered",
    notes: "Solid after practice",
    objectives: ["Explain base case", "Trace recursion"],
    materialRefs: [
      { path: "recursion-notes.md", pages: "1-3", kind: "notes" },
    ],
    targetDepth: "exam_ready",
    examWeight: 7,
    estimatedMinutes: 60,
    linkedChatIds: ["chat_a", "chat_new"],
  });
  assertNoError(result);
  const data = expectToolOk<any>(result);
  assert.deepEqual(
    [...data.updatedFields].sort(),
    [
      "estimatedMinutes",
      "examWeight",
      "linkedChatIds",
      "materialRefs",
      "notes",
      "objectives",
      "status",
      "targetDepth",
    ],
  );
  assert.equal(data.topic.id, "t1");
  assert.equal(data.topic.status, "mastered");
  assert.equal(data.topic.notes, "Solid after practice");
  assert.deepEqual(data.topic.objectives, [
    "Explain base case",
    "Trace recursion",
  ]);
  assert.deepEqual(data.topic.materialRefs, [
    { path: "recursion-notes.md", pages: "1-3", kind: "notes" },
  ]);
  assert.equal(data.topic.targetDepth, "exam_ready");
  assert.equal(data.topic.examWeight, 7);
  assert.equal(data.topic.estimatedMinutes, 60);
  assert.deepEqual(data.topic.linkedChatIds, ["chat_a", "chat_new"]);

  const persisted = f.vault.getSyllabus("cs101")?.units[0].topics[0];
  assert.equal(persisted?.status, "mastered");
  assert.equal(persisted?.notes, "Solid after practice");
  assert.equal(persisted?.estimatedMinutes, 60);

  assert.match(
    readToolError(
      await handlers.curriculum_update_topic({
        courseId: "cs101",
        topicId: "t1",
      }),
    ),
    /Provide at least one topic field/,
  );
  assert.match(
    readToolError(
      await handlers.curriculum_update_topic({
        courseId: "cs101",
        topicId: "missing",
        status: "mastered",
      }),
    ),
    /not found/,
  );
  assert.match(
    readToolError(
      await handlers.curriculum_update_topic({
        courseId: "cs999",
        topicId: "t1",
        status: "mastered",
      }),
    ),
    /Syllabus not found/,
  );
});

test("curriculum_index_materials indexes roots, saves the index, and returns stats", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const result = await handlers.curriculum_index_materials({
    courseId: "cs101",
  });
  assertNoError(result);
  const data = expectToolOk<any>(result);
  assert.equal(data.courseId, "cs101");
  assert.equal(data.filesIndexed, 4);
  assert.equal(data.entryCount, 4);
  assert.equal(data.pdfCount, 1);
  assert.deepEqual(data.countsByKind, {
    notes: 1,
    slides: 1,
    exam: 1,
    pdf: 1,
  });
  assert.equal(data.warningCount, data.warnings.length);
  assert.equal(data.generatedAt, f.now.toISOString());
  assert.deepEqual(data.roots, [path.resolve(f.materialsDir)]);

  const indexPath = path.join(
    f.vaultDir,
    "courses",
    "cs101",
    "materials-index.json",
  );
  assert.equal(fs.existsSync(indexPath), true);
  const parsedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  assert.equal(parsedIndex.entries.length, 4);

  const course = expectToolOk<any>(
    await handlers.curriculum_get_course({ courseId: "cs101" }),
  );
  assert.equal(course.materialsIndexSummary.exists, true);
  assert.equal(course.materialsIndexSummary.entryCount, 4);
  assert.equal(course.materialsIndexSummary.pdfCount, 1);
  assert.deepEqual(course.materialsIndexSummary.roots, [
    path.resolve(f.materialsDir),
  ]);
  assert.equal(course.materialsIndexSummary.lastGeneratedAt, f.now.toISOString());
  assert.deepEqual(course.materialsIndexSummary.countsByKind, {
    notes: 1,
    slides: 1,
    exam: 1,
    pdf: 1,
  });

  // Explicit roots override replaces the course's configured materialRoots.
  const extraDir = path.join(f.rootDir, "extra-materials");
  writeFile(
    path.join(extraDir, "extra-notes.md"),
    "# Extra Notes\n\nLinear search scans elements in order.\n",
  );
  const overridden = await handlers.curriculum_index_materials({
    courseId: "cs101",
    roots: [extraDir],
  });
  assertNoError(overridden);
  const overriddenData = expectToolOk<any>(overridden);
  assert.equal(overriddenData.filesIndexed, 1);
  assert.equal(overriddenData.pdfCount, 0);
  assert.deepEqual(overriddenData.countsByKind, { notes: 1 });
  assert.deepEqual(overriddenData.roots, [path.resolve(extraDir)]);

  assert.match(
    readToolError(
      await handlers.curriculum_index_materials({ courseId: "missing" }),
    ),
    /Course not found: missing/,
  );
});

test("curriculum_search_materials searches one or all courses with kind and limit filters", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const beforeIndex = expectToolOk<any>(
    await handlers.curriculum_search_materials({ query: "memoization" }),
  );
  assert.equal(beforeIndex.count, 0);
  assert.deepEqual(beforeIndex.results, []);
  assert.deepEqual(beforeIndex.searchedCourseIds, ["cs101", "cs202"]);
  assert.equal(beforeIndex.skippedCourses.length, 2);

  const indexed = await handlers.curriculum_index_materials({
    courseId: "cs101",
  });
  assertNoError(indexed);

  const allCourses = expectToolOk<any>(
    await handlers.curriculum_search_materials({ query: "memoization" }),
  );
  assert.ok(allCourses.results.length >= 1);
  assert.ok(
    allCourses.results.some((match: any) =>
      match.path.endsWith("recursion-notes.md"),
    ),
  );
  assert.ok(
    allCourses.results.every(
      (match: any) => match.courseId === "cs101" && match.courseTitle === "Intro to CS",
    ),
  );
  assert.deepEqual(
    allCourses.skippedCourses.map((course: any) => course.courseId),
    ["cs202"],
  );
  assert.ok(
    allCourses.results[0].matches.length >= 1 &&
      typeof allCourses.results[0].matches[0].snippet === "string",
  );

  const examOnly = expectToolOk<any>(
    await handlers.curriculum_search_materials({
      query: "recursion",
      courseId: "cs101",
      kind: "exam",
    }),
  );
  assert.equal(examOnly.count, 1);
  assert.equal(examOnly.results.length, 1);
  assert.equal(examOnly.results[0].kind, "exam");
  assert.ok(examOnly.results[0].path.endsWith("exam-review.txt"));
  assert.ok(examOnly.results[0].matches.length >= 1);

  const limited = expectToolOk<any>(
    await handlers.curriculum_search_materials({
      query: "memoization",
      limit: 1,
    }),
  );
  assert.equal(limited.count, 1);
  assert.equal(limited.results.length, 1);
  assert.ok(limited.totalMatches >= 1);

  const noIndexCourse = expectToolOk<any>(
    await handlers.curriculum_search_materials({
      query: "memoization",
      courseId: "cs202",
    }),
  );
  assert.equal(noIndexCourse.count, 0);
  assert.deepEqual(noIndexCourse.searchedCourseIds, ["cs202"]);
  assert.deepEqual(
    noIndexCourse.skippedCourses.map((course: any) => course.courseId),
    ["cs202"],
  );

  assert.match(
    readToolError(
      await handlers.curriculum_search_materials({
        query: "memoization",
        courseId: "missing",
      }),
    ),
    /Course not found: missing/,
  );
});

test("curriculum_config reads, saves, pins terminology to en, rejects learnHarnessExePath writes, and re-resolves", async (t) => {
  const f = createFixture(t);
  const handlers = createToolHandlers({}, f.options);

  const initial = await handlers.curriculum_config({});
  assertNoError(initial);
  const initialData = expectToolOk<any>(initial);
  assert.equal(initialData.configFilePath, f.configPath);
  assert.equal(initialData.updated, false);
  assert.equal(initialData.config.terminologyLanguage, "en");
  assert.equal(typeof initialData.config.learnHarnessExePath, "string");
  assert.equal(fs.existsSync(f.configPath), false);

  // Attempting to modify learnHarnessExePath via MCP must be rejected.
  const rejectedExe = await handlers.curriculum_config({
    learnHarnessExePath: path.join(f.rootDir, "apps", "LearnHarness.exe"),
  });
  assert.match(
    readToolError(rejectedExe),
    /learnHarnessExePath cannot be modified via MCP/i,
  );
  assert.equal(fs.existsSync(f.configPath), false);

  const newVaultDir = path.join(f.rootDir, "custom-vault");
  const newDataDir = path.join(f.rootDir, "custom-lh-data");
  const savedResult = await handlers.curriculum_config({
    vaultDir: newVaultDir,
    learnHarnessDataDir: newDataDir,
    defaultExplanationLanguage: "bs",
    terminologyLanguage: "de",
  });
  assertNoError(savedResult);
  const savedData = expectToolOk<any>(savedResult);
  assert.equal(savedData.updated, true);
  assert.equal(savedData.configFilePath, f.configPath);
  assert.equal(savedData.config.vaultDir, newVaultDir);
  assert.equal(savedData.config.learnHarnessDataDir, newDataDir);
  assert.equal(typeof savedData.config.learnHarnessExePath, "string");
  assert.equal(savedData.config.defaultExplanationLanguage, "bs");
  assert.equal(savedData.config.terminologyLanguage, "en");
  assert.equal(savedData.saved.terminologyLanguage, "en");

  assert.equal(fs.existsSync(f.configPath), true);
  const rawConfig = JSON.parse(fs.readFileSync(f.configPath, "utf8"));
  assert.equal(rawConfig.vaultDir, newVaultDir);
  assert.equal(rawConfig.learnHarnessDataDir, newDataDir);
  assert.equal(rawConfig.learnHarnessExePath, undefined);
  assert.equal(rawConfig.defaultExplanationLanguage, "bs");
  assert.equal(rawConfig.terminologyLanguage, "en");

  // A fresh server resolves the saved values from the config file.
  const freshHandlers = createToolHandlers({}, f.options);
  const reRead = expectToolOk<any>(
    await freshHandlers.curriculum_config({}),
  );
  assert.equal(reRead.updated, false);
  assert.equal(reRead.config.vaultDir, newVaultDir);
  assert.equal(reRead.config.learnHarnessDataDir, newDataDir);
  assert.equal(reRead.config.defaultExplanationLanguage, "bs");
  assert.equal(reRead.config.terminologyLanguage, "en");

  // Even if the file contains a non-English terminology language, the
  // resolved/returned config pins it to "en".
  rawConfig.terminologyLanguage = "de";
  fs.writeFileSync(f.configPath, JSON.stringify(rawConfig, null, 2), "utf8");
  const pinned = expectToolOk<any>(await freshHandlers.curriculum_config({}));
  assert.equal(pinned.config.terminologyLanguage, "en");
  assert.equal(pinned.updated, false);

  const rewritten = expectToolOk<any>(
    await freshHandlers.curriculum_config({
      defaultExplanationLanguage: "en",
    }),
  );
  assert.equal(rewritten.updated, true);
  assert.equal(rewritten.config.terminologyLanguage, "en");
  const rewrittenRaw = JSON.parse(fs.readFileSync(f.configPath, "utf8"));
  assert.equal(rewrittenRaw.terminologyLanguage, "en");
});

test("security: MCP tools reject filesystem roots in projectRoot, materialRoots, index roots, and config", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();
  const fsRoot = path.parse(f.rootDir).root;

  const openAtRoot = await handlers.learnharness_open_session({
    sourceType: "codebase",
    goal: "Should reject root",
    projectContext: {
      projectName: "Root",
      projectRoot: fsRoot,
      repoSummary: "Root",
      focusQuestion: "Root?",
      keyFiles: [],
    },
    focusApp: false,
  });
  assert.match(readToolError(openAtRoot), /filesystem root/i);

  const upsertAtRoot = await handlers.curriculum_upsert_course({
    courseId: "sec101",
    title: "Security",
    materialRoots: [fsRoot],
  });
  assert.match(readToolError(upsertAtRoot), /filesystem root/i);

  const upsertPosixRoot = await handlers.curriculum_upsert_course({
    courseId: "sec102",
    title: "Security",
    materialRoots: ["/"],
  });
  assert.match(readToolError(upsertPosixRoot), /filesystem root/i);

  const indexAtRoot = await handlers.curriculum_index_materials({
    courseId: "cs101",
    roots: [fsRoot],
  });
  assert.match(readToolError(indexAtRoot), /filesystem root/i);

  const configAtRoot = await handlers.curriculum_config({
    vaultDir: fsRoot,
  });
  assert.match(readToolError(configAtRoot), /filesystem root/i);
});

test("regression: pdfCount counts exam/slides PDFs and open_session rejects orphan topicId or relative projectRoot", async (t) => {
  const f = createFixture(t);
  const handlers = f.createHandlers();

  const orphanTopic = await handlers.learnharness_open_session({
    sourceType: "curriculum",
    goal: "Missing courseId",
    topicId: "t1",
    focusApp: false,
  });
  assert.match(readToolError(orphanTopic), /topicId requires courseId/);

  const relativeRoot = await handlers.learnharness_open_session({
    sourceType: "codebase",
    goal: "Inspect relative repo",
    projectContext: {
      projectName: "Demo",
      projectRoot: "relative/repo",
      repoSummary: "Demo",
      focusQuestion: "How does it work?",
      keyFiles: [],
    },
    focusApp: false,
  });
  assert.match(
    readToolError(relativeRoot),
    /projectContext\.projectRoot must be an absolute path/,
  );

  // Add an exam PDF and a slides PDF to verify pdfCount counts all PDFs regardless of classification.
  const { createMinimalPdf } = await import("./test-helpers.js");
  writeFile(
    path.join(f.materialsDir, "midterm-exam-2025.pdf"),
    createMinimalPdf("Midterm exam question"),
  );
  writeFile(
    path.join(f.materialsDir, "lecture-02-slides.pdf"),
    createMinimalPdf("Lecture 2 slides"),
  );

  const indexed = expectToolOk<any>(
    await handlers.curriculum_index_materials({ courseId: "cs101" }),
  );
  assert.equal(indexed.filesIndexed, 6);
  assert.equal(indexed.pdfCount, 3);

  const course = expectToolOk<any>(
    await handlers.curriculum_get_course({ courseId: "cs101" }),
  );
  assert.equal(course.materialsIndexSummary.pdfCount, 3);
});
