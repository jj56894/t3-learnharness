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
      repoSummary: "Monorepo connecting T3 Code with LearnHarness.",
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
    "Monorepo connecting T3 Code with LearnHarness.",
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

test("buildSessionBrief builds codebase brief with mixed-language rule and English terminology", () => {
  const brief = buildSessionBrief({
    sourceType: "codebase",
    mode: "practice",
    projectContext: {
      projectName: "mini-torch",
      projectRoot: "/workspace/mini-torch",
      repoSummary: "Minimal autograd and training loop implementation.",
      focusQuestion: "How does gradient accumulation interact with loss scaling?",
      keyFiles: [
        { path: "train.py", role: "training loop", lines: "40-120" },
      ],
    },
    materialRefs: [
      {
        path: "docs/training.md",
        label: "Training notes",
        section: "Grad accum",
        kind: "notes",
      },
    ],
    graphPropositions: [
      {
        id: "p1",
        name: "Gradient accumulation",
        statement: "Accumulates gradients across micro-batches before optimizer.step().",
      },
    ],
    language: {
      explanationLanguage: "bs",
      terminologyLanguage: "sr",
    },
    estimatedMinutes: 45,
  });

  assert.ok(brief.title.includes("mini-torch"));
  assert.ok(brief.openingPrompt.length < 2200);
  assert.ok(brief.openingPrompt.length <= MAX_OPENING_PROMPT_CHARS);
  for (const expected of [
    "mini-torch",
    "train.py",
    "docs/training.md",
    "section Grad accum",
    "Gradient accumulation",
    "t3_get_session_brief",
    "t3_read_project_context",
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
  assert.equal(brief.openingPrompt.toLowerCase().includes("serbian"), false);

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
    sourceType: "adhoc",
    mode: "teach",
    goal: "Explain lock-free ring buffers",
    materialRefs: [
      { path: "notes/ring-buffer.md", label: "Notes", kind: "notes" },
    ],
    language: { explanationLanguage: "en" },
  });
  assert.ok(english.openingPrompt.length < 2200);
  assert.equal(english.openingPrompt.includes("Language rule"), false);
  assert.ok(english.openingPrompt.includes("notes/ring-buffer.md"));
  assert.ok(english.openingPrompt.includes("t3_read_project_context"));
  assert.equal(english.goal, "Explain lock-free ring buffers");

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
  const huge = "gradient accumulation backward pass ".repeat(400);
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
    materialRefs: Array.from({ length: 10 }, (_, index) => ({
      path: `docs/path/${index}/${huge}.md`,
      label: `Doc ${index}`,
    })),
    graphPropositions: Array.from({ length: 6 }, (_, index) => ({
      id: `p${index}`,
      name: `Prop ${index}`,
      statement: huge,
    })),
    language: { explanationLanguage: "fr" },
    estimatedMinutes: 90,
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
