import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import {
  MAX_CHAT_FILE_BYTES,
  MAX_GRAPH_FILE_BYTES,
  getSessionDigest,
  listLearnHarnessChats,
  parseChatMessages,
  queryGraph,
  readGraph,
} from "../src/learnharness-reader.js";
import type { SessionsMap } from "../src/schemas.js";
import { createTempDir, writeFile } from "./test-helpers.js";

function writeChat(
  dataDir: string,
  fileName: string,
  raw: Record<string, unknown>,
): string {
  const filePath = path.join(dataDir, "chats", fileName);
  writeFile(filePath, JSON.stringify(raw));
  return filePath;
}

function makeSessionsMap(): SessionsMap {
  return {
    version: 1,
    links: {
      chat_small: {
        chatId: "chat_small",
        sourceType: "adhoc",
        mode: "teach",
        title: "Small chat link",
        linkedAt: "2025-01-04T00:00:00.000Z",
        outcomes: [],
        savedNotes: [],
      },
      chat_curriculum: {
        chatId: "chat_curriculum",
        requestId: "req-1",
        sourceType: "codebase",
        mode: "teach",
        title: "Recursion tutoring",
        projectName: "algo-lab",
        projectRoot: "/workspace/algo-lab",
        linkedAt: "2025-01-01T00:00:00.000Z",
        outcomes: [],
        savedNotes: [],
      },
      chat_formats: {
        chatId: "chat_formats",
        sourceType: "codebase",
        mode: "practice",
        title: "Formats",
        projectName: "algo-lab",
        linkedAt: "2025-01-01T00:00:00.000Z",
        outcomes: [],
        savedNotes: [],
      },
      chatA: {
        chatId: "chatA",
        sourceType: "codebase",
        mode: "teach",
        title: "Recursion A",
        projectName: "algo-lab",
        projectRoot: "/workspace/algo-lab",
        linkedAt: "2025-01-01T00:00:00.000Z",
        outcomes: [],
        savedNotes: [],
      },
      chatB: {
        chatId: "chatB",
        sourceType: "codebase",
        mode: "practice",
        title: "Recursion B",
        projectName: "algo-lab",
        projectRoot: "/workspace/algo-lab",
        linkedAt: "2025-01-02T00:00:00.000Z",
        outcomes: [],
        savedNotes: [],
      },
      chatC: {
        chatId: "chatC",
        sourceType: "codebase",
        mode: "teach",
        title: "Graphs",
        projectName: "graph-engine",
        projectRoot: "/workspace/graph-engine",
        linkedAt: "2025-01-03T00:00:00.000Z",
        outcomes: [],
        savedNotes: [],
      },
    },
  };
}

