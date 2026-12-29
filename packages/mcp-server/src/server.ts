import * as path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  getDefaultConfigFilePath,
  resolveConfig,
  saveUserConfig,
  type ConfigOverrides,
  type LearnHarnessConfig,
  type UserConfigFile,
} from "@t3-learnharness/core/config";
import {
  KeyFileSchema,
  MaterialRefSchema,
  SessionModeSchema,
  SessionSourceTypeSchema,
  SessionStatusSchema,
  normalizeLanguagePolicy,
  type GraphPropositionRef,
  type SessionMode,
} from "@t3-learnharness/core/schemas";
import {
  BridgeStore,
  type CreateRequestInput,
} from "@t3-learnharness/core/bridge-store";
import { isFilesystemRoot } from "@t3-learnharness/core/fs-utils";
import {
  getSessionDigest,
  listLearnHarnessChats,
  queryGraph,
  readGraph,
} from "@t3-learnharness/core/learnharness-reader";
import {
  MAX_OPENING_PROMPT_CHARS,
  buildSessionBrief,
  type SessionBriefInput,
} from "@t3-learnharness/core/prompt-builder";
import { focusOrLaunchLearnHarness, type LaunchResult } from "./launcher.js";

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

const PREVIEW_MAX_CHARS = 500;
const DEFAULT_DIGEST_MAX_CHARS = 6000;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function trimToUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function requireNonEmpty(value: unknown, fieldName: string): string {
  const trimmed = trimToUndefined(value);
  if (trimmed === undefined) {
    throw new Error(`${fieldName} is required and must be non-empty.`);
  }
  return trimmed;
}

