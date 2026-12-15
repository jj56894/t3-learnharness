# T3 Code + LearnHarness Orchestration Playbook

This repository connects **T3 Code** (macro curriculum & codebase orchestrator) with **LearnHarness** (interactive Socratic tutor & persistent knowledge graph) via the globally registered `t3-learnharness` MCP server and the `t3-curriculum-bridge` LearnHarness plugin.

## Core Principles

1. **Macro vs. Micro Division of Labor:**
   - **T3 Code owns the macro layer:** courses, deadlines, syllabi, material indexing, cross-project code exploration, mastery tracking, and deciding what bounded unit to study next.
   - **LearnHarness owns the micro pedagogy:** Measure → Plan → Teach → Practice, adaptive Socratic probing, hints, practice problems, and proposition extraction into its local knowledge graph (`data/graph/`).
   - **Never dictate a rigid step-by-step teaching script** in `openingPrompt`. Send a clear goal, constraints, syllabus objectives, material/file pointers, and let LearnHarness teach adaptively.
2. **Anti-Mega-Chat Rule (Prevent Compaction Failure):**
   - Keep every LearnHarness session scoped to **one 30–60 minute objective** (one lecture unit, one concept, one codebase question, or one targeted practice drill).
   - Before scheduling new work, check `learnharness_list_sessions` (`compactionRiskOnly: true` or `messageCount > 120` / `fileBytes > 1.5 MB`). Never append new units onto bloated legacy chats; open a fresh bounded session instead.
3. **1-Click Confirmation Queue:**
   - `learnharness_open_session` always writes a durable `pending` request and optionally focuses/launches the LearnHarness desktop app (`focusApp: true`). Sessions are never auto-started without the user clicking **Start Session** in LearnHarness's **T3 Study** sidebar.
4. **Mixed-Language Explanations + English Terminology:**
   - Explanations may use any language (`explanationLanguage`, e.g., `"hr"`, `"bs"`, `"de"`, `"en"`, or `"auto"`), while **all CS and technical terminology stays consistently in English** (`terminologyLanguage: "en"`).

---

## Use Case 1: Teaching from Another Codebase / Forked Project

When working inside *any* T3 Code project (e.g. a forked AI training repo, compiler lab, or backend service) and the user asks to understand how part of it works in LearnHarness:

1. Inspect only the relevant files in the current workspace (keep context lean; do not dump entire repositories).
2. Build a structured `projectContext`:
   - `projectName`: human-readable name
   - `projectRoot`: **absolute path** to the project root
   - `repoSummary`: concise 1–3 sentence overview
   - `focusQuestion`: exact question or subsystem to master
   - `keyFiles`: 3–8 high-signal `{ path, role, lines?, excerpt? }` entries
   - `architectureNotes` / `relatedConcepts`: optional concise context
3. Call `learnharness_open_session`:
   - `sourceType: "codebase"`
   - `mode: "teach"` (or `"practice"` for drills/tracing exercises)
   - `goal`: bounded 30–60 min learning objective
   - `projectContext`: the structured object above
   - `language`: `{ explanationLanguage: "..." }` (terminology stays `"en"`)
4. Tell the user the queued title and ask them to click **Start Session** in LearnHarness → **T3 Study**. LearnHarness's tutor can then read bounded slices directly via `t3_read_project_context` (secrets and traversal outside `projectRoot` are blocked) and record outcomes via `t3_record_outcome`.

---

## Use Case 2: Multi-Topic Curriculum Orchestration

When managing semester courses, exams, and lecture materials:

1. **Onboard or inspect a course:**
   - Use `curriculum_upsert_course` to define `courseId` (lowercase slug), `title`, `code`, `term`, `language.explanationLanguage`, `examStyle`, `materialRoots` (folders containing PDFs/slides/notes/exams), `deadlines`, and `syllabus` (units → topics with `prerequisites`, `objectives`, `targetDepth`, `examWeight`, `estimatedMinutes`).
   - Run `curriculum_index_materials({ courseId })` whenever course materials are added or updated. This builds `materials-index.json` with exact page/line ranges so LearnHarness doesn't waste context scanning raw folders.
2. **Plan before launching:**
   - Call `curriculum_overview` to inspect upcoming deadlines, mastery counts, compaction-risk chats, pending queue items, and prerequisite-eligible recommendations.
   - Optionally inspect `learnharness_query_graph` (for weak/related propositions) or `learnharness_get_session_digest` (for prior misconceptions/struggles).
3. **Dispatch bounded topic sessions:**
   - Call `learnharness_open_session` with `sourceType: "curriculum"`, `courseId`, `topicId`, `mode: "teach" | "practice"`, `estimatedMinutes` (typically 25–60), and optional `graphNodeIds` (especially for `practice` drills targeting specific graph nodes).
   - Keep `openingPrompt` concise; LearnHarness automatically loads full course objectives, material pointers, and prior outcomes via `t3_get_session_brief`, locates exact PDF pages via `t3_search_materials`, and inspects source files with native `pdf_extract` / `pdf_render` / `read`.
4. **Close the loop:**
   - LearnHarness records structured outcomes via `t3_record_outcome` (updating `sessions-map.json` and optionally `syllabus.yaml` topic status) and extracts propositions into `data/graph/`.
   - In T3 Code, re-run `curriculum_overview` or `learnharness_get_session_digest` to verify mastery and queue the next prerequisite-unlocked topic or practice drill.
