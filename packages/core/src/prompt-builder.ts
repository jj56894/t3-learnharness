import {
  normalizeLanguagePolicy,
  type CourseConfig,
  type GraphPropositionRef,
  type LanguagePolicy,
  type LanguagePolicyInput,
  type MaterialRef,
  type ProjectContext,
  type SessionMode,
  type SessionSourceType,
  type SyllabusUnit,
  type Topic,
} from "./schemas.js";

export const MAX_OPENING_PROMPT_CHARS = 2100;

export interface SessionBriefInput {
  sourceType: SessionSourceType;
  mode: SessionMode;
  title?: string;
  goal?: string;
  focusQuestion?: string;
  language?: Partial<LanguagePolicyInput> | null;

  // Codebase context
  projectContext?: Partial<ProjectContext>;
  projectName?: string;
  projectRoot?: string;
  repoSummary?: string;
  keyFiles?: Array<{
    path: string;
    role?: string;
    lines?: string;
    excerpt?: string;
  }>;
  architectureNotes?: string;
  relatedConcepts?: string[];

  // Curriculum context
  course?: Partial<CourseConfig> & { name?: string };
  topic?: Partial<Topic>;
  unit?: Partial<SyllabusUnit>;
  courseId?: string;
  courseTitle?: string;
  courseCode?: string;
  topicId?: string;
  topicTitle?: string;
  unitTitle?: string;
  syllabusObjectives?: string[];
  examConstraints?: string;
  materialRefs?: MaterialRef[];
  graphPropositions?: GraphPropositionRef[];
  estimatedMinutes?: number;

  // Tolerate extra fields from a full SessionRequest draft.
  [key: string]: unknown;
}

export interface SessionBrief {
  title: string;
  goal: string;
  openingPrompt: string;
}

interface PromptPiece {
  id: string;
  text: string;
  minLength: number;
  shrinkRank: number;
}

const LANGUAGE_NAMES: Record<string, string> = {
  bs: "Bosnian",
  hr: "Croatian",
  sr: "Serbian",
  sl: "Slovenian",
  mk: "Macedonian",
  sq: "Albanian",
  de: "German",
  fr: "French",
  es: "Spanish",
  it: "Italian",
  pt: "Portuguese",
  nl: "Dutch",
  tr: "Turkish",
  ru: "Russian",
  uk: "Ukrainian",
  pl: "Polish",
  cs: "Czech",
  sk: "Slovak",
  sv: "Swedish",
  da: "Danish",
  no: "Norwegian",
  fi: "Finnish",
  zh: "Chinese",
  ja: "Japanese",
  ko: "Korean",
  ar: "Arabic",
  hi: "Hindi",
  fa: "Persian",
  he: "Hebrew",
  auto: "auto-detect",
};

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function sliceWithEllipsis(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  if (maxChars === 1) return "…";
  return `${value.slice(0, maxChars - 1).trimEnd()}…`;
}

function normalizeText(value: unknown, maxChars?: number): string {
  if (typeof value !== "string") return "";
  const cleaned = collapseWhitespace(
    value.replace(/[\u0000-\u001f\u007f]+/g, " "),
  );
  return maxChars !== undefined ? sliceWithEllipsis(cleaned, maxChars) : cleaned;
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return "";
}

function describeExplanationLanguage(language: string): string {
  const trimmed = language.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "auto") {
    return "the learner's preferred language (auto-detect)";
  }
  const name = LANGUAGE_NAMES[lower];
  if (!name) return trimmed;
  if (name.toLowerCase() === lower) return name;
  return `${name} (${trimmed})`;
}

function formatMaterialRef(ref: MaterialRef): string {
  const refPath = normalizeText(ref.path, 160);
  if (refPath.length === 0) return "";
  const label = normalizeText(ref.label, 60);
  const pages = normalizeText(ref.pages, 30);
  const section = normalizeText(ref.section, 40);
  const details: string[] = [];
  if (pages.length > 0) details.push(`pages ${pages}`);
  if (section.length > 0) details.push(`section ${section}`);
  if (ref.kind !== undefined) details.push(ref.kind);
  const prefix = label.length > 0 ? `${label}: ` : "";
  const suffix = details.length > 0 ? ` (${details.join("; ")})` : "";
  return `- ${prefix}${refPath}${suffix}`;
}

