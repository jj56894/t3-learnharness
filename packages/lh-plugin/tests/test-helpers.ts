import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import type { SessionRequest } from "@t3-learnharness/core/schemas";
import {
  BridgeStore,
  type CreateRequestInput,
} from "@t3-learnharness/core/bridge-store";
import type {
  NativeTool,
  PluginBackendContext,
  PluginInstructions,
  PluginManifest,
  PluginToolContext,
  PluginTools,
} from "../src/plugin-types.js";

/* -------------------------------------------------------------------------- */
/* Temp dirs / files / env                                                    */
/* -------------------------------------------------------------------------- */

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

export function setTestEnv(
  t: TestContext,
  vars: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

export async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
  intervalMs = 25,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return predicate();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* -------------------------------------------------------------------------- */
/* Learning fixture (bridge + project files + reference files)                */
/* -------------------------------------------------------------------------- */

export interface LearningFixture {
  rootDir: string;
  bridgeDir: string;
  dataDir: string;
  configPath: string;
  projectRoot: string;
  projectFile: string;
  externalRefFile: string;
  bridgeStore: BridgeStore;
}

export const LONG_PROJECT_SOURCE = Array.from(
  { length: 300 },
  (_value, index) =>
    `export const line${index + 1} = "${"x".repeat(70)}"; // line ${index + 1}`,
).join("\n");

export function setupLearningFixture(t: TestContext): LearningFixture {
  const rootDir = createTempDir(t, "lh-plugin-fixture");
  const bridgeDir = path.join(rootDir, "bridge");
  const dataDir = path.join(rootDir, "data");
  const configPath = path.join(rootDir, "config.json");

  setTestEnv(t, {
    T3_LH_CONFIG: configPath,
    T3_LH_BRIDGE_DIR: undefined,
    T3_LH_DATA_DIR: undefined,
    LH_DATA_DIR: undefined,
  });
  writeFile(
    configPath,
    JSON.stringify(
      {
        bridgeDir,
        learnHarnessDataDir: dataDir,
      },
      null,
      2,
    ),
  );

  const projectRoot = path.join(rootDir, "project");
  const projectFile = path.join(projectRoot, "src", "app.ts");
  writeFile(projectFile, LONG_PROJECT_SOURCE);

  const externalRefFile = path.join(rootDir, "docs", "design-notes.md");
  writeFile(externalRefFile, "# Design notes\n\nExplains the training loop.\n");

  const bridgeStore = new BridgeStore(bridgeDir);

  return {
    rootDir,
    bridgeDir,
    dataDir,
    configPath,
    projectRoot,
    projectFile,
    externalRefFile,
    bridgeStore,
  };
}

export function createCodebaseRequest(
  fixture: LearningFixture,
  overrides: Partial<CreateRequestInput> = {},
): SessionRequest {
  return fixture.bridgeStore.createRequest({
    sourceType: "codebase",
    mode: "teach",
    title: "mini-torch: gradient accumulation",
    goal: "Understand how loss scaling interacts with gradient accumulation",
    openingPrompt:
      "Walk me through gradient accumulation in src/app.ts, then quiz me.",
    projectContext: {
      projectName: "mini-torch",
      projectRoot: fixture.projectRoot,
      repoSummary: "Minimal training loop and autograd implementation",
      focusQuestion: "How does loss scaling interact with gradient accumulation?",
      keyFiles: [
        {
          path: "src/app.ts",
          role: "training entry point",
          lines: "1-20",
          excerpt: "export const line1 = \"demo\";",
        },
      ],
      architectureNotes: "Single-process TypeScript prototype",
      relatedConcepts: ["gradient accumulation", "loss scaling"],
    },
    materialRefs: [
      {
        path: fixture.externalRefFile,
        label: "Design notes",
        kind: "notes",
      },
    ],
    language: { explanationLanguage: "de", terminologyLanguage: "en" },
    priority: "high",
    estimatedMinutes: 30,
    ...overrides,
  });
}

/* -------------------------------------------------------------------------- */
/* Backend mock context                                                       */
/* -------------------------------------------------------------------------- */

export interface BackendMock extends PluginBackendContext {
  controller: AbortController;
  instructions: PluginInstructions[];
  toolContributions: PluginTools[];
  handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
  notifications: Array<{ topic: string; data: unknown }>;
  cleanups: Array<() => void | Promise<void>>;
  appEventListeners: Array<(event: unknown) => void>;
  callOperation<T = unknown>(name: string, input?: unknown): Promise<T>;
  createTools(toolCtx: PluginToolContext): NativeTool[];
  getTool(name: string, toolCtx: PluginToolContext): NativeTool;
  triggerEvent(event: unknown): void;
  disposeByAbort(): void;
}

const AGENTS = new Set(["prober", "teacher", "practice"]);
const OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function readManifest(distDir: string): PluginManifest {
  return JSON.parse(
    fs.readFileSync(path.join(distDir, "manifest.json"), "utf8"),
  ) as PluginManifest;
}

export function defaultManifest(
  overrides: Partial<PluginManifest> = {},
): PluginManifest {
  return {
    apiVersion: 1,
    id: "t3-code-bridge",
    name: "T3 Code Bridge",
    version: "0.2.0",
    minAppVersion: "0.9.0",
    icon: "terminal",
    description: "Test manifest",
    author: "t3-learnharness",
    main: "main.js",
    backend: "backend.cjs",
    styles: "styles.css",
    ...overrides,
  };
}

export function createBackendMock(
  options: {
    manifest?: PluginManifest;
    directory?: string;
    dataDirectory?: string;
    sessions?: unknown[];
    graph?: unknown;
    learningThrows?: boolean;
  } = {},
): BackendMock {
  const controller = new AbortController();
  const instructions: PluginInstructions[] = [];
  const toolContributions: PluginTools[] = [];
  const handlers = new Map<
    string,
    (input: unknown) => unknown | Promise<unknown>
  >();
  const notifications: Array<{ topic: string; data: unknown }> = [];
  const cleanups: Array<() => void | Promise<void>> = [];
  const appEventListeners: Array<(event: unknown) => void> = [];
  const sessions = options.sessions ?? [
    { id: "session-1", title: "Saved session" },
  ];
  const graphData = options.graph ?? {
    version: 1,
    nodes: [{ id: "n1" }],
    chains: [],
  };

  const mock: BackendMock = {
    manifest: options.manifest ?? defaultManifest(),
    directory: options.directory ?? "/plugin/dist",
    dataDirectory: options.dataDirectory ?? "/plugin/data",
    signal: controller.signal,
    controller,
    instructions,
    toolContributions,
    handlers,
    notifications,
    cleanups,
    appEventListeners,
    learning: {
      directory: options.directory ?? "/plugin/learning",
      listSessions() {
        if (options.learningThrows) throw new Error("learning read failed");
        return sessions;
      },
      getSession() {
        return null;
      },
      graph() {
        if (options.learningThrows) throw new Error("graph read failed");
        return graphData;
      },
      readGraphFile() {
        return [];
      },
    },
    cleanup(dispose) {
      if (typeof dispose !== "function") {
        throw new Error("cleanup requires a function");
      }
      cleanups.push(dispose);
    },
    registerInstructions(contribution) {
      if (
        !contribution ||
        !Array.isArray(contribution.agents) ||
        contribution.agents.length === 0 ||
        !contribution.agents.every((agent) => AGENTS.has(agent))
      ) {
        throw new Error("Invalid instruction agents");
      }
      if (
        typeof contribution.text !== "string" ||
        contribution.text.trim().length === 0
      ) {
        throw new Error("Plugin instructions must contain nonempty text");
      }
      instructions.push(contribution);
      return () => {
        const index = instructions.indexOf(contribution);
        if (index >= 0) instructions.splice(index, 1);
      };
    },
    registerTools(contribution) {
      if (
        !contribution ||
        !Array.isArray(contribution.agents) ||
        contribution.agents.length === 0 ||
        !contribution.agents.every((agent) => AGENTS.has(agent))
      ) {
        throw new Error("Invalid tool agents");
      }
      if (typeof contribution.create !== "function") {
        throw new Error("Plugin tools require a create factory");
      }
      toolContributions.push(contribution);
      return () => {
        const index = toolContributions.indexOf(contribution);
        if (index >= 0) toolContributions.splice(index, 1);
      };
    },
    handle(name, handler) {
      if (!OPERATION_ID.test(name) || typeof handler !== "function") {
        throw new Error("Invalid plugin operation id or handler");
      }
      if (handlers.has(name)) throw new Error(`Duplicate handler: ${name}`);
      handlers.set(name, handler);
      return () => {
        handlers.delete(name);
      };
    },
    events: {
      on(listener) {
        if (typeof listener !== "function") {
          throw new Error("Invalid plugin event listener");
        }
        appEventListeners.push(listener);
        return () => {
          const index = appEventListeners.indexOf(listener);
          if (index >= 0) appEventListeners.splice(index, 1);
        };
      },
      emit(topic, data) {
        if (!OPERATION_ID.test(topic)) {
          throw new Error("Invalid plugin notification topic");
        }
        notifications.push({ topic, data });
      },
    },
    async callOperation<T = unknown>(name: string, input?: unknown): Promise<T> {
      const handler = handlers.get(name);
      if (!handler) throw new Error(`Unknown operation: ${name}`);
      return (await handler(input)) as T;
    },
    createTools(toolCtx) {
      const contribution = toolContributions[toolContributions.length - 1];
      if (!contribution) throw new Error("No tool contribution registered");
      return contribution.create(toolCtx);
    },
    getTool(name, toolCtx) {
      const tools = mock.createTools(toolCtx);
      const tool = tools.find((item) => item.name === name);
      if (!tool) throw new Error(`Tool not found: ${name}`);
      return tool;
    },
    triggerEvent(event) {
      for (const listener of [...appEventListeners]) {
        listener(event);
      }
    },
    disposeByAbort() {
      controller.abort();
    },
  };

  return mock;
}
