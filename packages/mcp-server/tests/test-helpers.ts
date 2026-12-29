import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { BridgeStore } from "@t3-learnharness/core/bridge-store";
import type { ConfigOverrides } from "@t3-learnharness/core/config";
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
  bridgeDir: string;
  dataDir: string;
  configPath: string;
  exePath: string;
  projectDir: string;
  now: Date;
  env: NodeJS.ProcessEnv;
  overrides: ConfigOverrides;
  options: ToolOptions;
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
 * Build an isolated bridge / LearnHarness-data fixture with codebase chats,
 * sessions map, outcomes, saved notes, and graph nodes.
 */
export function createFixture(t: TestContext): TestFixture {
  const rootDir = createTempDir(t, "t3lh-mcp");
  const bridgeDir = path.join(rootDir, "bridge");
  const dataDir = path.join(rootDir, "lh-data");
  const configPath = path.join(rootDir, "config.json");
  const projectDir = path.join(rootDir, "demo-repo");
  const exePath = path.join(
    rootDir,
    "missing",
    process.platform === "win32" ? "LearnHarness.exe" : "learnharness",
  );
  const now = new Date(2025, 2, 1, 9, 0, 0, 0);
  const env = createTestEnv(rootDir, configPath);
  const clock = () => now;

  writeFile(
    path.join(projectDir, "src", "train.py"),
    "def step(loss, accum_steps):\n    (loss / accum_steps).backward()\n",
  );

  /* -------------------------------- Bridge ------------------------------ */
  const bridge = new BridgeStore(bridgeDir, { now: clock });
  bridge.upsertSessionLink({
    chatId: "chat_a",
    requestId: "req-existing",
    sourceType: "codebase",
    mode: "teach",
    title: "Gradient accumulation walkthrough",
    projectName: "mini-torch",
    projectRoot: projectDir,
    linkedAt: now.toISOString(),
  });
  bridge.recordOutcome("chat_a", {
    summary: "Covered loss scaling and micro-batch accumulation.",
    coveredObjectives: ["Explain loss / accum_steps scaling"],
    misconceptions: ["thought optimizer.zero_grad ran every micro-batch"],
    confidence: "medium",
    recommendedNext: "Trace mixed precision scaler interaction.",
  });
  bridge.addSavedNote("chat_a", {
    id: "note-saved-1",
    source: "selection",
    markdown: "Dividing loss by `accum_steps` keeps the effective gradient magnitude constant.",
    messageId: "msg-2",
  });
  bridge.upsertSessionLink({
    chatId: "chat_big",
    requestId: "req-big",
    sourceType: "codebase",
    mode: "practice",
    title: "Large codebase session",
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
      title: "Gradient accumulation walkthrough",
      kind: "teach",
      createdAt: twoHoursAgo,
      updatedAt: now.toISOString(),
      messages: [
        { role: "user", content: "Help me understand gradient accumulation in train.py" },
        {
          role: "assistant",
          content: "Why do we divide the loss by accum_steps before backward()?",
          tool_calls: [{ name: "t3_read_project_context", arguments: {} }],
        },
        {
          role: "user",
          content: "I don't understand when optimizer.zero_grad should run.",
        },
        {
          role: "assistant",
          content:
            "Accumulate across micro-batches, step once, then zero_grad(). Can you trace 4 micro-batches?",
        },
      ],
    }),
  );
  writeFile(
    path.join(dataDir, "chats", "chat_big.json"),
    JSON.stringify({
      id: "chat_big",
      title: "Large codebase session",
      kind: "teach",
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
      kind: "teach",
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
        name: "Gradient accumulation",
        statement:
          "Accumulates gradients over micro-batches before a single optimizer step.",
        provenance: ["chat_a"],
        tags: ["training", "gradients"],
      }),
      JSON.stringify({
        id: "n2",
        name: "Loss scaling",
        statement: "Divides each micro-batch loss by accum_steps to preserve mean gradient.",
        provenance: ["chat_a"],
        tags: ["training", "loss"],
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
    bridgeDir,
    dataDir,
    configPath,
    exePath,
    projectDir,
    now,
    env,
    overrides,
    options,
    bridge,
    createHandlers(extraOverrides = {}, extraOptions = {}) {
      return createToolHandlers(
        { ...overrides, ...extraOverrides },
        { ...options, ...extraOptions },
      );
    },
  };
}
