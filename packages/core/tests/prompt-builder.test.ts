import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSessionBrief,
  MAX_OPENING_PROMPT_CHARS,
} from "../src/prompt-builder.js";
import { normalizeLanguagePolicy } from "../src/schemas.js";

test("buildSessionBrief produces a concise codebase brief with tool instructions", () => {
  const brief = buildSessionBrief({
    sourceType: "codebase",
    mode: "teach",
    title: "  Bridge   store\n deep dive  ",
    goal: "  Understand   request persistence  ",
    projectContext: {
      projectName: "T3 LearnHarness",
      projectRoot: "/workspace/t3-learnharness",
      repoSummary:
        "Monorepo with a T3 Code plugin and core resource indexing.",
      focusQuestion: "How does the bridge store persist session requests?",
      keyFiles: [
        {
          path: "packages/core/src/bridge-store.ts",
          role: "request and session-map persistence",
          lines: "1-220",
        },
        {
          path: "packages/core/src/config.ts",
          role: "configuration resolution",
        },
      ],
      architectureNotes: "Plugin bundles core subpaths with esbuild.",
      relatedConcepts: ["atomic writes", "MCP stdio"],
    },
    language: { explanationLanguage: "auto" },
  });

  assert.equal(brief.title, "Bridge store deep dive");
  assert.equal(brief.goal, "Understand request persistence");
  assert.ok(brief.openingPrompt.length < 2200);
  assert.ok(brief.openingPrompt.length <= MAX_OPENING_PROMPT_CHARS);
  for (const expected of [
    "T3 LearnHarness",
    "How does the bridge store persist session requests?",
    "Monorepo with a T3 Code plugin",
    "packages/core/src/bridge-store.ts",
    "request and session-map persistence",
    "packages/core/src/config.ts",
    "configuration resolution",
    "Measure",
    "Plan",
    "Teach",
    "Practice",
    "t3_get_session_brief",
    "t3_read_project_context",
    "t3_record_outcome",
    "CS/technical terminology in English",
  ]) {
    assert.ok(
      brief.openingPrompt.includes(expected),
      `prompt should include: ${expected}`,
    );
  }
});

test("buildSessionBrief builds curriculum brief with mixed-language rule and English terminology", () => {
  const brief = buildSessionBrief({
    sourceType: "curriculum",
    mode: "practice",
    course: {
      id: "cs101",
      code: "CS101",
      title: "Introduction to Computer Science",
    },
    unit: { id: "u1", title: "Recursion" },
    topic: {
      id: "recursion",
      title: "Recursive algorithms",
      objectives: ["Explain base cases", "Trace recursive calls"],
    },
    syllabusObjectives: [
      "Explain base cases",
      "Trace recursive calls on small inputs",
    ],
    examConstraints: "Closed book; code tracing on paper.",
    materialRefs: [
      {
        path: "materials/lectures/lecture4.pdf",
        label: "Lecture 4",
        pages: "12-18",
        kind: "slides",
      },
      {
        path: "materials/notes/recursion.md",
        section: "Base case",
        kind: "notes",
      },
    ],
    graphPropositions: [
      {
        id: "p1",
        name: "Recursion",
        statement: "Recursion solves a problem by solving smaller instances.",
      },
    ],
    language: {
      explanationLanguage: "bs",
      terminologyLanguage: "sr",
    },
    estimatedMinutes: 45,
  });

  assert.ok(brief.title.includes("CS101"));
  assert.ok(brief.title.includes("Recursive algorithms"));
  assert.ok(brief.openingPrompt.length < 2200);
  assert.ok(brief.openingPrompt.length <= MAX_OPENING_PROMPT_CHARS);
  for (const expected of [
    "CS101",
    "Introduction to Computer Science",
    "Unit: Recursion",
    "Recursive algorithms",
    "Explain base cases",
    "Trace recursive calls on small inputs",
    "Closed book; code tracing on paper.",
    "materials/lectures/lecture4.pdf",
    "pages 12-18",
    "materials/notes/recursion.md",
    "section Base case",
    "t3_get_session_brief",
    "t3_search_materials",
    "pdf_extract",
    "pdf_render",
    "t3_record_outcome",
    "Measure",
    "Plan",
    "Teach",
    "Practice",
    "Bosnian",
    "bs",
    "keep all CS/technical terminology in English",
  ]) {
    assert.ok(
      brief.openingPrompt.includes(expected),
      `prompt should include: ${expected}`,
    );
  }
  assert.equal(
    brief.openingPrompt.toLowerCase().includes("serbian"),
    false,
  );

  const policy = normalizeLanguagePolicy({
    explanationLanguage: "de",
    terminologyLanguage: "hr",
  });
  assert.deepEqual(policy, {
    explanationLanguage: "de",
    terminologyLanguage: "en",
  });
});