test("listLearnHarnessChats lists chats, links, compaction risk, and skips bad files", (t) => {
  const dataDir = createTempDir(t, "t3lh-lh-list");
  const sessions = makeSessionsMap();

  const smallPath = writeChat(dataDir, "chat_small.json", {
    id: "chat_small",
    title: "Small chat",
    kind: "study",
    createdAt: "2025-01-04T00:00:00.000Z",
    updatedAt: "2025-01-04T12:00:00.000Z",
    messages: [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi" },
    ],
  });
  writeChat(dataDir, "chat_exact120.json", {
    id: "chat_exact120",
    title: "Exactly 120",
    updatedAt: "2025-01-03T12:00:00.000Z",
    messages: Array.from({ length: 120 }, (_, index) => ({
      role: "user",
      content: `message ${index}`,
    })),
  });
  writeChat(dataDir, "chat_many.json", {
    id: "chat_many",
    title: "Too many messages",
    updatedAt: "2025-01-02T12:00:00.000Z",
    messages: Array.from({ length: 121 }, (_, index) => ({
      role: "user",
      content: `message ${index}`,
    })),
  });
  const largePath = writeChat(dataDir, "chat_large.json", {
    id: "chat_large",
    title: "Large file",
    updatedAt: "2025-01-01T12:00:00.000Z",
    messages: [{ role: "user", content: "x".repeat(1_550_000) }],
  });
  writeFile(path.join(dataDir, "chats", "chat_bad.json"), "{ broken json");
  writeFile(
    path.join(dataDir, "chats", "not-a-chat.json"),
    JSON.stringify({ id: "ignored" }),
  );

  const chats = listLearnHarnessChats(dataDir, sessions);
  assert.deepEqual(
    chats.map((chat) => chat.id),
    ["chat_small", "chat_exact120", "chat_many", "chat_large"],
  );

  const small = chats.find((chat) => chat.id === "chat_small");
  assert.ok(small);
  assert.equal(small.title, "Small chat");
  assert.equal(small.kind, "study");
  assert.equal(small.createdAt, "2025-01-04T00:00:00.000Z");
  assert.equal(small.updatedAt, "2025-01-04T12:00:00.000Z");
  assert.equal(small.messageCount, 2);
  assert.equal(small.fileBytes, fs.statSync(smallPath).size);
  assert.equal(small.compactionRisk, false);
  assert.deepEqual(small.compactionReasons, []);
  assert.equal(small.link?.chatId, "chat_small");

  const exact = chats.find((chat) => chat.id === "chat_exact120");
  assert.ok(exact);
  assert.equal(exact.messageCount, 120);
  assert.equal(exact.compactionRisk, false);
  assert.deepEqual(exact.compactionReasons, []);
  assert.equal(exact.link, undefined);

  const many = chats.find((chat) => chat.id === "chat_many");
  assert.ok(many);
  assert.equal(many.messageCount, 121);
  assert.equal(many.compactionRisk, true);
  assert.equal(many.compactionReasons.length, 1);
  assert.match(many.compactionReasons[0], /messageCount 121/);
  assert.ok(many.fileBytes < 1_500_000);

  const large = chats.find((chat) => chat.id === "chat_large");
  assert.ok(large);
  assert.equal(large.messageCount, 1);
  assert.equal(large.compactionRisk, true);
  assert.equal(large.compactionReasons.length, 1);
  assert.match(large.compactionReasons[0], /fileBytes/);
  assert.equal(large.fileBytes, fs.statSync(largePath).size);
  assert.ok(large.fileBytes > 1_500_000);

  assert.deepEqual(listLearnHarnessChats(path.join(dataDir, "missing")), []);
});

test("getSessionDigest extracts goals, tools, questions, answers, struggles, and summary", (t) => {
  const dataDir = createTempDir(t, "t3lh-lh-digest");
  const sessions = makeSessionsMap();
  writeChat(dataDir, "chat_curriculum.json", {
    id: "chat_curriculum",
    title: "Recursion tutoring",
    kind: "study",
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T01:00:00.000Z",
    messages: [
      { role: "user", content: "Help me understand recursion" },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "What is the base case of a recursive function?",
          },
          {
            type: "toolCall",
            name: "search_materials",
            arguments: { query: "recursion" },
          },
        ],
      },
      {
        role: "toolResult",
        toolName: "search_materials",
        content: "Found notes/recursion.md",
      },
      {
        role: "custom",
        customType: "probe-handoff",
        data: { reason: "checkpoint" },
      },
      {
        role: "user",
        content:
          "I'm confused about the call stack; I don't understand how frames unwind.",
      },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Summary: recursion uses a base case and a call stack.",
          },
          {
            type: "toolResult",
            toolName: "search_materials",
            content: "done",
          },
          {
            type: "custom",
            customType: "probe-handoff",
            data: { next: "practice" },
          },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            function: {
              name: "t3_get_session_brief",
              arguments: "{}",
            },
          },
        ],
      },
    ],
  });

  const digest = getSessionDigest(
    dataDir,
    "chat_curriculum",
    sessions,
  );
  assert.ok(digest);
  assert.equal(digest.chatId, "chat_curriculum");
  assert.equal(digest.title, "Recursion tutoring");
  assert.equal(digest.kind, "study");
  assert.equal(digest.createdAt, "2025-01-01T00:00:00.000Z");
  assert.equal(digest.updatedAt, "2025-01-01T01:00:00.000Z");
  assert.equal(digest.messageCount, 7);
  assert.equal(digest.compactionRisk, false);
  assert.deepEqual(digest.compactionReasons, []);
  assert.equal(digest.link?.chatId, "chat_curriculum");
  assert.equal(digest.link?.requestId, "req-1");
  assert.equal(digest.openingGoal, "Help me understand recursion");
  assert.deepEqual(digest.toolsCalled, [
    "search_materials",
    "t3_get_session_brief",
  ]);
  assert.ok(
    digest.questionsPosed.includes(
      "What is the base case of a recursive function?",
    ),
  );
  assert.equal(
    digest.learnerAnswers.length,
    1,
  );
  assert.match(digest.learnerAnswers[0], /call stack/);
  assert.match(digest.learnerStruggles[0], /confused/);
  assert.ok(
    digest.latestAssistantSummary.includes(
      "Summary: recursion uses a base case",
    ),
  );
  assert.equal(digest.truncated, false);
  assert.ok(JSON.stringify(digest).length <= 6000);
});