function sliceText(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  if (maxChars === 1) return "…";
  return `${value.slice(0, maxChars - 1).trimEnd()}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toTextResult(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

function toErrorResult(error: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: errorMessage(error) }) }],
    isError: true,
  };
}

/* -------------------------------------------------------------------------- */
/* Context / dependency wiring                                                */
/* -------------------------------------------------------------------------- */

export interface ToolOptions {
  /** Environment used to resolve configuration (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Explicit config file path (takes precedence over `T3_LH_CONFIG`). */
  configFilePath?: string;
  /** Clock override for deterministic tests. */
  now?: () => Date;
  /** Launcher override for tests. */
  launchApp?: (exePath: string) => LaunchResult;
}

interface ToolContext {
  readonly env: NodeJS.ProcessEnv;
  readonly overrides: ConfigOverrides;
  readonly now: () => Date;
  resolveConfig(): LearnHarnessConfig;
  bridge(config: LearnHarnessConfig): BridgeStore;
  configFilePath(): string;
  launch(exePath: string): LaunchResult;
}

function createToolContext(
  overrides: ConfigOverrides,
  options: ToolOptions,
): ToolContext {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());

  return {
    env,
    overrides,
    now,
    resolveConfig() {
      return resolveConfig(overrides, {
        env,
        configFilePath: options.configFilePath,
      });
    },
    bridge(config) {
      return new BridgeStore(config.bridgeDir, { now });
    },
    configFilePath() {
      const candidate = options.configFilePath ?? env.T3_LH_CONFIG;
      const trimmed = typeof candidate === "string" ? candidate.trim() : "";
      return trimmed.length > 0 ? trimmed : getDefaultConfigFilePath(env);
    },
    launch(exePath) {
      const launcher = options.launchApp ?? focusOrLaunchLearnHarness;
      try {
        return launcher(exePath);
      } catch (error) {
        return {
          launched: false,
          note: `Failed to focus or launch LearnHarness: ${errorMessage(error)}`,
        };
      }
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Zod schemas                                                                */
/* -------------------------------------------------------------------------- */

const languagePolicyInputSchema = z
  .object({
    explanationLanguage: z.string().min(1).optional(),
    terminologyLanguage: z.string().min(1).optional(),
    notes: z.string().optional(),
  })
  .strict();

const projectContextInputSchema = z
  .object({
    projectName: z.string(),
    projectRoot: z.string(),
    repoSummary: z.string(),
    focusQuestion: z.string(),
    keyFiles: z.array(KeyFileSchema).optional(),
    architectureNotes: z.string().optional(),
    relatedConcepts: z.array(z.string()).optional(),
  })
  .strict();

const openSessionShape = {
  sourceType: SessionSourceTypeSchema.optional().describe(
    "Origin of the session: codebase or adhoc (defaults to codebase when projectContext is provided, otherwise adhoc).",
  ),
  mode: SessionModeSchema.optional().describe(
    "Session mode: teach or practice (defaults to teach).",
  ),
  title: z.string().optional().describe("Optional explicit session title."),
  goal: z
    .string()
    .min(1)
    .describe("What the learner wants to understand or practice."),
  openingPrompt: z
    .string()
    .optional()
    .describe(
      "Optional explicit opening prompt; overrides the generated session brief.",
    ),
  materialRefs: z.array(MaterialRefSchema).optional(),
  projectContext: projectContextInputSchema.optional(),
  graphNodeIds: z
    .array(z.string())
    .optional()
    .describe("Graph node ids to attach as graph propositions."),
  language: languagePolicyInputSchema.optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  estimatedMinutes: z.number().int().positive().optional(),
  createdByThread: z.string().optional(),
  focusApp: z
    .boolean()
    .optional()
    .describe("Focus or launch LearnHarness after queueing (default true)."),
} satisfies z.ZodRawShape;

const queueListShape = {
  status: SessionStatusSchema.optional(),
  projectName: z.string().min(1).optional(),
  sourceType: SessionSourceTypeSchema.optional(),
  mode: SessionModeSchema.optional(),
} satisfies z.ZodRawShape;

const queueCancelShape = {
  requestId: z.string().min(1),
} satisfies z.ZodRawShape;

const listSessionsShape = {
  projectName: z.string().min(1).optional(),
  compactionRiskOnly: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
} satisfies z.ZodRawShape;

const getSessionDigestShape = {
  chatId: z.string().min(1),
  maxChars: z.number().int().positive().optional(),
} satisfies z.ZodRawShape;

const queryGraphShape = {
  query: z.string().optional(),
  projectName: z.string().min(1).optional(),
  chatId: z.string().min(1).optional(),
  limit: z.number().int().min(0).max(200).optional(),
} satisfies z.ZodRawShape;

const configShape = {
  bridgeDir: z.string().min(1).optional(),
  learnHarnessDataDir: z.string().min(1).optional(),
  learnHarnessExePath: z.string().min(1).optional(),
  defaultExplanationLanguage: z.string().min(1).optional(),
  terminologyLanguage: z.string().min(1).optional(),
} satisfies z.ZodRawShape;

/* -------------------------------------------------------------------------- */
/* Graph proposition resolution                                               */
/* -------------------------------------------------------------------------- */

function readFirstString(
  record: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function resolveGraphPropositions(
  dataDir: string,
  ids: string[] | undefined,
): GraphPropositionRef[] {
  if (!ids || ids.length === 0) return [];
  const graph = readGraph(dataDir);
  const nodesById = new Map<string, Record<string, unknown>>();
  for (const node of graph.nodes) {
    if (typeof node.id === "string") nodesById.set(node.id, node);
  }

  const seen = new Set<string>();
  const propositions: GraphPropositionRef[] = [];
  for (const rawId of ids) {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (id.length === 0 || seen.has(id)) continue;
    const node = nodesById.get(id);
    if (!node) continue;
    seen.add(id);
    const properties = isRecord(node.properties) ? node.properties : {};
    const name =
      readFirstString(node, ["name", "title", "label"]) ??
      readFirstString(properties, ["name", "title", "label"]) ??
      id;
    const statement =
      readFirstString(node, ["statement", "description", "summary"]) ??
      readFirstString(properties, ["statement", "description", "summary"]) ??
      "";
    propositions.push({ id, name, statement });
  }
  return propositions;
}

/* -------------------------------------------------------------------------- */
/* Tool handlers                                                              */
/* -------------------------------------------------------------------------- */

async function handleOpenSession(
  input: z.output<z.ZodObject<typeof openSessionShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const config = ctx.resolveConfig();
  const bridge = ctx.bridge(config);

  const sourceType =
    input.sourceType ?? (input.projectContext !== undefined ? "codebase" : "adhoc");
  const mode: SessionMode = input.mode ?? "teach";
  const goal = requireNonEmpty(input.goal, "goal");

  if (input.projectContext !== undefined) {
    const trimmedRoot = input.projectContext.projectRoot.trim();
    if (!path.isAbsolute(trimmedRoot)) {
      throw new Error("projectContext.projectRoot must be an absolute path.");
    }
    if (isFilesystemRoot(trimmedRoot)) {
      throw new Error("projectContext.projectRoot cannot be a filesystem root.");
    }
  }

  const inputLanguage = input.language ?? {};
  const explanationLanguage =
    trimToUndefined(inputLanguage.explanationLanguage) ??
    trimToUndefined(config.defaultExplanationLanguage) ??
    "auto";
  const language = normalizeLanguagePolicy({
    explanationLanguage,
    terminologyLanguage: "en",
    ...(inputLanguage.notes !== undefined ? { notes: inputLanguage.notes } : {}),
  });

  const graphPropositions = resolveGraphPropositions(
    config.learnHarnessDataDir,
    input.graphNodeIds,
  );

  const briefInput: SessionBriefInput = {
    sourceType,
    mode,
    goal,
    language,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.projectContext !== undefined
      ? { projectContext: input.projectContext }
      : {}),
    ...(input.materialRefs !== undefined
      ? { materialRefs: input.materialRefs }
      : {}),
    ...(graphPropositions.length > 0 ? { graphPropositions } : {}),
    ...(input.estimatedMinutes !== undefined
      ? { estimatedMinutes: input.estimatedMinutes }
      : {}),
  };
  const brief = buildSessionBrief(briefInput);

  let openingPrompt = brief.openingPrompt;
  if (input.openingPrompt !== undefined) {
    const explicit = input.openingPrompt.trim();
    if (explicit.length === 0) {
      throw new Error("openingPrompt must be non-empty when provided.");
    }
    openingPrompt = sliceText(explicit, MAX_OPENING_PROMPT_CHARS);
  }

  const createdByThread = trimToUndefined(input.createdByThread);
  const requestInput: CreateRequestInput = {
    status: "pending",
    sourceType,
    mode,
    title: brief.title,
    goal: brief.goal,
    openingPrompt,
    language,
    ...(input.materialRefs !== undefined && input.materialRefs.length > 0
      ? { materialRefs: input.materialRefs }
      : {}),
    ...(input.projectContext !== undefined
      ? { projectContext: input.projectContext }
      : {}),
    ...(graphPropositions.length > 0 ? { graphPropositions } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.estimatedMinutes !== undefined
      ? { estimatedMinutes: input.estimatedMinutes }
      : {}),
    ...(createdByThread !== undefined ? { createdByThread } : {}),
  };
  const request = bridge.createRequest(requestInput);

  let launchNote: string;
  if (input.focusApp === false) {
    launchNote = "LearnHarness was not focused or launched (focusApp=false).";
  } else {
    launchNote = ctx.launch(config.learnHarnessExePath).note;
  }

  return {
    requestId: request.id,
    status: request.status,
    title: request.title,
    mode: request.mode,
    sourceType: request.sourceType,
    launchNote,
    promptPreview: sliceText(request.openingPrompt, PREVIEW_MAX_CHARS),
    nextStep: "Click 'Start Session' in LearnHarness -> T3 Study sidebar.",
  };
}

async function handleQueueList(
  input: z.output<z.ZodObject<typeof queueListShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const config = ctx.resolveConfig();
  const bridge = ctx.bridge(config);
  const projectName = trimToUndefined(input.projectName);
  const requests = bridge.listRequests({
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    ...(input.sourceType !== undefined
      ? { sourceType: input.sourceType }
      : {}),
    ...(input.mode !== undefined ? { mode: input.mode } : {}),
  });
  return { count: requests.length, requests };
}

async function handleQueueCancel(
  input: z.output<z.ZodObject<typeof queueCancelShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const requestId = requireNonEmpty(input.requestId, "requestId");
  const config = ctx.resolveConfig();
  const bridge = ctx.bridge(config);
  const existing = bridge.getRequest(requestId);
  if (!existing) {
    throw new Error(`Session request not found: ${requestId}`);
  }
  if (existing.status !== "pending") {
    throw new Error(
      `Cannot cancel session request "${requestId}" because its status is "${existing.status}". Only pending requests can be cancelled.`,
    );
  }
  const updated = bridge.updateRequestStatus(requestId, "cancelled");
  return {
    cancelled: true,
    requestId: updated.id,
    status: updated.status,
    request: updated,
  };
}

async function handleListSessions(
  input: z.output<z.ZodObject<typeof listSessionsShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const config = ctx.resolveConfig();
  const bridge = ctx.bridge(config);
  const projectName = trimToUndefined(input.projectName);
  const chats = listLearnHarnessChats(
    config.learnHarnessDataDir,
    bridge.readSessionsMap(),
  );

  let filtered = chats;
  if (projectName !== undefined) {
    const target = projectName.toLowerCase();
    filtered = filtered.filter(
      (chat) => chat.link?.projectName?.trim().toLowerCase() === target,
    );
  }
  if (input.compactionRiskOnly === true) {
    filtered = filtered.filter((chat) => chat.compactionRisk);
  }

  const total = filtered.length;
  const sessions =
    input.limit !== undefined ? filtered.slice(0, input.limit) : filtered;
  return {
    total,
    count: sessions.length,
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    sessions,
  };
}

async function handleGetSessionDigest(
  input: z.output<z.ZodObject<typeof getSessionDigestShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const chatId = requireNonEmpty(input.chatId, "chatId");
  const config = ctx.resolveConfig();
  const bridge = ctx.bridge(config);
  const sessionsMap = bridge.readSessionsMap();
  const digest = getSessionDigest(
    config.learnHarnessDataDir,
    chatId,
    sessionsMap,
    input.maxChars ?? DEFAULT_DIGEST_MAX_CHARS,
  );
  if (!digest) {
    throw new Error(`LearnHarness chat not found: ${chatId}`);
  }
  const graph = queryGraph(config.learnHarnessDataDir, sessionsMap, {
    chatId: digest.chatId,
  });
  return {
    ...digest,
    graphNodes: graph.nodes,
    graphChains: graph.chains,
    outcomes: digest.link?.outcomes ?? [],
    savedNotes: digest.link?.savedNotes ?? [],
  };
}

async function handleQueryGraph(
  input: z.output<z.ZodObject<typeof queryGraphShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const config = ctx.resolveConfig();
  const bridge = ctx.bridge(config);
  const query = trimToUndefined(input.query);
  const projectName = trimToUndefined(input.projectName);
  const chatId = trimToUndefined(input.chatId);
  return queryGraph(config.learnHarnessDataDir, bridge.readSessionsMap(), {
    ...(query !== undefined ? { query } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    ...(chatId !== undefined ? { chatId } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
}

async function handleConfig(
  input: z.output<z.ZodObject<typeof configShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  if (input.learnHarnessExePath !== undefined) {
    throw new Error(
      "learnHarnessExePath cannot be modified via MCP for security; set T3_LH_EXE_PATH or edit config.json directly.",
    );
  }

  const configFilePath = ctx.configFilePath();
  const updates: UserConfigFile = {};
  const bridgeDir = trimToUndefined(input.bridgeDir);
  if (bridgeDir !== undefined) {
    if (isFilesystemRoot(bridgeDir)) {
      throw new Error("bridgeDir cannot be a filesystem root.");
    }
    updates.bridgeDir = bridgeDir;
  }
  const learnHarnessDataDir = trimToUndefined(input.learnHarnessDataDir);
  if (learnHarnessDataDir !== undefined) {
    if (isFilesystemRoot(learnHarnessDataDir)) {
      throw new Error("learnHarnessDataDir cannot be a filesystem root.");
    }
    updates.learnHarnessDataDir = learnHarnessDataDir;
  }
  const defaultExplanationLanguage = trimToUndefined(
    input.defaultExplanationLanguage,
  );
  if (defaultExplanationLanguage !== undefined) {
    updates.defaultExplanationLanguage = defaultExplanationLanguage;
  }

  const wantsUpdate =
    Object.keys(updates).length > 0 || input.terminologyLanguage !== undefined;
  const saved: UserConfigFile = { ...updates, terminologyLanguage: "en" };
  let updated = false;
  if (wantsUpdate) {
    saveUserConfig(saved, configFilePath, ctx.env);
    updated = true;
  }

  const resolved = ctx.resolveConfig();
  const config = { ...resolved, terminologyLanguage: "en" };
  return {
    configFilePath,
    updated,
    config,
    ...(updated ? { saved } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Tool registry wrappers                                                     */
/* -------------------------------------------------------------------------- */

export type ToolHandler = (input: unknown) => Promise<CallToolResult>;

export interface ToolHandlers {
  learnharness_open_session: ToolHandler;
  learnharness_queue_list: ToolHandler;
  learnharness_queue_cancel: ToolHandler;
  learnharness_list_sessions: ToolHandler;
  learnharness_get_session_digest: ToolHandler;
  learnharness_query_graph: ToolHandler;
  learnharness_config: ToolHandler;
}

function defineTool<TShape extends z.ZodRawShape>(
  shape: TShape,
  ctx: ToolContext,
  handler: (
    input: z.output<z.ZodObject<TShape>>,
    ctx: ToolContext,
  ) => Promise<unknown> | unknown,
): ToolHandler {
  const schema = z.object(shape);
  return async (rawInput: unknown): Promise<CallToolResult> => {
    try {
      const parsed = schema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        const details = parsed.error.issues
          .map((issue) =>
            issue.path.length > 0
              ? `${issue.path.join(".")}: ${issue.message}`
              : issue.message,
          )
          .join("; ");
        return toErrorResult(new Error(`Invalid input: ${details}`));
      }
      return toTextResult(await handler(parsed.data, ctx));
    } catch (error) {
      return toErrorResult(error);
    }
  };
}

export function createToolHandlers(
  configOverrides: ConfigOverrides = {},
  options: ToolOptions = {},
): ToolHandlers {
  const ctx = createToolContext(configOverrides, options);
  return {
    learnharness_open_session: defineTool(openSessionShape, ctx, handleOpenSession),
    learnharness_queue_list: defineTool(queueListShape, ctx, handleQueueList),
    learnharness_queue_cancel: defineTool(
      queueCancelShape,
      ctx,
      handleQueueCancel,
    ),
    learnharness_list_sessions: defineTool(
      listSessionsShape,
      ctx,
      handleListSessions,
    ),
    learnharness_get_session_digest: defineTool(
      getSessionDigestShape,
      ctx,
      handleGetSessionDigest,
    ),
    learnharness_query_graph: defineTool(
      queryGraphShape,
      ctx,
      handleQueryGraph,
    ),
    learnharness_config: defineTool(configShape, ctx, handleConfig),
  };
}

/* -------------------------------------------------------------------------- */
/* MCP server                                                                 */
/* -------------------------------------------------------------------------- */

export const MCP_SERVER_NAME = "t3-learnharness-mcp";
export const MCP_SERVER_VERSION = "0.2.0";

export const TOOL_NAMES = [
  "learnharness_open_session",
  "learnharness_queue_list",
  "learnharness_queue_cancel",
  "learnharness_list_sessions",
  "learnharness_get_session_digest",
  "learnharness_query_graph",
  "learnharness_config",
] as const;

export function createMcpServer(
  configOverrides: ConfigOverrides = {},
  options: ToolOptions = {},
): McpServer {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });
  const handlers = createToolHandlers(configOverrides, options);

  server.registerTool(
    "learnharness_open_session",
    {
      description:
        "Queue a pending LearnHarness study session request (confirmation-gated; never auto-started) from codebase context or an ad-hoc goal, optionally enriched with reference files and knowledge-graph nodes.",
      inputSchema: openSessionShape,
    },
    handlers.learnharness_open_session,
  );
  server.registerTool(
    "learnharness_queue_list",
    {
      description: "List queued LearnHarness session requests with optional filters.",
      inputSchema: queueListShape,
    },
    handlers.learnharness_queue_list,
  );
  server.registerTool(
    "learnharness_queue_cancel",
    {
      description: "Cancel a pending LearnHarness session request.",
      inputSchema: queueCancelShape,
    },
    handlers.learnharness_queue_cancel,
  );
  server.registerTool(
    "learnharness_list_sessions",
    {
      description:
        "List LearnHarness chats with session links, optionally filtered by projectName or compaction risk.",
      inputSchema: listSessionsShape,
    },
    handlers.learnharness_list_sessions,
  );
  server.registerTool(
    "learnharness_get_session_digest",
    {
      description:
        "Get a bounded digest of a LearnHarness chat, enriched with attributed graph nodes, recorded outcomes, and takeaways saved for T3 Code.",
      inputSchema: getSessionDigestShape,
    },
    handlers.learnharness_get_session_digest,
  );
  server.registerTool(
    "learnharness_query_graph",
    {
      description:
        "Query the LearnHarness knowledge graph with project and chat attribution.",
      inputSchema: queryGraphShape,
    },
    handlers.learnharness_query_graph,
  );
  server.registerTool(
    "learnharness_config",
    {
      description:
        "Read resolved LearnHarness bridge config and config file path, optionally updating user config settings while keeping terminology pinned to English. learnHarnessExePath is read-only via MCP.",
      inputSchema: configShape,
    },
    handlers.learnharness_config,
  );

  return server;
}
