import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* Shared primitives                                                          */
/* -------------------------------------------------------------------------- */

export const MaterialKindSchema = z.enum([
  "pdf",
  "slides",
  "notes",
  "doc",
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
/* Session requests, outcomes, saved notes, and chat links                    */
/* -------------------------------------------------------------------------- */

export const SessionStatusSchema = z.enum([
  "pending",
  "started",
  "dismissed",
  "cancelled",
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionSourceTypeSchema = z.enum(["codebase", "adhoc"]);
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

export const SessionSavedNoteSchema = z
  .object({
    id: z.string().min(1),
    savedAt: z.string(),
    source: z.enum(["selection", "entry"]),
    markdown: z.string().min(1),
    messageId: z.string().optional(),
    entryId: z.string().optional(),
  })
  .strict();
export type SessionSavedNote = z.infer<typeof SessionSavedNoteSchema>;
export type SessionSavedNoteInput = z.input<typeof SessionSavedNoteSchema>;

export const SessionLinkSchema = z
  .object({
    chatId: z.string().min(1),
    requestId: z.string().optional(),
    sourceType: SessionSourceTypeSchema,
    mode: SessionModeSchema,
    title: z.string(),
    projectName: z.string().optional(),
    projectRoot: z.string().optional(),
    linkedAt: z.string(),
    lastSyncedAt: z.string().optional(),
    outcomes: z.array(SessionOutcomeSchema).default([]),
    savedNotes: z.array(SessionSavedNoteSchema).default([]),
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