test("digest parses alternate LearnHarness message shapes", (t) => {
  const dataDir = createTempDir(t, "t3lh-lh-formats");
  writeChat(dataDir, "chat_formats.json", {
    id: "chat_formats",
    title: "Formats",
    messages: [
      { user: "Explain graphs" },
      {
        role: "assistant",
        content: [
          {
            type: "tool_call",
            function: { name: "t3_search_materials", arguments: "{}" },
          },
          { type: "text", text: "Problem 1: What is a cycle?" },
        ],
      },
      {
        role: "tool",
        tool_name: "t3_search_materials",
        content: [{ type: "text", text: "Found graph notes" }],
      },
      {
        role: "custom",
        custom_type: "probe-handoff",
        payload: { goal: "Graphs" },
      },
      { role: "user", text: "No idea, I'm stuck" },
      { role: "assistant", content: "Latest explanation." },
    ],
  });

  const digest = getSessionDigest(dataDir, "chat_formats");
  assert.ok(digest);
  assert.equal(digest.messageCount, 6);
  assert.equal(digest.openingGoal, "Explain graphs");
  assert.deepEqual(digest.toolsCalled, ["t3_search_materials"]);
  assert.ok(digest.questionsPosed.includes("Problem 1: What is a cycle?"));
  assert.deepEqual(digest.learnerAnswers, ["No idea, I'm stuck"]);
  assert.deepEqual(digest.learnerStruggles, ["No idea, I'm stuck"]);
  assert.equal(digest.latestAssistantSummary, "Latest explanation.");
  assert.equal(digest.link, undefined);

  const parsed = parseChatMessages([
    {
      role: "assistant",
      content: "Hello",
      tool_calls: [
        { type: "function", function: { name: "fn_a", arguments: "{\"q\":1}" } },
      ],
    },
    {
      role: "assistant",
      content: [
        { type: "toolResult", toolName: "fn_a", content: "ok" },
      ],
    },
    {
      role: "custom",
      customType: "probe-handoff",
      data: { next: "practice" },
    },
    { user: "compact user" },
  ]);
  assert.equal(parsed[0].role, "assistant");
  assert.equal(parsed[0].text, "Hello");
  assert.equal(parsed[0].toolCalls[0].name, "fn_a");
  assert.equal(parsed[0].toolCalls[0].arguments, "{\"q\":1}");
  assert.equal(parsed[1].toolResults[0].name, "fn_a");
  assert.equal(parsed[1].toolResults[0].text, "ok");
  assert.equal(parsed[2].customEvents[0].type, "probe-handoff");
  assert.equal(parsed[3].role, "user");
  assert.equal(parsed[3].text, "compact user");
});

