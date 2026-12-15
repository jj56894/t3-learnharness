import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* Shared primitives                                                          */
/* -------------------------------------------------------------------------- */

export const MaterialKindSchema = z.enum([
  "pdf",
  "slides",
  "notes",
  "exam",
  "code",
  "other",
]);
export type MaterialKind = z.infer<typeof MaterialKindSchema>;

export const LanguagePolicySchema = z
  .object({
    explanationLanguage: z.string().min(1).default("auto"),
    terminologyLanguage: z.string().min(1).default("en"),
    notes: z.string().optional(),
  })
  .strict();
export type LanguagePolicy = z.infer<typeof LanguagePolicySchema>;
export type LanguagePolicyInput = z.input<typeof LanguagePolicySchema>;

/**
 * Normalize a partial language policy.
 *
 * Explanation language is learner-configurable (defaults to `"auto"`), while
 * CS/technical terminology is always pinned to English. The schema keeps
 * `terminologyLanguage` extensible for forward compatibility, and this helper
 * enforces the product rule at the boundary.
 */
export function normalizeLanguagePolicy(
  policy?: Partial<LanguagePolicyInput> | null,
): LanguagePolicy {
  const parsed = LanguagePolicySchema.parse(policy ?? {});
  return { ...parsed, terminologyLanguage: "en" };
}

export const enforceEnglishTerminology = normalizeLanguagePolicy;

export const MaterialRefSchema = z
  .object({
    path: z.string().min(1),
    label: z.string().optional(),
    pages: z.string().optional(),
    section: z.string().optional(),
    kind: MaterialKindSchema.optional(),
  })
  .strict();
export type MaterialRef = z.infer<typeof MaterialRefSchema>;

/* -------------------------------------------------------------------------- */
/* Session requests, outcomes, and chat links                                 */
/* -------------------------------------------------------------------------- */

export const SessionStatusSchema = z.enum([
  "pending",
  "started",
  "dismissed",
  "cancelled",
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionSourceTypeSchema = z.enum([
  "curriculum",
  "codebase",
  "adhoc",
]);
export type SessionSourceType = z.infer<typeof SessionSourceTypeSchema>;

export const SessionModeSchema = z.enum(["teach", "practice"]);
export type SessionMode = z.infer<typeof SessionModeSchema>;

export const KeyFileSchema = z
  .object({
    path: z.string(),
    role: z.string(),
    lines: z.string().optional(),
    excerpt: z.string().optional(),
  })
  .strict();
export type KeyFile = z.infer<typeof KeyFileSchema>;

export const ProjectContextSchema = z
  .object({
    projectName: z.string(),
    projectRoot: z.string(),
    repoSummary: z.string(),
    focusQuestion: z.string(),
    keyFiles: z.array(KeyFileSchema).default([]),
    architectureNotes: z.string().optional(),
    relatedConcepts: z.array(z.string()).optional(),
  })
  .strict();
export type ProjectContext = z.infer<typeof ProjectContextSchema>;

export const GraphPropositionRefSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    statement: z.string(),
  })
  .strict();
export type GraphPropositionRef = z.infer<typeof GraphPropositionRefSchema>;

export const SessionRequestSchema = z
  .object({
    id: z.string().min(1),
    createdAt: z.string(),
    updatedAt: z.string(),
    status: SessionStatusSchema,
    sourceType: SessionSourceTypeSchema,
    mode: SessionModeSchema,
    title: z.string(),
    goal: z.string(),
    openingPrompt: z.string(),
    courseId: z.string().optional(),
    topicId: z.string().optional(),
    syllabusObjectives: z.array(z.string()).optional(),
    examConstraints: z.string().optional(),
    materialRefs: z.array(MaterialRefSchema).optional(),
    projectContext: ProjectContextSchema.optional(),
    graphPropositions: z.array(GraphPropositionRefSchema).optional(),
    language: LanguagePolicySchema.default({}),
    priority: z.enum(["low", "normal", "high"]).optional(),
    estimatedMinutes: z.number().int().positive().optional(),
    createdByThread: z.string().optional(),
    chatId: z.string().optional(),
    startedAt: z.string().optional(),
  })
  .strict();
