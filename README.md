<img src="assets/icon.svg" width="64" height="64" alt="">

# T3-LearnHarness

Hybrid integration between **[T3 Code](https://t3.codes)** (macro curriculum & codebase orchestrator) and **[LearnHarness](https://github.com/amosblomqvist/learnharness)** (local-first Socratic tutor & persistent knowledge graph).

## Architecture

- **`packages/core` (`@t3-learnharness/core`)**: Shared Zod schemas, OS-agnostic atomic persistence, customizable path resolution, durable bridge queue (`BridgeStore`), YAML/JSON curriculum vault (`VaultStore`), PDF/Markdown/code material indexer (`pdfjs-dist`), read-only LearnHarness chat/graph reader, and bounded prompt builder.
- **`packages/mcp-server` (`@t3-learnharness/mcp-server`)**: Global stdio MCP server exposing 13 tools for T3 Code to inspect LearnHarness mastery/chats, manage courses/syllabi/materials, and queue confirmation-gated LearnHarness study sessions from *any* T3 project.
- **`packages/lh-plugin` (`@t3-learnharness/lh-plugin`)**: LearnHarness Plugin API v1 (`t3-curriculum-bridge`) adding the **T3 Study** Launchpad sidebar view (1-click **Start Session**, editable prompt preview, **Copy Prompt** fallback, course/deadline progress) plus 5 tutor tools (`t3_get_session_brief`, `t3_search_materials`, `t3_get_course_status`, `t3_read_project_context`, `t3_record_outcome`).
- **`vault/`**: Git-friendly default Curriculum Vault (`config.yaml`, `study-plan.yaml`, `courses/<course-id>/`).

All sessions queued by T3 Code require **1-click confirmation** inside LearnHarness (**T3 Study** → **Start Session**). Explanations respect per-course or per-session languages (e.g., Croatian/Bosnian/German/English), while CS and technical terminology stays consistently in English.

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
This copies the self-contained plugin bundle into the LearnHarness data directory under `plugins/t3-curriculum-bridge/dist/`, persists `vaultDir` in your user config file for a cloned repository when it is not already configured, and prints the exact MCP server command for your clone.

Then, inside **LearnHarness** (one-time setup):
1. Open **Settings → Community plugins**
2. Click **Refresh**
3. Enable **T3 Curriculum Bridge**
4. Restart **LearnHarness**

### 3. Global MCP Server in T3 Code
Register `t3-learnharness` globally as a T3 Code MCP server using:

```json
{
  "command": "node",
  "args": ["<absolute-path-to-repo>/packages/mcp-server/dist/index.js"]
}
```

`npm run install:plugin` prints the exact path for your clone and persists `vaultDir` automatically. Any T3 Code thread (curriculum planning or an unrelated software project) can then call its tools. Open a new T3 thread if an existing thread does not yet show the newly registered MCP tools.

---

## Customizing Paths

Configuration resolves in priority order:
1. Environment variables: `T3_LH_VAULT_DIR`, `T3_LH_BRIDGE_DIR`, `T3_LH_DATA_DIR`, `T3_LH_EXE_PATH`, `T3_LH_CONFIG`
2. User config file (editable directly, via the `curriculum_config` MCP tool, or inside LearnHarness **Settings → T3 Curriculum Bridge**; for security, `learnHarnessExePath` is read-only over MCP/RPC and must be configured via `T3_LH_EXE_PATH` or `config.json` directly, and the launcher only permits recognized LearnHarness app/executable targets)
3. Defaults, including OS-specific directories:

| Purpose | Windows | macOS | Linux |
| --- | --- | --- | --- |
| User config file | `%APPDATA%\t3-learnharness\config.json` | `~/Library/Application Support/t3-learnharness/config.json` | `$XDG_CONFIG_HOME/t3-learnharness/config.json` (or `~/.config/t3-learnharness/config.json`) |
| Bridge directory | `%APPDATA%\t3-learnharness\bridge` | `~/Library/Application Support/t3-learnharness/bridge` | `$XDG_CONFIG_HOME/t3-learnharness/bridge` (or `~/.config/t3-learnharness/bridge`) |
| LearnHarness data directory | `%APPDATA%\LearnHarness\data` | `~/Library/Application Support/LearnHarness/data` | `$XDG_CONFIG_HOME/LearnHarness/data` (or `~/.config/LearnHarness/data`) |
| LearnHarness app path | `%LOCALAPPDATA%\Programs\learnharness\LearnHarness.exe` | `/Applications/LearnHarness.app` or `~/Applications/LearnHarness.app` | `/opt/LearnHarness/learnharness`, `/usr/bin/learnharness`, `/usr/local/bin/learnharness`, or `~/.local/bin/learnharness` |
| Vault directory | `<repoRoot>/vault` when inside a repository clone, otherwise `%APPDATA%\t3-learnharness\vault` | `<repoRoot>/vault` when inside a repository clone, otherwise `~/Library/Application Support/t3-learnharness/vault` | `<repoRoot>/vault` when inside a repository clone, otherwise `$XDG_CONFIG_HOME/t3-learnharness/vault` (or `~/.config/t3-learnharness/vault`) |

`learnHarnessDataDir` also supports `LH_DATA_DIR` as a fallback below `T3_LH_DATA_DIR` and the `config.json` value, because LearnHarness sets `LH_DATA_DIR` internally at runtime to its active data directory. Full resolution priority: explicit overrides, `T3_LH_DATA_DIR`, `config.json` `learnHarnessDataDir`, `LH_DATA_DIR`, then the OS default.

---

## Example Workflows

### Use Case 1: Learn How a Forked Project Works (From Any T3 Code Repo)
> *"Inspect the training loop and gradient accumulation in this forked PyTorch repo, then open a LearnHarness teaching session to walk me through how it works."*

T3 Code inspects the key files, calls `learnharness_open_session` with `sourceType: "codebase"` and structured `projectContext`, and focuses LearnHarness. Click **Start Session** in **T3 Study**, and LearnHarness probes your understanding while safely reading bounded slices of those repo files via `t3_read_project_context`.

### Use Case 2: Multi-Topic Curriculum Orchestration (No Mega-Chats)
> *"Onboard my Operating Systems course from `/path/to/courses/operating-systems`, index the slides and past exams, and queue a 40-minute LearnHarness session on virtual memory paging."*

T3 Code creates/updates `vault/courses/os/`, indexes PDFs/notes into `materials-index.json`, checks prerequisites and existing chats via `curriculum_overview`, and queues bounded 30–60 min sessions. After each session, `t3_record_outcome` and LearnHarness's knowledge graph feed progress back to T3 Code for exam prep and spaced practice.

---

## Release Packaging

Build and package the LearnHarness plugin into deterministic release artifacts:

```bash
npm run package:plugin
```

This produces:
- `release/t3-curriculum-bridge-<version>.zip`
- `release/t3-curriculum-bridge-<version>.zip.sha256`

The archive uses the LearnHarness plugin directory layout (`t3-curriculum-bridge/dist/<file>`), passes strict LearnHarness v0.8.0 ZIP verification, and can be extracted directly into LearnHarness's `data/plugins/` directory or attached to a GitHub Release as an asset. Repeated builds are byte-identical and produce the same SHA-256 checksum.