test("getSessionDigest trims cleanly and returns null for missing/invalid chats", (t) => {
  const dataDir = createTempDir(t, "t3lh-lh-trim");
  const sessions = makeSessionsMap();
  writeChat(dataDir, "chat_long.json", {
    id: "chat_long",
    title: "Long chat with many details",
    kind: "study",
    messages: [
      { role: "user", content: `Goal: ${"G".repeat(600)}` },
      {
        role: "assistant",
        content: `${"Question one? Question two? ".repeat(30)}${"Summary text ".repeat(400)}`,
      },
      {
        role: "user",
        content: `I'm confused ${"because ".repeat(150)}`,
      },
      {
        role: "assistant",
        content: Array.from(
          { length: 12 },
          (_, index) => `- Question ${index}: What is concept ${index}?`,
        ).join(" "),
      },
      {
        role: "user",
        content: `Answer with more details ${"detail ".repeat(150)}`,
      },
      {
        role: "assistant",
        content: `Final summary ${"important details ".repeat(400)}`,
      },
    ],
  });
  writeFile(path.join(dataDir, "chats", "chat_corrupt.json"), "{ bad");

  const trimmed = getSessionDigest(
    dataDir,
    "chat_long",
    sessions,
    800,
  );
  assert.ok(trimmed);
  assert.equal(trimmed.truncated, true);
  assert.ok(JSON.stringify(trimmed).length <= 800);
  assert.ok(trimmed.openingGoal.startsWith("Goal: GGG"));
  assert.ok(Array.isArray(trimmed.questionsPosed));
  assert.ok(Array.isArray(trimmed.learnerAnswers));
  assert.ok(Array.isArray(trimmed.learnerStruggles));
  assert.ok(Array.isArray(trimmed.toolsCalled));

  const boundedDefault = getSessionDigest(
    dataDir,
    "chat_long",
    sessions,
  );
  assert.ok(boundedDefault);
  assert.ok(JSON.stringify(boundedDefault).length <= 6000);

  assert.equal(getSessionDigest(dataDir, "chat_missing"), null);
  assert.equal(getSessionDigest(dataDir, "chat_corrupt"), null);
  assert.equal(getSessionDigest(dataDir, "../escape"), null);
  assert.equal(getSessionDigest(dataDir, "."), null);
});

test("readGraph parses JSONL safely and queryGraph attributes provenance", (t) => {
  const dataDir = createTempDir(t, "t3lh-lh-graph");
  const graphDir = path.join(dataDir, "graph");
  writeFile(
    path.join(graphDir, "nodes.jsonl"),
    [
      JSON.stringify({
        id: "n1",
        name: "Recursion",
        statement: "A function calls itself.",
        provenance: [{ chatId: "chatA", messageId: "m1" }],
      }),
      JSON.stringify({
        id: "n2",
        name: "Base case",
        statement: "Stopping condition for recursion.",
        provenance: [{ chatId: "chatB" }],
      }),
      JSON.stringify({
        id: "n3",
        name: "Graph traversal",
        statement: "Visits graph nodes.",
        provenance: [{ chatId: "chatC" }],
      }),
      JSON.stringify({
        id: "n4",
        name: "Unattributed",
        statement: "Recursion without provenance.",
      }),
      "",
      "{ malformed node line",
      JSON.stringify(["not", "an", "object"]),
      "",
    ].join("\n"),
  );
  writeFile(
    path.join(graphDir, "chains.jsonl"),
    [
      JSON.stringify({
        id: "c1",
        nodeIds: ["n1", "n2"],
        relation: "depends_on",
      }),
      JSON.stringify({
        id: "c2",
        nodes: [{ id: "n2" }, { id: "n3" }],
        label: "related",
      }),
      JSON.stringify({ id: "c3", from: "n1", to: "n3", kind: "cross" }),
      JSON.stringify({ id: "c4", nodes: [{ nodeId: "n3" }, { nodeId: "n4" }] }),
      "{ malformed chain line",
      "",
    ].join("\n"),
  );
  writeFile(
    path.join(graphDir, "coverage.jsonl"),
    [
      JSON.stringify({ nodeId: "n1", covered: true }),
      JSON.stringify({ nodeId: "n2", covered: false }),
      "not json",
    ].join("\n"),
  );

  const graph = readGraph(dataDir);
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.chains.length, 4);
  assert.equal(graph.coverage.length, 2);
  assert.ok(graph.warnings.length >= 4);
  assert.ok(
    graph.warnings.some((warning) => warning.includes("malformed JSONL")),
  );
  assert.ok(
    graph.warnings.some((warning) => warning.includes("non-object JSONL")),
  );

  const sessions = makeSessionsMap();

  const byProject = queryGraph(dataDir, sessions, { projectName: "algo-lab" });
  assert.equal(byProject.totalMatched, 2);
  assert.deepEqual(
    byProject.nodes.map((node) => node.id),
    ["n1", "n2"],
  );
  assert.deepEqual(
    byProject.chains.map((chain) => chain.id),
    ["c1"],
  );
  assert.deepEqual(byProject.nodes[0].projectNames, ["algo-lab"]);
  assert.deepEqual(byProject.nodes[0].chatIds, ["chatA"]);
  assert.equal(byProject.nodes[0].sessions.length, 1);
  assert.equal(byProject.nodes[0].sessions[0].chatId, "chatA");
  assert.equal(byProject.nodes[0].sessions[0].title, "Recursion A");

  const byChat = queryGraph(dataDir, sessions, { chatId: "chatB" });
  assert.deepEqual(
    byChat.nodes.map((node) => node.id),
    ["n2"],
  );
  assert.deepEqual(byChat.chains, []);

  const otherProject = queryGraph(dataDir, sessions, {
    projectName: "graph-engine",
  });
  assert.deepEqual(
    otherProject.nodes.map((node) => node.id),
    ["n3"],
  );
  assert.deepEqual(otherProject.chains, []);

  const baseCase = queryGraph(dataDir, sessions, { query: "base case" });
  assert.deepEqual(
    baseCase.nodes.map((node) => node.id),
    ["n2"],
  );
  assert.equal(baseCase.totalMatched, 1);

  const recursion = queryGraph(dataDir, sessions, { query: "recursion" });
  assert.equal(recursion.totalMatched, 3);
  assert.deepEqual(
    recursion.nodes.map((node) => node.id),
    ["n1", "n2", "n4"],
  );
  assert.deepEqual(
    recursion.chains.map((chain) => chain.id),
    ["c1"],
  );
  assert.deepEqual(
    recursion.nodes.find((node) => node.id === "n4")?.projectNames,
    [],
  );

  const limited = queryGraph(dataDir, sessions, {
    projectName: "algo-lab",
    limit: 1,
  });
  assert.equal(limited.totalMatched, 2);
  assert.deepEqual(
    limited.nodes.map((node) => node.id),
    ["n1"],
  );
  assert.deepEqual(limited.chains, []);

  const rawLinks = queryGraph(dataDir, sessions.links, {
    projectName: "algo-lab",
  });
  assert.deepEqual(
    rawLinks.nodes.map((node) => node.id),
    ["n1", "n2"],
  );

  const emptyGraphDir = createTempDir(t, "t3lh-lh-empty-graph");
  assert.deepEqual(readGraph(emptyGraphDir), {
    nodes: [],
    chains: [],
    coverage: [],
    warnings: [],
  });
  assert.deepEqual(queryGraph(emptyGraphDir, sessions, {}), {
    nodes: [],
    chains: [],
    totalMatched: 0,
  });
});