export type SessionRequest = z.infer<typeof SessionRequestSchema>;
export type SessionRequestInput = z.input<typeof SessionRequestSchema>;

export const SessionOutcomeSchema = z
  .object({
    recordedAt: z.string(),
    summary: z.string(),
    coveredObjectives: z.array(z.string()).default([]),
    misconceptions: z.array(z.string()).default([]),
    confidence: z.enum(["low", "medium", "high"]).optional(),
    recommendedNext: z.string().optional(),
  })
  .strict();
export type SessionOutcome = z.infer<typeof SessionOutcomeSchema>;
export type SessionOutcomeInput = z.input<typeof SessionOutcomeSchema>;

export const SessionLinkSchema = z
  .object({
    chatId: z.string().min(1),
    requestId: z.string().optional(),
    sourceType: SessionSourceTypeSchema,
    mode: SessionModeSchema,
    title: z.string(),
    courseId: z.string().optional(),
    topicId: z.string().optional(),
    projectName: z.string().optional(),
    projectRoot: z.string().optional(),
    linkedAt: z.string(),
    lastSyncedAt: z.string().optional(),
    outcomes: z.array(SessionOutcomeSchema).default([]),
  })
  .strict();
export type SessionLink = z.infer<typeof SessionLinkSchema>;
export type SessionLinkInput = z.input<typeof SessionLinkSchema>;

export const SessionsMapSchema = z
  .object({
    version: z.literal(1).default(1),
    links: z.record(z.string(), SessionLinkSchema).default({}),
  })
  .strict();
export type SessionsMap = z.infer<typeof SessionsMapSchema>;

/* -------------------------------------------------------------------------- */
/* Vault: courses, syllabus, deadlines, study plan, config                    */
/* -------------------------------------------------------------------------- */

export const DeadlineSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    date: z.string(),
    kind: z
      .enum(["midterm", "final", "quiz", "homework", "lab", "project", "other"])
      .default("other"),
    notes: z.string().optional(),
  })
  .strict();
export type Deadline = z.infer<typeof DeadlineSchema>;
export type DeadlineInput = z.input<typeof DeadlineSchema>;

export const CourseConfigSchema = z
  .object({
    id: z.string().min(1),
    code: z.string().optional(),
    title: z.string(),
    term: z.string().optional(),
    language: LanguagePolicySchema.default({}),
    examStyle: z.string().optional(),
    materialRoots: z.array(z.string()).default([]),
    deadlines: z.array(DeadlineSchema).default([]),
    notes: z.string().optional(),
  })
  .strict();
export type CourseConfig = z.infer<typeof CourseConfigSchema>;
export type CourseConfigInput = z.input<typeof CourseConfigSchema>;

export const TopicStatusSchema = z.enum([
  "not_started",
  "in_progress",
  "needs_practice",
  "mastered",
]);
export type TopicStatus = z.infer<typeof TopicStatusSchema>;

export const TargetDepthSchema = z.enum([
  "awareness",
  "working",
  "exam_ready",
  "deep",
]);
export type TargetDepth = z.infer<typeof TargetDepthSchema>;

export const TopicSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    prerequisites: z.array(z.string()).default([]),
    objectives: z.array(z.string()).default([]),
    status: TopicStatusSchema.default("not_started"),
    targetDepth: TargetDepthSchema.default("working"),
    materialRefs: z.array(MaterialRefSchema).default([]),
    examWeight: z.number().optional(),
    estimatedMinutes: z.number().int().positive().optional(),
    notes: z.string().optional(),
    linkedChatIds: z.array(z.string()).default([]),
  })
  .strict();
export type Topic = z.infer<typeof TopicSchema>;
export type TopicInput = z.input<typeof TopicSchema>;

export const SyllabusUnitSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    description: z.string().optional(),
    topics: z.array(TopicSchema).default([]),
  })
  .strict();
