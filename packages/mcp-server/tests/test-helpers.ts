import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { BridgeStore } from "@t3-learnharness/core/bridge-store";
import type { ConfigOverrides } from "@t3-learnharness/core/config";
import type {
  CourseConfigInput,
  SyllabusInput,
} from "@t3-learnharness/core/schemas";
import { VaultStore } from "@t3-learnharness/core/vault-store";
import {
  createToolHandlers,
  type ToolHandlers,
  type ToolOptions,
} from "../src/server.js";

export function createTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export function writeFile(
  filePath: string,
  content: string | Uint8Array,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

export function localDateString(base: Date, offsetDays: number): string {
  const date = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + offsetDays,
    12,
    0,
    0,
    0,
  );
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Build a tiny, valid single-page PDF with a text line. */
export function createMinimalPdf(text: string): Buffer {
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
  const content = `BT\n/F1 18 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(content, "ascii")} >>\nstream\n${content}endstream\nendobj\n`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += object;
  }
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let index = 1; index <= objects.length; index += 1) {
    pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

export interface ToolCallResultLike {
  content?: Array<{ type?: string; text?: string }>;
  isError?: boolean;
}

export function readToolJson<T = Record<string, unknown>>(
  result: ToolCallResultLike,
): T {
  const text = result.content?.[0]?.text ?? "";
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Expected JSON tool output, received: ${text}`);
  }
}

export function readToolError(result: ToolCallResultLike): string {
  assert.equal(result.isError, true, "expected an MCP tool error result");
  const parsed = readToolJson<{ error?: unknown }>(result);
  assert.equal(
    typeof parsed.error,
    "string",
    `expected { error } payload, received: ${JSON.stringify(parsed)}`,
  );
  return parsed.error as string;
}

export function expectToolOk<T = Record<string, unknown>>(
  result: ToolCallResultLike,
): T {
  assert.notEqual(
    result.isError,
    true,
    `unexpected tool error: ${result.content?.[0]?.text ?? ""}`,
  );
  return readToolJson<T>(result);
}

export interface TestFixture {
  rootDir: string;
  vaultDir: string;
  bridgeDir: string;
  dataDir: string;
  configPath: string;
  exePath: string;
  materialsDir: string;
  now: Date;
  env: NodeJS.ProcessEnv;
  overrides: ConfigOverrides;
  options: ToolOptions;
  vault: VaultStore;
  bridge: BridgeStore;
  createHandlers(
    extraOverrides?: ConfigOverrides,
    extraOptions?: Partial<ToolOptions>,
  ): ToolHandlers;
}

function createTestEnv(
  rootDir: string,
  configPath: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "T3_LH_VAULT_DIR",
    "T3_LH_BRIDGE_DIR",
    "T3_LH_DATA_DIR",
    "T3_LH_EXE_PATH",
    "T3_LH_CONFIG",
    "LH_DATA_DIR",
  ]) {
    delete env[key];
  }
  env.T3_LH_CONFIG = configPath;
  env.APPDATA = path.join(rootDir, "appdata");
  env.LOCALAPPDATA = path.join(rootDir, "localappdata");
  env.XDG_CONFIG_HOME = path.join(rootDir, "xdg-config");
  return env;
}

/**
 * Build an isolated vault / bridge / LearnHarness-data fixture with courses,
 * chats, sessions map, graph nodes, and source material files.
 */
export function createFixture(t: TestContext): TestFixture {
  const rootDir = createTempDir(t, "t3lh-mcp");
  const vaultDir = path.join(rootDir, "vault");
  const bridgeDir = path.join(rootDir, "bridge");
  const dataDir = path.join(rootDir, "lh-data");
  const configPath = path.join(rootDir, "config.json");
  const exePath = path.join(
    rootDir,
    "missing",
    process.platform === "win32" ? "LearnHarness.exe" : "learnharness",
  );
  const materialsDir = path.join(rootDir, "materials");
  const now = new Date(2025, 2, 1, 9, 0, 0, 0);
  const env = createTestEnv(rootDir, configPath);
  const clock = () => now;

  /* ------------------------------ Materials ----------------------------- */
  writeFile(
    path.join(materialsDir, "recursion-notes.md"),
    [
      "# Recursion Notes",
      "",
      "Recursion solves a problem using a base case and a recursive case. A recursion tree shows repeated subproblems.",
      "",
      "## Memoization",
      "",
      "Memoization caches results so overlapping subproblems are solved once.",
      "",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsDir, "slides-01.md"),
    [
      "# Recursion Slides",
      "",
      "## Recursion Tree",
      "",
      "Recursion trees visualize call stacks and subproblem costs.",
      "",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsDir, "exam-review.txt"),
    [
      "RECURSION EXAM REVIEW",
      "",
      "1. Base Case",
      "",
      "Explain why every recursive function needs a base case.",
      "",
      "2. Memoization",
      "",
      "Compare memoization with plain recursion.",
      "",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsDir, "diagram.pdf"),
    createMinimalPdf("Recursion base case diagram memoization"),
  );
  writeFile(
    path.join(materialsDir, "node_modules", "ignored.md"),
    "# Ignored\n\nmemoization should be ignored.\n",
  );
  writeFile(path.join(materialsDir, ".env"), "SECRET=1\n");

  /* -------------------------------- Vault ------------------------------- */
  const vault = new VaultStore(vaultDir, { now: clock });
  vault.initVault();
  const cs101: CourseConfigInput = {
    id: "cs101",
    code: "CS101",
    title: "Intro to CS",
    term: "Spring 2025",
    language: { explanationLanguage: "bs" },
    examStyle: "Written exam with proofs.",
    materialRoots: [materialsDir],
    deadlines: [
      {
        id: "midterm",
        title: "Midterm",
        date: localDateString(now, 5),
        kind: "midterm",
      },
      {
        id: "final",
        title: "Final",
        date: localDateString(now, 60),
        kind: "final",
      },
    ],
  };
  const cs101Syllabus: SyllabusInput = {
    version: 1,
    courseId: "cs101",
    updatedAt: now.toISOString(),
    units: [
      {
        id: "unit-1",
        title: "Foundations",
        topics: [
          {
            id: "t1",
            title: "Recursion basics",
            status: "in_progress",
            examWeight: 2,
            estimatedMinutes: 45,
            objectives: ["Explain recursion base and recursive case"],
            materialRefs: [
              {
                path: "recursion-notes.md",
                label: "Recursion notes",
                kind: "notes",
              },
            ],
            linkedChatIds: ["chat_a"],
          },
          {
            id: "t2",
            title: "Recursion trees",
            prerequisites: ["t1"],
            status: "needs_practice",
            examWeight: 5,
            estimatedMinutes: 30,
            objectives: ["Analyze recursion trees"],
          },
          {
            id: "t3",
            title: "Memoization",
            prerequisites: ["t2"],
            status: "not_started",
            examWeight: 4,
            estimatedMinutes: 120,
          },
          {
            id: "t4",
            title: "Complexity recap",
            status: "mastered",
            examWeight: 1,
          },
        ],
      },
      {
        id: "unit-2",
        title: "Graphs",
        topics: [
          {
            id: "g1",
            title: "Graph traversal",
            status: "needs_practice",
            examWeight: 3,
            estimatedMinutes: 120,
          },
        ],
      },
    ],
  };
  vault.upsertCourse(cs101, cs101Syllabus);
  vault.upsertCourse(
    {
      id: "cs202",
      code: "CS202",
      title: "Data Structures",
      language: { explanationLanguage: "auto" },
      deadlines: [
        {
          id: "hw1",
          title: "Homework 1",
          date: localDateString(now, 2),
          kind: "homework",
        },
      ],
    },
    {
      version: 1,
      courseId: "cs202",
      updatedAt: now.toISOString(),
      units: [
        {
          id: "u1",
          title: "Linear Structures",
          topics: [
            {
              id: "ds1",
              title: "Linked lists",
              status: "not_started",
              examWeight: 3,
              estimatedMinutes: 25,
            },
          ],
        },
      ],
    },
  );

  /* -------------------------------- Bridge ------------------------------ */
  const bridge = new BridgeStore(bridgeDir, { now: clock });
  bridge.upsertSessionLink({
    chatId: "chat_a",
    requestId: "req-existing",
    sourceType: "curriculum",
    mode: "teach",
    title: "Recursion tutoring",
    courseId: "cs101",
    topicId: "t1",
    linkedAt: now.toISOString(),
  });
  bridge.recordOutcome("chat_a", {
    summary: "Covered base case and recurrence.",
    coveredObjectives: ["Explain recursion base and recursive case"],
    misconceptions: ["confused base case with recursive step"],
    confidence: "medium",
    recommendedNext: "Practice recursion trees.",
  });
  bridge.upsertSessionLink({
    chatId: "chat_big",
    requestId: "req-big",
    sourceType: "codebase",
    mode: "practice",
    title: "Large codebase session",
    courseId: "cs202",
    topicId: "ds1",
    projectName: "DemoProject",
    projectRoot: "/workspace/demo",
    linkedAt: now.toISOString(),
  });

  /* --------------------------- LearnHarness data ------------------------ */
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  writeFile(
    path.join(dataDir, "chats", "chat_a.json"),
    JSON.stringify({
      id: "chat_a",
      title: "Recursion tutoring",
      kind: "study",
      createdAt: twoHoursAgo,
      updatedAt: now.toISOString(),
      messages: [
        { role: "user", content: "Help me understand recursion basics" },
        {
          role: "assistant",
          content: "What is a base case? Let's trace factorial.",
          tool_calls: [{ name: "t3_search_materials", arguments: {} }],
        },
        {
          role: "user",
          content: "I don't understand how the recursive step returns.",
        },
        {
          role: "assistant",
          content:
            "Think of the call stack: each frame waits for the next. Can you compute fact(3)?",
        },
      ],
    }),
  );
  writeFile(
    path.join(dataDir, "chats", "chat_big.json"),
    JSON.stringify({
      id: "chat_big",
      title: "Large codebase session",
      kind: "study",
      createdAt: hourAgo,
      updatedAt: hourAgo,
      messages: Array.from({ length: 121 }, (_, index) => ({
        role: "user",
        content: `message ${index}`,
      })),
    }),
  );
  writeFile(
    path.join(dataDir, "chats", "chat_other.json"),
    JSON.stringify({
      id: "chat_other",
      title: "Adhoc chat",
      kind: "chat",
      createdAt: twoHoursAgo,
      updatedAt: twoHoursAgo,
      messages: [
        { role: "user", content: "Quick question" },
        { role: "assistant", content: "Sure." },
      ],
    }),
  );
  writeFile(
    path.join(dataDir, "chats", "chat_broken.json"),
    "{ broken json",
  );

  writeFile(
    path.join(dataDir, "graph", "nodes.jsonl"),
    [
      JSON.stringify({
        id: "n1",
        name: "Recursion",
        statement:
          "Recursion solves a problem by reducing it to smaller subproblems.",
        provenance: ["chat_a"],
        tags: ["recursion", "base case"],
      }),
      JSON.stringify({
        id: "n2",
        name: "Memoization",
        statement: "Memoization caches recursive results.",
        provenance: ["chat_a"],
        tags: ["memoization", "dynamic programming"],
      }),
      JSON.stringify({
        id: "n3",
        name: "Linked list",
        statement: "A linked list stores nodes with pointers.",
        provenance: ["chat_big"],
        tags: ["linked list", "pointers"],
      }),
    ].join("\n") + "\n",
  );
  writeFile(
    path.join(dataDir, "graph", "chains.jsonl"),
    JSON.stringify({ id: "c1", nodeIds: ["n1", "n2"] }) + "\n",
  );

  const overrides: ConfigOverrides = {
    vaultDir,
    bridgeDir,
    learnHarnessDataDir: dataDir,
    learnHarnessExePath: exePath,
  };
  const options: ToolOptions = {
    env,
    configFilePath: configPath,
    now: clock,
  };

  return {
    rootDir,
    vaultDir,
    bridgeDir,
    dataDir,
    configPath,
    exePath,
    materialsDir,
    now,
    env,
    overrides,
    options,
    vault,
    bridge,
    createHandlers(extraOverrides = {}, extraOptions = {}) {
      return createToolHandlers(
        { ...overrides, ...extraOverrides },
        { ...options, ...extraOptions },
      );
    },
  };
}