test("learnharness-reader supports real v0.8.0 chains (premises/conclusion), aliases, thinking exclusion, and default teach kind", (t) => {
  const dataDir = createTempDir(t, "t3lh-lh-v080");
  const sessions: SessionsMap = {
    version: 1,
    links: {
      chat_v08: {
        chatId: "chat_v08",
        sourceType: "codebase",
        mode: "teach",
        title: "Real v0.8.0 chat",
        projectName: "mini-torch",
        linkedAt: "2026-12-01T00:00:00.000Z",
        outcomes: [],
        savedNotes: [],
      },
    },
  };

  writeChat(dataDir, "chat_v08.json", {
    id: "chat_v08",
    title: "Softmax derivatives",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T01:00:00.000Z",
    messages: [
      { role: "user", content: "Teach me softmax derivatives" },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            thinking: "Internal hidden reasoning that must not leak.",
            text: "Secret internal thinking text.",
          },
          { type: "text", text: "What happens when z_i increases?" },
        ],
      },
    ],
  });

  const chats = listLearnHarnessChats(dataDir, sessions);
  assert.equal(chats.length, 1);
  assert.equal(chats[0].kind, "teach");

  const digest = getSessionDigest(dataDir, "chat_v08", sessions);
  assert.ok(digest);
  assert.equal(digest.kind, "teach");
  assert.equal(digest.latestAssistantSummary, "What happens when z_i increases?");
  assert.equal(digest.latestAssistantSummary.includes("Internal hidden reasoning"), false);
  assert.equal(digest.latestAssistantSummary.includes("Secret internal thinking"), false);

  const graphDir = path.join(dataDir, "graph");
  writeFile(
    path.join(graphDir, "nodes.jsonl"),
    [
      JSON.stringify({
        id: "n_7914197b13d0",
        name: "Cross-entropy loss",
        statement: "Negative log-likelihood of the true token.",
        aliases: ["NLL surrogate", "log loss"],
        provenance: [{ chatId: "chat_v08", messageId: "m1" }],
      }),
      JSON.stringify({
        id: "n_85ec95f48908",
        name: "Softmax partial derivatives",
        statement: "Partial derivative w.r.t. logits.",
        aliases: ["p_y(1 - p_y)", "-p_y p_i"],
        provenance: [{ chatId: "chat_v08", messageId: "m2" }],
      }),
      JSON.stringify({
        id: "n_202a526d1aa1",
        name: "Cross-entropy gradient",
        statement: "Gradient equals p - y.",
        provenance: [{ chatId: "chat_v08", messageId: "m3" }],
      }),
    ].join("\n"),
  );
  writeFile(
    path.join(graphDir, "chains.jsonl"),
    JSON.stringify({
      id: "arg_f4790566008d",
      premises: ["n_7914197b13d0", "n_85ec95f48908"],
      conclusion: "n_202a526d1aa1",
      createdAt: "2026-12-01T00:00:00.000Z",
      provenance: [{ chatId: "chat_v08", messageId: "" }],
    }),
  );

  const aliasMatch = queryGraph(dataDir, sessions, { query: "NLL surrogate" });
  assert.deepEqual(
    aliasMatch.nodes.map((node) => node.id),
    ["n_7914197b13d0"],
  );

  const projectGraph = queryGraph(dataDir, sessions, {
    projectName: "mini-torch",
  });
  assert.equal(projectGraph.nodes.length, 3);
  assert.deepEqual(
    projectGraph.chains.map((chain) => chain.id),
    ["arg_f4790566008d"],
  );
});