test("buildSessionBrief omits mixed-language rule for English and handles adhoc fallbacks", () => {
  const english = buildSessionBrief({
    sourceType: "curriculum",
    mode: "teach",
    course: { id: "cs202", title: "Data Structures" },
    topic: { id: "trees", title: "Trees" },
    language: { explanationLanguage: "en" },
  });
  assert.ok(english.openingPrompt.length < 2200);
  assert.equal(english.openingPrompt.includes("Language rule"), false);
  assert.ok(english.openingPrompt.includes("t3_search_materials"));
  assert.ok(english.title.includes("Data Structures"));
  assert.ok(english.title.includes("Trees"));
  assert.equal(english.goal, "Trees");

  const adhoc = buildSessionBrief({
    sourceType: "adhoc",
    mode: "practice",
    title: "   ",
    goal: "  Practice   dynamic programming  ",
    language: { explanationLanguage: "en" },
  });
  assert.equal(adhoc.title, "Practice dynamic programming");
  assert.equal(adhoc.goal, "Practice dynamic programming");
  assert.ok(adhoc.openingPrompt.length < 2200);
  for (const expected of [
    "Measure",
    "Plan",
    "Teach",
    "Practice",
    "t3_get_session_brief",
    "t3_record_outcome",
    "Practice dynamic programming",
  ]) {
    assert.ok(adhoc.openingPrompt.includes(expected), expected);
  }
  assert.equal(adhoc.openingPrompt.includes("t3_read_project_context"), false);

  const fallback = buildSessionBrief({
    sourceType: "adhoc",
    mode: "teach",
  });
  assert.equal(fallback.title, "Study session");
  assert.equal(fallback.goal, "Study session");
  assert.ok(fallback.openingPrompt.length > 0);
});

test("buildSessionBrief enforces the 2,200 character budget on huge inputs", () => {
  const huge = "recursion call stack base case ".repeat(400);
  const curriculum = buildSessionBrief({
    sourceType: "curriculum",
    mode: "teach",
    title: "T".repeat(500),
    goal: huge,
    course: { id: "cs101", code: "CS101", title: huge },
    unit: { id: "u1", title: huge },
    topic: { id: "topic", title: huge },
    syllabusObjectives: Array.from(
      { length: 12 },
      (_, index) => `Objective ${index}: ${huge}`,
    ),
    examConstraints: huge,
    materialRefs: Array.from({ length: 10 }, (_, index) => ({
      path: `materials/path/${index}/${huge}.pdf`,
      label: `Material ${index} ${huge}`,
      pages: `${index + 1}-${index + 10}`,
    })),
    graphPropositions: Array.from({ length: 6 }, (_, index) => ({
      id: `p${index}`,
      name: `Prop ${index}`,
      statement: huge,
    })),
    language: { explanationLanguage: "de" },
    estimatedMinutes: 90,
  });
  assert.ok(curriculum.openingPrompt.length < 2200);
  assert.ok(curriculum.openingPrompt.length <= MAX_OPENING_PROMPT_CHARS);
  assert.ok(curriculum.title.length <= 100);
  assert.ok(curriculum.goal.length <= 400);
  for (const required of [
    "CS101",
    "t3_get_session_brief",
    "t3_search_materials",
    "pdf_extract",
    "pdf_render",
    "t3_record_outcome",
    "Measure",
    "Plan",
    "Teach",
    "Practice",
    "German",
    "CS/technical terminology in English",
  ]) {
    assert.ok(curriculum.openingPrompt.includes(required), required);
  }

  const codebase = buildSessionBrief({
    sourceType: "codebase",
    mode: "practice",
    title: huge,
    goal: huge,
    projectContext: {
      projectName: `Project ${huge}`,
      projectRoot: "/workspace/repo",
      repoSummary: huge,
      focusQuestion: huge,
      keyFiles: Array.from({ length: 20 }, (_, index) => ({
        path: `packages/path/${index}/${huge}.ts`,
        role: huge,
        lines: "1-100",
      })),
      architectureNotes: huge,
      relatedConcepts: [huge, huge],
    },
    language: { explanationLanguage: "fr" },
  });
  assert.ok(codebase.openingPrompt.length < 2200);
  assert.ok(codebase.openingPrompt.length <= MAX_OPENING_PROMPT_CHARS);
  assert.ok(codebase.title.length <= 100);
  assert.ok(codebase.goal.length <= 400);
  for (const required of [
    "t3_get_session_brief",
    "t3_read_project_context",
    "t3_record_outcome",
    "Measure",
    "Plan",
    "Teach",
    "Practice",
    "French",
    "CS/technical terminology in English",
  ]) {
    assert.ok(codebase.openingPrompt.includes(required), required);
  }
});
