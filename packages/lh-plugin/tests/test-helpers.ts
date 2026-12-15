import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { MaterialsIndexSchema } from "@t3-learnharness/core/schemas";
import type { SessionRequest } from "@t3-learnharness/core/schemas";
import {
  BridgeStore,
  type CreateRequestInput,
} from "@t3-learnharness/core/bridge-store";
import { VaultStore } from "@t3-learnharness/core/vault-store";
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
/* Learning fixture (vault + bridge + materials + project files)              */
/* -------------------------------------------------------------------------- */

export interface LearningFixture {
  rootDir: string;
  vaultDir: string;
  bridgeDir: string;
  dataDir: string;
  configPath: string;
  materialsDir: string;
  slidesPath: string;
  notesPath: string;
  projectRoot: string;
  projectFile: string;
  externalMaterialDir: string;
  externalMaterialFile: string;
  bridgeStore: BridgeStore;
  vaultStore: VaultStore;
}

export const LONG_PROJECT_SOURCE = Array.from(
  { length: 300 },
  (_value, index) =>
    `export const line${index + 1} = "${"x".repeat(70)}"; // line ${index + 1}`,
).join("\n");

export function setupLearningFixture(t: TestContext): LearningFixture {
  const rootDir = createTempDir(t, "lh-plugin-fixture");
  const vaultDir = path.join(rootDir, "vault");
  const bridgeDir = path.join(rootDir, "bridge");
  const dataDir = path.join(rootDir, "data");
  const configPath = path.join(rootDir, "config.json");

  setTestEnv(t, {
    T3_LH_CONFIG: configPath,
    T3_LH_VAULT_DIR: undefined,
    T3_LH_BRIDGE_DIR: undefined,
    T3_LH_DATA_DIR: undefined,
    LH_DATA_DIR: undefined,
  });
  writeFile(
    configPath,
    JSON.stringify(
      {
        vaultDir,
        bridgeDir,
        learnHarnessDataDir: dataDir,
      },
      null,
      2,
    ),
  );

  const materialsDir = path.join(rootDir, "materials");
  const slidesPath = path.join(materialsDir, "lecture3-slides.pdf");
  const notesPath = path.join(materialsDir, "lecture3-notes.md");
  writeFile(slidesPath, "%PDF-1.4\n% fake test fixture\n");
  writeFile(notesPath, "# Lecture 3\n\nArray indexing notes\n");

  const projectRoot = path.join(rootDir, "project");
  const projectFile = path.join(projectRoot, "src", "app.ts");
  writeFile(projectFile, LONG_PROJECT_SOURCE);

  const externalMaterialDir = path.join(rootDir, "external-materials");
  const externalMaterialFile = path.join(
    externalMaterialDir,
    "extra-notes.md",
  );
  writeFile(externalMaterialFile, "External material note about arrays.\n");

  const vaultStore = new VaultStore(vaultDir);
  const bridgeStore = new BridgeStore(bridgeDir);
  const now = new Date();
  const timestamp = now.toISOString();

  vaultStore.upsertCourse(
    {
      id: "cs101",
      code: "CS101",
      title: "Intro to Computer Science",
      term: "Fall 2026",
      language: { explanationLanguage: "en", terminologyLanguage: "en" },
      examStyle: "Closed-book written exam",
      materialRoots: [materialsDir],
      deadlines: [
        {
          id: "midterm",
          title: "Midterm exam",
          date: localDateString(now, 3),
          kind: "midterm",
        },
        {
          id: "final",
          title: "Final exam",
          date: localDateString(now, 10),
          kind: "final",
        },
      ],
    },
    {
      version: 1,
      courseId: "cs101",
      updatedAt: timestamp,
      units: [
        {
          id: "unit-1",
          title: "Foundations",
          description: "Core array and tree ideas",
          topics: [
            {
              id: "basics",
              title: "Basics",
              prerequisites: [],
              objectives: ["Explain variables"],
              status: "mastered",
              targetDepth: "working",
            },
            {
              id: "arrays",
              title: "Arrays",
              prerequisites: ["basics"],
              objectives: ["Analyze array indexing"],
              status: "in_progress",
              targetDepth: "exam_ready",
              materialRefs: [
                {
                  path: slidesPath,
                  label: "Lecture 3 slides",
                  pages: "3-5",
                  kind: "slides",
                },
              ],
              examWeight: 5,
              estimatedMinutes: 45,
            },
            {
              id: "trees",
              title: "Trees",
              prerequisites: ["arrays"],
              objectives: ["Traverse trees"],
              status: "needs_practice",
              targetDepth: "working",
            },
            {
              id: "graphs",
              title: "Graphs",
              prerequisites: ["basics"],
              objectives: ["Model graphs"],
              status: "not_started",
              targetDepth: "awareness",
            },
          ],
        },
      ],
    },
  );

  vaultStore.saveMaterialsIndex(
    "cs101",
    MaterialsIndexSchema.parse({
      version: 1,
      generatedAt: timestamp,
      roots: [materialsDir],
      entries: [
        {
          path: slidesPath,
          label: "lecture3-slides",
          kind: "slides",
          sizeBytes: 28,
          mtimeMs: now.getTime(),
          pageCount: 10,
          outline: [],
          headings: [
            { title: "Array indexing", level: 1, page: 3, endPage: 5 },
          ],
          sections: [
            {
              title: "Array indexing",
              level: 1,
              page: 3,
              endPage: 5,
              snippet:
                "Arrays store contiguous elements and index from zero.",
            },
          ],
          summarySnippets: [
            "Arrays store contiguous elements and index from zero.",
          ],
          lastIndexedAt: timestamp,
        },
        {
          path: notesPath,
          label: "lecture3-notes",
          kind: "notes",
          sizeBytes: 42,
          mtimeMs: now.getTime(),
          lineCount: 20,
          outline: [],
          headings: [
            {
              title: "Array indexing",
              level: 2,
              line: 5,
              endLine: 10,
              snippet: "Array indexing costs O(1) per access.",
            },
          ],
          sections: [
            {
              title: "Array indexing",
              level: 2,
              line: 5,
              endLine: 10,
              snippet: "Array indexing costs O(1) per access.",
            },
          ],
          summarySnippets: ["Array indexing costs O(1) per access."],
          lastIndexedAt: timestamp,
        },
      ],
      warnings: [],
    }),
  );

  return {
    rootDir,
    vaultDir,
    bridgeDir,
    dataDir,
    configPath,
    materialsDir,
    slidesPath,
    notesPath,
    projectRoot,
    projectFile,
    externalMaterialDir,
    externalMaterialFile,
    bridgeStore,
    vaultStore,
  };
}

export function createCurriculumRequest(
  fixture: LearningFixture,
  overrides: Partial<CreateRequestInput> = {},
): SessionRequest {
  return fixture.bridgeStore.createRequest({
    sourceType: "curriculum",
    mode: "teach",
    title: "Arrays deep dive",
    goal: "Understand array indexing and complexity",
    openingPrompt:
      "Teach me array indexing with examples from Lecture 3, then quiz me.",
    courseId: "cs101",
    topicId: "arrays",
    syllabusObjectives: ["Analyze array indexing"],
    examConstraints: "Closed-book exam; no calculators",
    materialRefs: [
      {
        path: fixture.slidesPath,
        label: "Lecture 3 slides",
        pages: "3-5",
        kind: "slides",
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
    id: "t3-curriculum-bridge",
    name: "T3 Curriculum Bridge",
    version: "0.1.0",
    minAppVersion: "0.8.0",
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