test("learnharness-reader enforces size caps and prototype-safe session attribution", (t) => {
  const dataDir = createTempDir(t, "t3lh-lh-hardening");
  const sessions = makeSessionsMap();

  // Oversized chat file (> MAX_CHAT_FILE_BYTES) is listed as high compaction risk
  // without parsing it into memory, and getSessionDigest returns null safely.
  const hugeChat = path.join(dataDir, "chats", "chat_huge.json");
  writeFile(hugeChat, "{}");
  fs.truncateSync(hugeChat, MAX_CHAT_FILE_BYTES + 1024);

  const chats = listLearnHarnessChats(dataDir, sessions);
  const hugeEntry = chats.find((chat) => chat.id === "huge");
  assert.ok(hugeEntry);
  assert.equal(hugeEntry.compactionRisk, true);
  assert.ok(
    hugeEntry.compactionReasons.some((reason) =>
      /exceeds max read limit/i.test(reason),
    ),
  );
  assert.equal(getSessionDigest(dataDir, "huge", sessions), null);

  // Oversized graph JSONL is skipped with a warning instead of OOMing.
  const hugeNodes = path.join(dataDir, "graph", "nodes.jsonl");
  writeFile(hugeNodes, '{"id":"n1"}\n');
  fs.truncateSync(hugeNodes, MAX_GRAPH_FILE_BYTES + 1024);

  const graph = readGraph(dataDir);
  assert.deepEqual(graph.nodes, []);
  assert.ok(
    graph.warnings.some((warning) => /exceeds max graph file limit/i.test(warning)),
  );

  // Prototype property names as provenance chatIds must not match Object.prototype.
  const protoDataDir = createTempDir(t, "t3lh-lh-proto");
  writeFile(
    path.join(protoDataDir, "graph", "nodes.jsonl"),
    JSON.stringify({
      id: "n_proto",
      name: "Proto check",
      provenance: [{ chatId: "toString" }, { chatId: "constructor" }],
    }) + "\n",
  );
  const protoQuery = queryGraph(protoDataDir, sessions, {});
  assert.equal(protoQuery.nodes.length, 1);
  assert.deepEqual(protoQuery.nodes[0].sessions, []);
});