/**
 * Build the concise opening prompt (always under 2,200 characters), plus the
 * normalized title and goal for a LearnHarness session request.
 */
export function buildSessionBrief(input: SessionBriefInput): SessionBrief {
  const sourceType = input.sourceType;
  const mode = input.mode;

  let language: LanguagePolicy;
  try {
    language = normalizeLanguagePolicy(input.language ?? null);
  } catch {
    language = normalizeLanguagePolicy(undefined);
  }
  const explanationRaw = language.explanationLanguage.trim() || "auto";
  const explanationLower = explanationRaw.toLowerCase();
  const isEnglishExplanation = explanationLower === "en";

  const project = input.projectContext ?? {};
  const projectName = normalizeText(
    firstNonEmpty(
      typeof project.projectName === "string" ? project.projectName : undefined,
      input.projectName,
      project.projectRoot
        ? project.projectRoot.replace(/[\\/]+$/, "").split(/[\\/]/).pop()
        : undefined,
    ),
    120,
  );
  const focusQuestion = normalizeText(
    firstNonEmpty(
      typeof project.focusQuestion === "string"
        ? project.focusQuestion
        : undefined,
      input.focusQuestion,
    ),
    400,
  );
  const repoSummary = normalizeText(
    firstNonEmpty(
      typeof project.repoSummary === "string" ? project.repoSummary : undefined,
      input.repoSummary,
    ),
    600,
  );
  const keyFiles = project.keyFiles ?? input.keyFiles ?? [];
  const architectureNotes = normalizeText(
    firstNonEmpty(
      typeof project.architectureNotes === "string"
        ? project.architectureNotes
        : undefined,
      input.architectureNotes,
    ),
    260,
  );
  const relatedConcepts = (
    project.relatedConcepts ??
    input.relatedConcepts ??
    []
  )
    .map((concept) => normalizeText(concept, 60))
    .filter((concept) => concept.length > 0);

  const course = input.course;
  const courseCode = normalizeText(
    firstNonEmpty(course?.code, input.courseCode),
    40,
  );
  const courseTitle = normalizeText(
    firstNonEmpty(course?.title, course?.name, input.courseTitle),
    100,
  );
  const courseId = normalizeText(
    firstNonEmpty(course?.id, input.courseId),
    64,
  );
  let courseLabel = "";
  if (courseCode.length > 0 && courseTitle.length > 0) {
    courseLabel =
      courseTitle.toLowerCase().includes(courseCode.toLowerCase())
        ? courseTitle
        : `${courseCode} — ${courseTitle}`;
  } else {
    courseLabel = firstNonEmpty(courseTitle, courseCode, courseId);
  }
  courseLabel = normalizeText(courseLabel, 140);

  const topic = input.topic;
  const topicTitle = normalizeText(
    firstNonEmpty(topic?.title, input.topicTitle),
    100,
  );
  const topicId = normalizeText(
    firstNonEmpty(topic?.id, input.topicId),
    64,
  );
  const unitTitle = normalizeText(
    firstNonEmpty(input.unit?.title, input.unitTitle),
    100,
  );
  const displayTopic = topicTitle || topicId || "Unspecified topic";
  const topicWithId =
    topicTitle.length > 0 && topicId.length > 0 && topicTitle !== topicId
      ? `${topicTitle} (${topicId})`
      : displayTopic;

  const objectives = (
    input.syllabusObjectives ??
    topic?.objectives ??
    []
  )
    .map((objective) => normalizeText(objective, 220))
    .filter((objective) => objective.length > 0);
  const materialRefs = input.materialRefs ?? topic?.materialRefs ?? [];
  const graphPropositions = input.graphPropositions ?? [];
  const examConstraints = normalizeText(
    firstNonEmpty(input.examConstraints, course?.examStyle),
    350,
  );

  const estimatedMinutes =
    typeof input.estimatedMinutes === "number" &&
    Number.isFinite(input.estimatedMinutes) &&
    input.estimatedMinutes > 0
      ? Math.floor(input.estimatedMinutes)
      : undefined;

  const goalRaw = firstNonEmpty(
    input.goal,
    focusQuestion,
    topicTitle,
    topicId,
    objectives[0],
    projectName ? `Understand ${projectName}` : undefined,
    "Study session",
  );
  const goal = normalizeText(goalRaw, 400) || "Study session";

  let derivedTitle = "";
  if (sourceType === "curriculum") {
    if (courseLabel.length > 0 && (topicTitle.length > 0 || topicId.length > 0)) {
      derivedTitle = `${courseLabel} — ${topicWithId}`;
    } else {
      derivedTitle =
        topicTitle ||
        topicId ||
        courseLabel ||
        goal;
    }
  } else if (sourceType === "codebase") {
    if (projectName.length > 0 && focusQuestion.length > 0) {
      derivedTitle = `${projectName}: ${focusQuestion}`;
    } else {
      derivedTitle =
        projectName
          ? `Codebase: ${projectName}`
          : focusQuestion || goal;
    }
  } else {
    derivedTitle = goal;
  }
  const title =
    normalizeText(firstNonEmpty(input.title, derivedTitle, goal, "Study session"), 100) ||
    "Study session";

  const pieces: PromptPiece[] = [];
  const addPiece = (
    id: string,
    text: string,
    options: { minLength?: number; shrinkRank?: number } = {},
  ): void => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    pieces.push({
      id,
      text: trimmed,
      minLength: options.minLength ?? 0,
      shrinkRank: options.shrinkRank ?? Number.POSITIVE_INFINITY,
    });
  };

  const minutesSuffix =
    estimatedMinutes !== undefined ? `, ~${estimatedMinutes} min` : "";
  addPiece(
    "header",
    `LearnHarness session (${sourceType} / ${mode}${minutesSuffix}): ${title}`,
  );
  addPiece("goal", `Goal: ${sliceWithEllipsis(goal, 300)}`, {
    minLength: 40,
    shrinkRank: 4,
  });

  if (sourceType === "codebase") {
    addPiece("project", `Project: ${projectName || "Unspecified project"}`, {
      minLength: 18,
    });
    addPiece(
      "focus-question",
      `Focus question: ${focusQuestion || goal}`,
      { minLength: 40, shrinkRank: 3 },
    );
    addPiece(
      "repo-summary",
      `Repo summary: ${repoSummary || "No repository summary provided."}`,
      { minLength: 60, shrinkRank: 2 },
    );

    const keyFileLines: string[] = [];
    for (const file of keyFiles.slice(0, 5)) {
      const filePath = normalizeText(file.path, 140);
      if (filePath.length === 0) continue;
      const role = normalizeText(file.role, 100);
      const lines = normalizeText(file.lines, 40);
      let line = `- ${filePath}`;
      if (role.length > 0) line += ` — ${role}`;
      if (lines.length > 0) line += ` (${lines})`;
      keyFileLines.push(line);
    }
    if (keyFileLines.length > 0) {
      addPiece("key-files", `Key files:\n${keyFileLines.join("\n")}`, {
        minLength: 80,
        shrinkRank: 2,
      });
    }
    if (architectureNotes.length > 0) {
      addPiece("architecture", `Architecture notes: ${architectureNotes}`, {
        minLength: 0,
        shrinkRank: 1,
      });
    }
    if (relatedConcepts.length > 0) {
      addPiece(
        "related-concepts",
        `Related concepts: ${relatedConcepts.slice(0, 8).join(", ")}`,
        { minLength: 0, shrinkRank: 1 },
      );
    }
  } else if (sourceType === "curriculum") {
    addPiece("course", `Course: ${courseLabel || "Unspecified course"}`, {
      minLength: 20,
    });
    if (unitTitle.length > 0) {
      addPiece("unit", `Unit: ${unitTitle}`, {
        minLength: 15,
        shrinkRank: 5,
      });
    }
    addPiece("topic", `Topic: ${topicWithId}`, {
      minLength: 20,
      shrinkRank: 5,
    });

    if (objectives.length > 0) {
      addPiece(
        "objectives",
        `Syllabus objectives:\n${objectives
          .slice(0, 5)
          .map((objective) => `- ${objective}`)
          .join("\n")}`,
        { minLength: 60, shrinkRank: 2 },
      );
    }
    if (examConstraints.length > 0) {
      addPiece("exam-constraints", `Exam constraints: ${examConstraints}`, {
        minLength: 50,
        shrinkRank: 2,
      });
    }
    const materialLines = materialRefs
      .slice(0, 5)
      .map(formatMaterialRef)
      .filter((line) => line.length > 0);
    if (materialLines.length > 0) {
      addPiece(
        "materials",
        `Materials:\n${materialLines.join("\n")}`,
        { minLength: 70, shrinkRank: 2 },
      );
    }
    const propositionLines = graphPropositions
      .slice(0, 3)
      .map((proposition) => {
        const name = normalizeText(proposition.name, 80);
        const statement = normalizeText(proposition.statement, 160);
        if (statement.length === 0 && name.length === 0) return "";
        return `- ${name.length > 0 ? `${name}: ` : ""}${statement}`;
      })
      .filter((line) => line.length > 0);
    if (propositionLines.length > 0) {
      addPiece(
        "graph-focus",
        `Graph focus:\n${propositionLines.join("\n")}`,
        { minLength: 0, shrinkRank: 1 },
      );
    }
  } else {
    if (focusQuestion.length > 0 && focusQuestion !== goal) {
      addPiece("focus-question", `Focus question: ${focusQuestion}`, {
        minLength: 40,
        shrinkRank: 3,
      });
    }
    if (relatedConcepts.length > 0) {
      addPiece(
        "related-concepts",
        `Related concepts: ${relatedConcepts.slice(0, 8).join(", ")}`,
        { minLength: 0, shrinkRank: 1 },
      );
    }
    const materialLines = materialRefs
      .slice(0, 5)
      .map(formatMaterialRef)
      .filter((line) => line.length > 0);
    if (materialLines.length > 0) {
      addPiece("materials", `Materials:\n${materialLines.join("\n")}`, {
        minLength: 70,
        shrinkRank: 2,
      });
    }
  }

  addPiece(
    "methodology",
    "Method: use LearnHarness's Measure → Plan → Teach → Practice approach, adapting to my responses rather than following a rigid script.",
  );

  if (sourceType === "codebase") {
    addPiece(
      "tools",
      "Tools: call t3_get_session_brief for full session context and t3_read_project_context for project details; call t3_record_outcome when we finish.",
    );
  } else if (sourceType === "curriculum") {
    addPiece(
      "tools",
      "Tools: call t3_get_session_brief for full session context and t3_search_materials to locate sources, then use native pdf_extract or pdf_render on exact pages; call t3_record_outcome when we finish.",
    );
  } else {
    addPiece(
      "tools",
      "Tools: call t3_get_session_brief for full session context; call t3_record_outcome when we finish.",
    );
    if (materialRefs.length > 0) {
      addPiece(
        "material-tools",
        "Use t3_search_materials to locate materials, then native pdf_extract or pdf_render on exact pages.",
      );
    }
  }

  if (!isEnglishExplanation) {
    addPiece(
      "language",
      `Language rule: explain in ${describeExplanationLanguage(
        explanationRaw,
      )}; keep all CS/technical terminology in English.`,
    );
  }

  const joinPieces = (): string =>
    pieces
      .filter((piece) => piece.text.length > 0)
      .map((piece) => piece.text)
      .join("\n");

  let openingPrompt = joinPieces();
  if (openingPrompt.length > MAX_OPENING_PROMPT_CHARS) {
    const shrinkable = pieces
      .filter((piece) => Number.isFinite(piece.shrinkRank))
      .sort((a, b) => a.shrinkRank - b.shrinkRank);

    let reduced = true;
    while (openingPrompt.length > MAX_OPENING_PROMPT_CHARS && reduced) {
      reduced = false;
      for (const piece of shrinkable) {
        if (openingPrompt.length <= MAX_OPENING_PROMPT_CHARS) break;
        if (piece.text.length <= piece.minLength) continue;
        const overflow = openingPrompt.length - MAX_OPENING_PROMPT_CHARS;
        const target = Math.max(piece.minLength, piece.text.length - overflow);
        const nextText = target <= 0 ? "" : sliceWithEllipsis(piece.text, target);
        if (nextText.length !== piece.text.length) {
          piece.text = nextText;
          openingPrompt = joinPieces();
          reduced = true;
        }
      }
    }
  }
  if (openingPrompt.length > MAX_OPENING_PROMPT_CHARS) {
    openingPrompt = sliceWithEllipsis(
      openingPrompt,
      MAX_OPENING_PROMPT_CHARS,
    );
  }

  return { title, goal, openingPrompt };
}