export type SyllabusUnit = z.infer<typeof SyllabusUnitSchema>;
export type SyllabusUnitInput = z.input<typeof SyllabusUnitSchema>;

export const SyllabusSchema = z
  .object({
    version: z.literal(1).default(1),
    courseId: z.string().min(1),
    updatedAt: z.string(),
    units: z.array(SyllabusUnitSchema).default([]),
  })
  .strict();
export type Syllabus = z.infer<typeof SyllabusSchema>;
export type SyllabusInput = z.input<typeof SyllabusSchema>;

export const VaultConfigSchema = z
  .object({
    version: z.literal(1).default(1),
    name: z.string().default("T3 LearnHarness Vault"),
    language: LanguagePolicySchema.default({}),
    defaultCourseId: z.string().optional(),
    notes: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .strict();
export type VaultConfig = z.infer<typeof VaultConfigSchema>;
export type VaultConfigInput = z.input<typeof VaultConfigSchema>;

export const StudyPlanItemSchema = z
  .object({
    courseId: z.string().min(1),
    topicId: z.string().min(1),
    targetDate: z.string().optional(),
    priority: z.enum(["low", "normal", "high"]).default("normal"),
    status: z.enum(["planned", "in_progress", "done"]).default("planned"),
    estimatedMinutes: z.number().int().positive().optional(),
    notes: z.string().optional(),
  })
  .strict();
export type StudyPlanItem = z.infer<typeof StudyPlanItemSchema>;
export type StudyPlanItemInput = z.input<typeof StudyPlanItemSchema>;

export const StudyPlanSchema = z
  .object({
    version: z.literal(1).default(1),
    updatedAt: z.string(),
    items: z.array(StudyPlanItemSchema).default([]),
    notes: z.string().optional(),
  })
  .strict();
export type StudyPlan = z.infer<typeof StudyPlanSchema>;
export type StudyPlanInput = z.input<typeof StudyPlanSchema>;

/* -------------------------------------------------------------------------- */
/* Material index                                                             */
/* -------------------------------------------------------------------------- */

export const MaterialHeadingSchema = z
  .object({
    title: z.string(),
    level: z.number().int().min(1).default(1),
    page: z.number().int().min(1).optional(),
    endPage: z.number().int().min(1).optional(),
    line: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
    snippet: z.string().optional(),
  })
  .strict();
export type MaterialHeading = z.infer<typeof MaterialHeadingSchema>;

export const MaterialSectionSchema = z
  .object({
    title: z.string(),
    level: z.number().int().min(1).default(1),
    page: z.number().int().min(1).optional(),
    endPage: z.number().int().min(1).optional(),
    line: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
    snippet: z.string().default(""),
  })
  .strict();
export type MaterialSection = z.infer<typeof MaterialSectionSchema>;

export const IndexedMaterialEntrySchema = z
  .object({
    path: z.string().min(1),
    label: z.string(),
    kind: MaterialKindSchema,
    sizeBytes: z.number().int().nonnegative(),
    mtimeMs: z.number().nonnegative(),
    pageCount: z.number().int().nonnegative().optional(),
    lineCount: z.number().int().nonnegative().optional(),
    outline: z.array(MaterialHeadingSchema).default([]),
    headings: z.array(MaterialHeadingSchema).default([]),
    sections: z.array(MaterialSectionSchema).default([]),
    summarySnippets: z.array(z.string()).default([]),
    lastIndexedAt: z.string(),
    parseWarning: z.string().optional(),
  })
  .strict();
export type IndexedMaterialEntry = z.infer<typeof IndexedMaterialEntrySchema>;

export const MaterialsIndexSchema = z
  .object({
    version: z.literal(1).default(1),
    generatedAt: z.string(),
    roots: z.array(z.string()).default([]),
    entries: z.array(IndexedMaterialEntrySchema).default([]),
    warnings: z.array(z.string()).default([]),
  })
  .strict();
export type MaterialsIndex = z.infer<typeof MaterialsIndexSchema>;
