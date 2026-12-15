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
  DeadlineSchema,
  KeyFileSchema,
  MaterialKindSchema,
  MaterialRefSchema,
  SessionModeSchema,
  SessionSourceTypeSchema,
  SessionStatusSchema,
  SyllabusUnitSchema,
  TargetDepthSchema,
  TopicStatusSchema,
  normalizeLanguagePolicy,
  type CourseConfig,
  type GraphPropositionRef,
  type MaterialRef,
  type SessionMode,
  type SyllabusInput,
  type Topic,
} from "@t3-learnharness/core/schemas";
import {
  BridgeStore,
  type CreateRequestInput,
} from "@t3-learnharness/core/bridge-store";
import {
  VaultStore,
  assertValidCourseSlug,
  type TopicPatch,
} from "@t3-learnharness/core/vault-store";
import {
  indexCourseMaterials,
  searchMaterialsIndex,
  type MaterialSearchResult,
} from "@t3-learnharness/core/material-indexer";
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
const MAX_RECOMMENDATIONS_PER_COURSE = 3;
const DEFAULT_RECOMMENDED_MINUTES = 30;
const MIN_RECOMMENDED_MINUTES = 10;
const MAX_RECOMMENDED_MINUTES = 90;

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
  /** Working directory hint for config resolution. */
  cwd?: string;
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
  vault(config: LearnHarnessConfig): VaultStore;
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
        cwd: options.cwd,
        configFilePath: options.configFilePath,
      });
    },
    vault(config) {
      return new VaultStore(config.vaultDir, { now });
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

const syllabusInputSchema = z
  .object({
    version: z.literal(1).optional(),
    updatedAt: z.string().optional(),
    units: z.array(SyllabusUnitSchema).optional(),
  })
  .strict();

const openSessionShape = {
  sourceType: SessionSourceTypeSchema.describe(
    "Origin of the session: curriculum, codebase, or adhoc.",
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
  courseId: z.string().min(1).optional().describe("Vault course slug."),
  topicId: z
    .string()
    .min(1)
    .optional()
    .describe("Syllabus topic id inside the course."),
  syllabusObjectives: z.array(z.string()).optional(),
  examConstraints: z.string().optional(),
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
  courseId: z.string().min(1).optional(),
  sourceType: SessionSourceTypeSchema.optional(),
  mode: SessionModeSchema.optional(),
} satisfies z.ZodRawShape;

const queueCancelShape = {
  requestId: z.string().min(1),
} satisfies z.ZodRawShape;

const listSessionsShape = {
  courseId: z.string().min(1).optional(),
  compactionRiskOnly: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
} satisfies z.ZodRawShape;

const getSessionDigestShape = {
  chatId: z.string().min(1),
  maxChars: z.number().int().positive().optional(),
} satisfies z.ZodRawShape;

const queryGraphShape = {
  query: z.string().optional(),
  courseId: z.string().min(1).optional(),
  topicId: z.string().min(1).optional(),
  chatId: z.string().min(1).optional(),
  limit: z.number().int().min(0).max(200).optional(),
} satisfies z.ZodRawShape;

const curriculumOverviewShape = {
  withinDays: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Only include deadlines within this many days (default: all)."),
} satisfies z.ZodRawShape;

const getCourseShape = {
  courseId: z.string().min(1),
} satisfies z.ZodRawShape;

const upsertCourseShape = {
  courseId: z.string().min(1).optional(),
  id: z.string().min(1).optional().describe("Alias for courseId."),
  code: z.string().optional(),
  title: z.string().optional(),
  term: z.string().optional(),
  language: languagePolicyInputSchema.optional(),
  examStyle: z.string().optional(),
  materialRoots: z.array(z.string()).optional(),
  deadlines: z.array(DeadlineSchema).optional(),
  notes: z.string().optional(),
  syllabus: syllabusInputSchema.optional(),
} satisfies z.ZodRawShape;

const updateTopicShape = {
  courseId: z.string().min(1),
  topicId: z.string().min(1),
  status: TopicStatusSchema.optional(),
  notes: z.string().optional(),
  objectives: z.array(z.string()).optional(),
  materialRefs: z.array(MaterialRefSchema).optional(),
  targetDepth: TargetDepthSchema.optional(),
  examWeight: z.number().optional(),
  estimatedMinutes: z.number().int().positive().optional(),
  linkedChatIds: z.array(z.string()).optional(),
} satisfies z.ZodRawShape;

const indexMaterialsShape = {
  courseId: z.string().min(1),
  roots: z
    .array(z.string().min(1))
    .optional()
    .describe("Optional roots override; defaults to course.materialRoots."),
  maxFiles: z.number().int().positive().optional(),
  maxDepth: z.number().int().min(0).optional(),
  maxPdfPages: z.number().int().positive().optional(),
} satisfies z.ZodRawShape;

const searchMaterialsShape = {
  query: z.string().min(1),
  courseId: z.string().min(1).optional(),
  limit: z.number().int().positive().max(100).optional(),
  kind: z
    .union([MaterialKindSchema, z.array(MaterialKindSchema)])
    .optional(),
} satisfies z.ZodRawShape;

const configShape = {
  vaultDir: z.string().min(1).optional(),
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

function findTopicInSyllabus(
  syllabus: NonNullable<ReturnType<VaultStore["getSyllabus"]>>,
  topicId: string,
): { topic: Topic; unit: NonNullable<typeof syllabus.units>[number] } | null {
  for (const unit of syllabus.units) {
    const topic = unit.topics.find((item) => item.id === topicId);
    if (topic) return { topic, unit };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Tool handlers                                                              */
/* -------------------------------------------------------------------------- */

async function handleOpenSession(
  input: z.output<z.ZodObject<typeof openSessionShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const config = ctx.resolveConfig();
  const vault = ctx.vault(config);
  const bridge = ctx.bridge(config);

  const sourceType = input.sourceType;
  const mode: SessionMode = input.mode ?? "teach";
  const goal = requireNonEmpty(input.goal, "goal");
  const courseIdInput = trimToUndefined(input.courseId);
  const topicIdInput = trimToUndefined(input.topicId);

  if (topicIdInput !== undefined && courseIdInput === undefined) {
    throw new Error("topicId requires courseId.");
  }
  if (input.projectContext !== undefined) {
    const trimmedRoot = input.projectContext.projectRoot.trim();
    if (!path.isAbsolute(trimmedRoot)) {
      throw new Error("projectContext.projectRoot must be an absolute path.");
    }
    if (isFilesystemRoot(trimmedRoot)) {
      throw new Error("projectContext.projectRoot cannot be a filesystem root.");
    }
  }

  let course: CourseConfig | undefined;
  let topic: Topic | undefined;
  let unit: NonNullable<ReturnType<VaultStore["getSyllabus"]>>["units"][number] | undefined;

  if (courseIdInput !== undefined) {
    const foundCourse = vault.getCourse(courseIdInput);
    if (!foundCourse) {
      throw new Error(`Course not found: ${courseIdInput}`);
    }
    course = foundCourse;
    if (topicIdInput !== undefined) {
      const syllabus = vault.getSyllabus(courseIdInput);
      if (!syllabus) {
        throw new Error(`Syllabus not found for course: ${courseIdInput}`);
      }
      const found = findTopicInSyllabus(syllabus, topicIdInput);
      if (!found) {
        throw new Error(
          `Topic "${topicIdInput}" not found in syllabus for course "${courseIdInput}"`,
        );
      }
      topic = found.topic;
      unit = found.unit;
    }
  }

  const courseId = course?.id ?? courseIdInput;
  const topicId = topic?.id ?? topicIdInput;

  const inputLanguage = input.language ?? {};
  const courseLanguage = course?.language;
  const explanationLanguage =
    trimToUndefined(inputLanguage.explanationLanguage) ??
    (courseLanguage && courseLanguage.explanationLanguage !== "auto"
      ? courseLanguage.explanationLanguage
      : undefined) ??
    trimToUndefined(config.defaultExplanationLanguage) ??
    "auto";
  const languageNotes = inputLanguage.notes ?? courseLanguage?.notes;
  const language = normalizeLanguagePolicy({
    explanationLanguage,
    terminologyLanguage: "en",
    ...(languageNotes !== undefined ? { notes: languageNotes } : {}),
  });

  const objectiveSource =
    input.syllabusObjectives !== undefined
      ? input.syllabusObjectives
      : topic?.objectives;
  const syllabusObjectives =
    objectiveSource !== undefined
      ? objectiveSource
          .map((objective) => objective.trim())
          .filter((objective) => objective.length > 0)
      : undefined;

  const materialRefs: MaterialRef[] | undefined =
    input.materialRefs !== undefined
      ? input.materialRefs
      : topic?.materialRefs;
  const examConstraints =
    trimToUndefined(input.examConstraints) ??
    trimToUndefined(course?.examStyle);
  const estimatedMinutes =
    input.estimatedMinutes ?? topic?.estimatedMinutes;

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
    ...(course !== undefined ? { course } : {}),
    ...(topic !== undefined ? { topic } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(courseId !== undefined ? { courseId } : {}),
    ...(topicId !== undefined ? { topicId } : {}),
    ...(syllabusObjectives !== undefined ? { syllabusObjectives } : {}),
    ...(examConstraints !== undefined ? { examConstraints } : {}),
    ...(materialRefs !== undefined ? { materialRefs } : {}),
    ...(graphPropositions.length > 0 ? { graphPropositions } : {}),
    ...(estimatedMinutes !== undefined ? { estimatedMinutes } : {}),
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
    ...(courseId !== undefined ? { courseId } : {}),
    ...(topicId !== undefined ? { topicId } : {}),
    ...(syllabusObjectives !== undefined && syllabusObjectives.length > 0
      ? { syllabusObjectives }
      : {}),
    ...(examConstraints !== undefined ? { examConstraints } : {}),
    ...(materialRefs !== undefined && materialRefs.length > 0
      ? { materialRefs }
      : {}),
    ...(input.projectContext !== undefined
      ? { projectContext: input.projectContext }
      : {}),
    ...(graphPropositions.length > 0 ? { graphPropositions } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(estimatedMinutes !== undefined ? { estimatedMinutes } : {}),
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
  const courseId = trimToUndefined(input.courseId);
  const requests = bridge.listRequests({
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(courseId !== undefined ? { courseId } : {}),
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
  const courseId = trimToUndefined(input.courseId);
  const chats = listLearnHarnessChats(
    config.learnHarnessDataDir,
    bridge.readSessionsMap(),
  );

  let filtered = chats;
  if (courseId !== undefined) {
    filtered = filtered.filter((chat) => chat.link?.courseId === courseId);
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
  };
}

async function handleQueryGraph(
  input: z.output<z.ZodObject<typeof queryGraphShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const config = ctx.resolveConfig();
  const bridge = ctx.bridge(config);
  const query = trimToUndefined(input.query);
  const courseId = trimToUndefined(input.courseId);
  const topicId = trimToUndefined(input.topicId);
  const chatId = trimToUndefined(input.chatId);
  return queryGraph(config.learnHarnessDataDir, bridge.readSessionsMap(), {
    ...(query !== undefined ? { query } : {}),
    ...(courseId !== undefined ? { courseId } : {}),
    ...(topicId !== undefined ? { topicId } : {}),
    ...(chatId !== undefined ? { chatId } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
}

interface StudyRecommendation {
  courseId: string;
  courseCode?: string;
  courseTitle: string;
  topicId: string;
  topicTitle: string;
  status: Topic["status"];
  targetDepth: Topic["targetDepth"];
  mode: SessionMode;
  priority: "low" | "normal" | "high";
  estimatedMinutes: number;
  examWeight?: number;
  reason: string;
}

function buildRecommendation(
  course: CourseConfig,
  topic: Topic,
): StudyRecommendation {
  const rawMinutes = topic.estimatedMinutes ?? DEFAULT_RECOMMENDED_MINUTES;
  const estimatedMinutes = Math.max(
    MIN_RECOMMENDED_MINUTES,
    Math.min(MAX_RECOMMENDED_MINUTES, Math.round(rawMinutes)),
  );
  const mode: SessionMode =
    topic.status === "needs_practice" ? "practice" : "teach";
  let priority: "low" | "normal" | "high" = "normal";
  if (
    topic.status === "needs_practice" ||
    (topic.examWeight !== undefined && topic.examWeight >= 4)
  ) {
    priority = "high";
  }
  let reason = "Next eligible topic based on prerequisites and exam weight.";
  if (topic.status === "needs_practice") {
    reason = "Needs practice based on recent session evidence.";
  } else if (topic.status === "in_progress") {
    reason = "Continue an in-progress topic.";
  }
  return {
    courseId: course.id,
    ...(course.code !== undefined ? { courseCode: course.code } : {}),
    courseTitle: course.title,
    topicId: topic.id,
    topicTitle: topic.title,
    status: topic.status,
    targetDepth: topic.targetDepth,
    mode,
    priority,
    estimatedMinutes,
    ...(topic.examWeight !== undefined ? { examWeight: topic.examWeight } : {}),
    reason,
  };
}

async function handleCurriculumOverview(
  input: z.output<z.ZodObject<typeof curriculumOverviewShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const config = ctx.resolveConfig();
  const vault = ctx.vault(config);
  const bridge = ctx.bridge(config);
  const sessionsMap = bridge.readSessionsMap();
  const courses = vault.listCourses();
  const chats = listLearnHarnessChats(config.learnHarnessDataDir, sessionsMap);
  const compactionRiskChats = chats
    .filter((chat) => chat.compactionRisk)
    .map((chat) => ({
      chatId: chat.id,
      title: chat.title,
      updatedAt: chat.updatedAt,
      messageCount: chat.messageCount,
      fileBytes: chat.fileBytes,
      compactionReasons: chat.compactionReasons,
      ...(chat.link?.courseId !== undefined
        ? { courseId: chat.link.courseId }
        : {}),
      ...(chat.link?.topicId !== undefined
        ? { topicId: chat.link.topicId }
        : {}),
    }));

  const pendingRequests = bridge.listRequests({ status: "pending" });
  const upcomingDeadlines = vault.getUpcomingDeadlines(input.withinDays);
  const recommendations: StudyRecommendation[] = [];

  const courseSummaries = courses.map((course) => {
    const syllabus = vault.getSyllabus(course.id);
    const mastery = {
      total: 0,
      not_started: 0,
      in_progress: 0,
      needs_practice: 0,
      mastered: 0,
    };
    for (const unit of syllabus?.units ?? []) {
      for (const topic of unit.topics) {
        mastery.total += 1;
        mastery[topic.status] += 1;
      }
    }
    const graph = queryGraph(config.learnHarnessDataDir, sessionsMap, {
      courseId: course.id,
      limit: 200,
    });
    const recommendedTopics = vault
      .recommendNextTopics(course.id)
      .slice(0, MAX_RECOMMENDATIONS_PER_COURSE);
    const courseRecommendations = recommendedTopics.map((topic) =>
      buildRecommendation(course, topic),
    );
    recommendations.push(...courseRecommendations);
    return {
      id: course.id,
      title: course.title,
      ...(course.code !== undefined ? { code: course.code } : {}),
      ...(course.term !== undefined ? { term: course.term } : {}),
      mastery,
      graphNodeCount: graph.totalMatched,
      materialsIndexed: vault.getMaterialsIndex(course.id)?.entries.length ?? 0,
      recommendedTopicIds: recommendedTopics.map((topic) => topic.id),
      recommendations: courseRecommendations,
    };
  });

  const totals = {
    courses: courses.length,
    topics: courseSummaries.reduce(
      (sum, course) => sum + course.mastery.total,
      0,
    ),
    mastered: courseSummaries.reduce(
      (sum, course) => sum + course.mastery.mastered,
      0,
    ),
    graphNodesAcrossCourses: courseSummaries.reduce(
      (sum, course) => sum + course.graphNodeCount,
      0,
    ),
    compactionRiskChats: compactionRiskChats.length,
    pendingQueue: pendingRequests.length,
  };

  return {
    generatedAt: ctx.now().toISOString(),
    withinDays: input.withinDays ?? null,
    courses: courseSummaries,
    upcomingDeadlines,
    recommendations,
    compactionRiskChats,
    pendingQueueCount: pendingRequests.length,
    totals,
  };
}

async function handleGetCourse(
  input: z.output<z.ZodObject<typeof getCourseShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const courseId = requireNonEmpty(input.courseId, "courseId");
  const config = ctx.resolveConfig();
  const vault = ctx.vault(config);
  const bridge = ctx.bridge(config);
  const course = vault.getCourse(courseId);
  if (!course) {
    throw new Error(`Course not found: ${courseId}`);
  }
  const syllabus = vault.getSyllabus(courseId);
  const index = vault.getMaterialsIndex(courseId);
  const linkedSessions = bridge.getSessionsForCourse(courseId);
  const graph = queryGraph(
    config.learnHarnessDataDir,
    bridge.readSessionsMap(),
    { courseId, limit: 200 },
  );

  const countsByKind: Record<string, number> = {};
  if (index) {
    for (const entry of index.entries) {
      countsByKind[entry.kind] = (countsByKind[entry.kind] ?? 0) + 1;
    }
  }
  const materialsIndexSummary = {
    exists: index !== null,
    entryCount: index?.entries.length ?? 0,
    pdfCount: index
      ? index.entries.filter(
          (entry) =>
            entry.kind === "pdf" ||
            entry.pageCount !== undefined ||
            entry.path.toLowerCase().endsWith(".pdf"),
        ).length
      : 0,
    countsByKind,
    roots: index?.roots ?? [],
    lastGeneratedAt: index?.generatedAt ?? null,
    warningCount: index?.warnings.length ?? 0,
    warnings: index?.warnings ?? [],
  };

  let unitCount = 0;
  let topicCount = 0;
  for (const unit of syllabus?.units ?? []) {
    unitCount += 1;
    topicCount += unit.topics.length;
  }

  return {
    courseId,
    course,
    syllabus,
    materialsIndexSummary,
    linkedSessions,
    graphNodeCount: graph.totalMatched,
    unitCount,
    topicCount,
  };
}

async function handleUpsertCourse(
  input: z.output<z.ZodObject<typeof upsertCourseShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const rawCourseId =
    trimToUndefined(input.courseId) ?? trimToUndefined(input.id);
  if (rawCourseId === undefined) {
    throw new Error("courseId is required.");
  }
  const courseId = assertValidCourseSlug(rawCourseId);
  const config = ctx.resolveConfig();
  const vault = ctx.vault(config);
  const existing = vault.getCourse(courseId);

  const title =
    input.title !== undefined ? input.title.trim() : existing?.title;
  if (!title) {
    throw new Error(`title is required when creating course "${courseId}".`);
  }

  const language = normalizeLanguagePolicy({
    ...(existing?.language ?? {}),
    ...(input.language ?? {}),
    terminologyLanguage: "en",
  });

  if (input.materialRoots !== undefined) {
    for (const rawRoot of input.materialRoots) {
      const trimmed = rawRoot.trim();
      if (trimmed.length === 0) continue;
      const resolved = path.isAbsolute(trimmed)
        ? trimmed
        : path.resolve(config.vaultDir, trimmed);
      if (isFilesystemRoot(trimmed) || isFilesystemRoot(resolved)) {
        throw new Error(
          `materialRoots entry "${rawRoot}" cannot be a filesystem root.`,
        );
      }
    }
  }

  const courseConfig = {
    id: courseId,
    ...(input.code !== undefined
      ? { code: input.code }
      : existing?.code !== undefined
        ? { code: existing.code }
        : {}),
    title,
    ...(input.term !== undefined
      ? { term: input.term }
      : existing?.term !== undefined
        ? { term: existing.term }
        : {}),
    language,
    ...(input.examStyle !== undefined
      ? { examStyle: input.examStyle }
      : existing?.examStyle !== undefined
        ? { examStyle: existing.examStyle }
        : {}),
    materialRoots: input.materialRoots ?? existing?.materialRoots ?? [],
    deadlines: input.deadlines ?? existing?.deadlines ?? [],
    ...(input.notes !== undefined
      ? { notes: input.notes }
      : existing?.notes !== undefined
        ? { notes: existing.notes }
        : {}),
  };

  let syllabusInput: SyllabusInput | undefined;
  if (input.syllabus !== undefined) {
    syllabusInput = {
      version: 1,
      courseId,
      updatedAt: input.syllabus.updatedAt ?? ctx.now().toISOString(),
      units: input.syllabus.units ?? [],
    };
  }

  const saved = vault.upsertCourse(courseConfig, syllabusInput);
  return {
    courseId,
    created: existing === null,
    course: saved,
    syllabus: vault.getSyllabus(courseId),
    syllabusSaved: syllabusInput !== undefined,
  };
}

async function handleUpdateTopic(
  input: z.output<z.ZodObject<typeof updateTopicShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const courseId = requireNonEmpty(input.courseId, "courseId");
  const topicId = requireNonEmpty(input.topicId, "topicId");
  const config = ctx.resolveConfig();
  const vault = ctx.vault(config);

  const patch: TopicPatch = {};
  if (input.status !== undefined) patch.status = input.status;
  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.objectives !== undefined) patch.objectives = input.objectives;
  if (input.materialRefs !== undefined) patch.materialRefs = input.materialRefs;
  if (input.targetDepth !== undefined) patch.targetDepth = input.targetDepth;
  if (input.examWeight !== undefined) patch.examWeight = input.examWeight;
  if (input.estimatedMinutes !== undefined) {
    patch.estimatedMinutes = input.estimatedMinutes;
  }
  if (input.linkedChatIds !== undefined) {
    patch.linkedChatIds = input.linkedChatIds;
  }

  const updatedFields = Object.keys(patch);
  if (updatedFields.length === 0) {
    throw new Error("Provide at least one topic field to update.");
  }

  const updated = vault.updateTopic(courseId, topicId, patch);
  return {
    courseId,
    topicId,
    updatedFields,
    topic: updated,
  };
}

async function handleIndexMaterials(
  input: z.output<z.ZodObject<typeof indexMaterialsShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const courseId = requireNonEmpty(input.courseId, "courseId");
  const config = ctx.resolveConfig();
  const vault = ctx.vault(config);
  const course = vault.getCourse(courseId);
  if (!course) {
    throw new Error(`Course not found: ${courseId}`);
  }

  const configuredRoots =
    input.roots !== undefined && input.roots.length > 0
      ? input.roots
      : course.materialRoots;
  const roots: string[] = [];
  for (const rawRoot of configuredRoots) {
    const trimmed = rawRoot.trim();
    if (trimmed.length === 0) continue;
    const resolved = path.isAbsolute(trimmed)
      ? trimmed
      : path.resolve(config.vaultDir, trimmed);
    if (isFilesystemRoot(trimmed) || isFilesystemRoot(resolved)) {
      throw new Error(
        `Material root "${rawRoot}" cannot be a filesystem root.`,
      );
    }
    roots.push(resolved);
  }

  const index = await indexCourseMaterials(roots, {
    now: ctx.now,
    ...(input.maxFiles !== undefined ? { maxFiles: input.maxFiles } : {}),
    ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
    ...(input.maxPdfPages !== undefined
      ? { maxPdfPages: input.maxPdfPages }
      : {}),
  });
  const saved = vault.saveMaterialsIndex(courseId, index);

  const countsByKind: Record<string, number> = {};
  for (const entry of saved.entries) {
    countsByKind[entry.kind] = (countsByKind[entry.kind] ?? 0) + 1;
  }
  return {
    courseId,
    filesIndexed: saved.entries.length,
    entryCount: saved.entries.length,
    pdfCount: saved.entries.filter(
      (entry) =>
        entry.kind === "pdf" ||
        entry.pageCount !== undefined ||
        entry.path.toLowerCase().endsWith(".pdf"),
    ).length,
    countsByKind,
    roots: saved.roots,
    generatedAt: saved.generatedAt,
    warningCount: saved.warnings.length,
    warnings: saved.warnings,
  };
}

async function handleSearchMaterials(
  input: z.output<z.ZodObject<typeof searchMaterialsShape>>,
  ctx: ToolContext,
): Promise<unknown> {
  const query = requireNonEmpty(input.query, "query");
  const config = ctx.resolveConfig();
  const vault = ctx.vault(config);
  const limit = input.limit ?? 10;
  const courseId = trimToUndefined(input.courseId);

  let courses: CourseConfig[];
  if (courseId !== undefined) {
    const course = vault.getCourse(courseId);
    if (!course) {
      throw new Error(`Course not found: ${courseId}`);
    }
    courses = [course];
  } else {
    courses = vault.listCourses();
  }

  const skippedCourses: Array<{ courseId: string; reason: string }> = [];
  const allResults: Array<
    MaterialSearchResult & { courseId: string; courseTitle: string }
  > = [];
  for (const course of courses) {
    const index = vault.getMaterialsIndex(course.id);
    if (!index) {
      skippedCourses.push({
        courseId: course.id,
        reason: "No materials index found.",
      });
      continue;
    }
    const found = searchMaterialsIndex(index, query, {
      limit,
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
    });
    for (const result of found) {
      allResults.push({
        courseId: course.id,
        courseTitle: course.title,
        ...result,
      });
    }
  }

  allResults.sort(
    (a, b) =>
      b.score - a.score ||
      a.courseId.localeCompare(b.courseId) ||
      a.path.localeCompare(b.path),
  );
  const results = allResults.slice(0, limit);
  return {
    query,
    searchedCourseIds: courses.map((course) => course.id),
    totalMatches: allResults.length,
    count: results.length,
    results,
    skippedCourses,
  };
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
  const vaultDir = trimToUndefined(input.vaultDir);
  if (vaultDir !== undefined) {
    if (isFilesystemRoot(vaultDir)) {
      throw new Error("vaultDir cannot be a filesystem root.");
    }
    updates.vaultDir = vaultDir;
  }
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
  curriculum_overview: ToolHandler;
  curriculum_get_course: ToolHandler;
  curriculum_upsert_course: ToolHandler;
  curriculum_update_topic: ToolHandler;
  curriculum_index_materials: ToolHandler;
  curriculum_search_materials: ToolHandler;
  curriculum_config: ToolHandler;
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
    curriculum_overview: defineTool(
      curriculumOverviewShape,
      ctx,
      handleCurriculumOverview,
    ),
    curriculum_get_course: defineTool(
      getCourseShape,
      ctx,
      handleGetCourse,
    ),
    curriculum_upsert_course: defineTool(
      upsertCourseShape,
      ctx,
      handleUpsertCourse,
    ),
    curriculum_update_topic: defineTool(
      updateTopicShape,
      ctx,
      handleUpdateTopic,
    ),
    curriculum_index_materials: defineTool(
      indexMaterialsShape,
      ctx,
      handleIndexMaterials,
    ),
    curriculum_search_materials: defineTool(
      searchMaterialsShape,
      ctx,
      handleSearchMaterials,
    ),
    curriculum_config: defineTool(configShape, ctx, handleConfig),
  };
}

/* -------------------------------------------------------------------------- */
/* MCP server                                                                 */
/* -------------------------------------------------------------------------- */

export const MCP_SERVER_NAME = "t3-learnharness-mcp";
export const MCP_SERVER_VERSION = "0.1.0";

export const TOOL_NAMES = [
  "learnharness_open_session",
  "learnharness_queue_list",
  "learnharness_queue_cancel",
  "learnharness_list_sessions",
  "learnharness_get_session_digest",
  "learnharness_query_graph",
  "curriculum_overview",
  "curriculum_get_course",
  "curriculum_upsert_course",
  "curriculum_update_topic",
  "curriculum_index_materials",
  "curriculum_search_materials",
  "curriculum_config",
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
        "Queue a pending LearnHarness study session request (confirmation-gated; never auto-started) enriched from the vault, optional project context, and graph nodes.",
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
        "List LearnHarness chats with session links, optionally filtered by course or compaction risk.",
      inputSchema: listSessionsShape,
    },
    handlers.learnharness_list_sessions,
  );
  server.registerTool(
    "learnharness_get_session_digest",
    {
      description:
        "Get a bounded digest of a LearnHarness chat, enriched with attributed graph nodes and recorded outcomes.",
      inputSchema: getSessionDigestShape,
    },
    handlers.learnharness_get_session_digest,
  );
  server.registerTool(
    "learnharness_query_graph",
    {
      description:
        "Query the LearnHarness knowledge graph with course/topic/chat attribution.",
      inputSchema: queryGraphShape,
    },
    handlers.learnharness_query_graph,
  );
  server.registerTool(
    "curriculum_overview",
    {
      description:
        "Macro dashboard: courses with mastery counts, graph node counts, deadlines, compaction-risk chats, pending queue count, and recommended bounded study sessions.",
      inputSchema: curriculumOverviewShape,
    },
    handlers.curriculum_overview,
  );
  server.registerTool(
    "curriculum_get_course",
    {
      description:
        "Get a course config, syllabus, materials index summary, linked sessions, and course-attributed graph node count.",
      inputSchema: getCourseShape,
    },
    handlers.curriculum_get_course,
  );
  server.registerTool(
    "curriculum_upsert_course",
    {
      description:
        "Create or update a course config and optional syllabus, validating the slug and pinning technical terminology to English.",
      inputSchema: upsertCourseShape,
    },
    handlers.curriculum_upsert_course,
  );
  server.registerTool(
    "curriculum_update_topic",
    {
      description:
        "Update a syllabus topic's status, notes, objectives, material refs, target depth, exam weight, estimated minutes, or linked chats.",
      inputSchema: updateTopicShape,
    },
    handlers.curriculum_update_topic,
  );
  server.registerTool(
    "curriculum_index_materials",
    {
      description:
        "Index a course's material roots (or an explicit roots override) and save materials-index.json with summary stats.",
      inputSchema: indexMaterialsShape,
    },
    handlers.curriculum_index_materials,
  );
  server.registerTool(
    "curriculum_search_materials",
    {
      description:
        "Search indexed course materials across one course or all courses.",
      inputSchema: searchMaterialsShape,
    },
    handlers.curriculum_search_materials,
  );
  server.registerTool(
    "curriculum_config",
    {
      description:
        "Read resolved LearnHarness config and config file path, optionally updating user config settings while keeping terminology pinned to English. learnHarnessExePath is read-only via MCP.",
      inputSchema: configShape,
    },
    handlers.curriculum_config,
  );

  return server;
}
