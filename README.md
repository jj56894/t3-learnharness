<img src="assets/icon.svg" width="64" height="64" alt="">

# T3-LearnHarness

Bridge between **[T3 Code](https://t3.codes)** (codebase exploration & context extraction) and **[LearnHarness](https://github.com/amosblomqvist/learnharness)** (local-first Socratic tutor & persistent knowledge graph), built for **LearnHarness 0.9.0 – 0.9.3+**.

> For multi-topic learning paths and curriculum roadmaps inside LearnHarness, use the existing **Learning Paths** community plugin. T3-LearnHarness stays focused on bridging live T3 Code workspaces and focused study/practice sessions with LearnHarness.

## Architecture

- **`packages/core` (`@t3-learnharness/core`)**: Shared Zod schemas, OS-agnostic atomic persistence, customizable path resolution, durable bridge queue (`BridgeStore`), read-only LearnHarness chat/graph reader, and bounded prompt builder.
- **`packages/mcp-server` (`@t3-learnharness/mcp-server`)**: Global stdio MCP server exposing 7 focused tools for T3 Code to inspect LearnHarness chats/graph, manage the session queue, read saved takeaways, and queue confirmation-gated LearnHarness study sessions from *any* T3 project.
- **`packages/lh-plugin` (`@t3-learnharness/lh-plugin`)**: LearnHarness Plugin API v1 (`t3-code-bridge`, targeting LearnHarness `>= 0.9.0`) featuring:
  - **T3 Study** Launchpad sidebar view (1-click **Start Session**, editable prompt preview, syntax-highlighted key file excerpts via `ctx.ui.highlightCode`, **Copy Prompt** fallback, linked sessions)
  - **T3 Brief** dockable floating window / right-panel companion (`ctx.registerPageWindow` with `dockable: true` on 0.9.3+, automatic `ctx.registerSidePanel` fallback on 0.9.0–0.9.2), toggled via an `iconOnly` top-bar button and optional Keyboard Settings shortcut
  - **Save for T3** tutor text selection action (`ctx.registerSelectionAction` + 0.9.1 `selection.markdown`) and 1-click **Save takeaway for T3** transcript entry button (`ctx.registerTranscriptEntryAction` on 0.9.3+), shown only on T3-linked sessions
  - Manifest Lucide icon (`"terminal"`) and native host settings controls (`ctx.ui.mountSettingsRows`)
  - 3 focused tutor tools: `t3_get_session_brief`, `t3_read_project_context`, `t3_record_outcome`

All sessions queued by T3 Code require **1-click confirmation** inside LearnHarness (**T3 Study** → **Start Session**). Explanations respect per-session or default languages (e.g., Croatian/Bosnian/German/English), while CS and technical terminology stays consistently in English.

---

## Setup & Installation

### 1. Build & Test
```bash
npm install
npm run build
npm run typecheck
npm test
```

### 2. Install & Enable the LearnHarness Plugin
```bash
npm run install:plugin
```
This copies the self-contained plugin bundle into the LearnHarness data directory under `plugins/t3-code-bridge/dist/` and prints the exact MCP server command for your clone.

Then, inside **LearnHarness** (one-time setup):
1. Open **Settings → Community plugins**
2. Click **Refresh**
3. Enable **T3 Code Bridge**
4. Restart **LearnHarness**

### 3. Global MCP Server in T3 Code
Register `t3-learnharness` globally as a T3 Code MCP server using:

```json
{
  "command": "node",
  "args": ["<absolute-path-to-repo>/packages/mcp-server/dist/index.js"]
}
```

Any T3 Code thread can then call its 7 tools:
- `learnharness_open_session`
- `learnharness_queue_list`
- `learnharness_queue_cancel`
- `learnharness_list_sessions`
- `learnharness_get_session_digest`
- `learnharness_query_graph`
- `learnharness_config`

---

## Customizing Paths

Configuration resolves in priority order:
1. Environment variables: `T3_LH_BRIDGE_DIR`, `T3_LH_DATA_DIR`, `T3_LH_EXE_PATH`, `T3_LH_CONFIG`
2. User config file (editable directly, via the `learnharness_config` MCP tool, or inside LearnHarness **Settings → T3 Code Bridge**; for security, `learnHarnessExePath` is read-only over MCP/RPC and must be configured via `T3_LH_EXE_PATH` or `config.json` directly)
3. `LH_DATA_DIR` fallback for `learnHarnessDataDir` (set by LearnHarness at runtime)
4. OS-specific defaults:

| Purpose | Windows | macOS | Linux |
| --- | --- | --- | --- |
| User config file | `%APPDATA%\t3-learnharness\config.json` | `~/Library/Application Support/t3-learnharness/config.json` | `$XDG_CONFIG_HOME/t3-learnharness/config.json` (or `~/.config/t3-learnharness/config.json`) |
| Bridge directory | `%APPDATA%\t3-learnharness\bridge` | `~/Library/Application Support/t3-learnharness/bridge` | `$XDG_CONFIG_HOME/t3-learnharness/bridge` (or `~/.config/t3-learnharness/bridge`) |
| LearnHarness data directory | `%APPDATA%\LearnHarness\data` | `~/Library/Application Support/LearnHarness/data` | `$XDG_CONFIG_HOME/LearnHarness/data` (or `~/.config/LearnHarness/data`) |
| LearnHarness app path | `%LOCALAPPDATA%\Programs\learnharness\LearnHarness.exe` | `/Applications/LearnHarness.app` or `~/Applications/LearnHarness.app` | `/opt/LearnHarness/learnharness`, `/usr/bin/learnharness`, `/usr/local/bin/learnharness`, or `~/.local/bin/learnharness` |

---

## Example Workflow: Learn How a Codebase Works (From Any T3 Code Repo)

> *"Inspect the training loop and gradient accumulation in this forked PyTorch repo, then open a LearnHarness teaching session to walk me through how it works."*

1. T3 Code inspects the relevant files, calls `learnharness_open_session` with `sourceType: "codebase"` and structured `projectContext`, and focuses LearnHarness.
2. Click **Start Session** in **T3 Study**.
3. Open **T3 Brief** from the top bar (float it or pin it into the right panel) to view the repo summary, syntax-highlighted key file excerpts, and outcomes alongside the lesson.
4. Select any insightful tutor passage and click **Save for T3** (or click the bookmark icon beside a tutor reply). Back in T3 Code, `learnharness_get_session_digest` returns the digest, recorded outcomes, knowledge-graph nodes, and all saved takeaways.

---

## Release Packaging

Build and package the LearnHarness plugin into deterministic release artifacts:

```bash
npm run package:plugin
```

This produces:
- `release/t3-code-bridge-<version>.zip`
- `release/t3-code-bridge-<version>.zip.sha256`
