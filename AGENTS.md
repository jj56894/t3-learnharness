# T3 Code + LearnHarness Bridge Playbook

This repository connects **T3 Code** (codebase exploration & context extraction) with **LearnHarness** (interactive Socratic tutor & persistent knowledge graph) via the globally registered `t3-learnharness` MCP server and the `t3-code-bridge` LearnHarness plugin.

## Core Principles

1. **Division of Labor:**
   - **T3 Code owns codebase exploration & framing:** locating key files, summarizing architecture, framing a bounded focus question, and reviewing session digests/takeaways afterward.
   - **LearnHarness owns pedagogy:** Measure → Plan → Teach → Practice, adaptive Socratic probing, hints, practice problems, and proposition extraction into its local knowledge graph (`data/graph/`).
   - **Never dictate a rigid step-by-step teaching script** in `openingPrompt`. Send a clear goal, focus question, and file pointers, and let LearnHarness teach adaptively.
2. **Keep Sessions Bounded (Avoid Compaction Failure):**
   - Keep every LearnHarness session scoped to **one 30–60 minute objective** (one subsystem, one codebase question, or one targeted practice drill).
   - Before queuing follow-up work, check `learnharness_list_sessions` (`compactionRiskOnly: true` or `messageCount > 120` / `fileBytes > 1.5 MB`). Open a fresh bounded session instead of overloading huge chats.
3. **1-Click Confirmation Queue:**
   - `learnharness_open_session` writes a durable `pending` request and optionally focuses/launches LearnHarness (`focusApp: true`). Sessions are never auto-started without clicking **Start Session** in LearnHarness's **T3 Study** sidebar.
4. **Mixed-Language Explanations + English Terminology:**
   - Explanations may use any language (`explanationLanguage`, e.g., `"hr"`, `"bs"`, `"de"`, `"en"`, or `"auto"`), while **all CS and technical terminology stays consistently in English** (`terminologyLanguage: "en"`).

---

## Codebase & Ad-Hoc Study Workflow

When working inside *any* T3 Code project and the user asks to understand how part of it works (or practice a concept) in LearnHarness:

1. Inspect only the relevant files in the current workspace (keep context lean; do not dump entire repositories).
2. Build a structured `projectContext` (for `sourceType: "codebase"`):
   - `projectName`: human-readable name
   - `projectRoot`: **absolute path** to the project root
   - `repoSummary`: concise 1–3 sentence overview
   - `focusQuestion`: exact question or subsystem to master
   - `keyFiles`: 3–8 high-signal `{ path, role, lines?, excerpt? }` entries
   - `architectureNotes` / `relatedConcepts`: optional concise context
3. Call `learnharness_open_session`:
   - `sourceType: "codebase"` (or `"adhoc"` for standalone concept sessions without a repo)
   - `mode: "teach"` (or `"practice"` for drills/tracing exercises)
   - `goal`: bounded 30–60 min learning objective
   - `projectContext`: the structured object above (when `sourceType: "codebase"`)
   - `graphNodeIds`: optional LearnHarness graph node IDs from `learnharness_query_graph`
   - `language`: `{ explanationLanguage: "..." }` (terminology stays `"en"`)
4. Tell the user the queued title and ask them to click **Start Session** in LearnHarness → **T3 Study**.
   - Inside LearnHarness, the tutor reads bounded slices via `t3_read_project_context` (secrets and traversal outside `projectRoot` are blocked) and records outcomes via `t3_record_outcome`.
   - The user can open **T3 Brief** from the top bar (floating or pinned to the right panel) and save Markdown takeaways with **Save for T3** (selection action) or the bookmark button beside tutor replies.
5. Back in T3 Code, call `learnharness_get_session_digest` (or `learnharness_query_graph`) to inspect the session digest, recorded outcomes, saved takeaways, and extracted graph nodes.
