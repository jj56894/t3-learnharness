# T3 Curriculum Bridge

T3 Curriculum Bridge is a LearnHarness plugin that connects LearnHarness study sessions with T3 Code curriculum plans and codebase briefs.

## What T3 Curriculum Bridge Does

- Adds a **T3 Study** Launchpad view and sidebar action inside LearnHarness.
- Shows pending session requests queued from T3 Code, with editable opening prompts, a one-click **Start Session** button, copy fallback, and dismiss controls.
- Displays courses, syllabus progress, upcoming deadlines, recommended next topics, and linked sessions from your curriculum vault.
- Registers five tutor tools for session-linked work: `t3_get_session_brief`, `t3_search_materials`, `t3_get_course_status`, `t3_read_project_context`, and `t3_record_outcome`.
- Keeps LearnHarness sessions confirmation-gated: queued requests never start on their own.
- Supports mixed-language explanations while keeping computer science and technical terminology in English.

## Prerequisites

- LearnHarness desktop app version `0.8.0` or newer.
- T3 Code with the `@t3-learnharness/mcp-server` package built and registered as a global MCP server.
- A curriculum vault directory containing `config.yaml` and `courses/` (created automatically when you build the repository or use the bundled example vault).

## Installation

### LearnHarness Community Catalog

1. Open LearnHarness settings and go to **Settings** then **Community plugins**.
2. Click **Refresh** to load the plugin catalog.
3. Find **T3 Curriculum Bridge** and enable it.
4. Restart LearnHarness.

### GitHub Release `.zip`

1. Download the release archive `t3-curriculum-bridge-<version>.zip` from the repository's GitHub Releases page.
2. Extract the archive directly into your LearnHarness `data/plugins/` directory so that the plugin files live under `data/plugins/t3-curriculum-bridge/dist/`.
3. In LearnHarness, open **Settings** then **Community plugins**, click **Refresh**, enable **T3 Curriculum Bridge**, and restart LearnHarness.

### Building From Source

From the repository root:

```bash
npm install
npm run build
npm run install:plugin
```

The install script copies the built bundle into `plugins/t3-curriculum-bridge/dist/` inside your LearnHarness data directory, prints the exact MCP server path for your clone, and persists `vaultDir` in your user config file when it is not already set. Use `npm run package:plugin` to create a deterministic `.zip` archive and its `.sha256` checksum in `release/`.

## Configuration

The plugin resolves its configuration from the environment, a user config file, and OS defaults. Priority from highest to lowest:

1. Explicit overrides passed by the embedding host or tests.
2. `T3_LH_*` environment variables: `T3_LH_VAULT_DIR`, `T3_LH_BRIDGE_DIR`, `T3_LH_DATA_DIR`, `T3_LH_EXE_PATH`, and `T3_LH_CONFIG`.
3. The user config file `config.json` (path from `T3_LH_CONFIG` or the OS default location).
4. `LH_DATA_DIR`, used as a fallback for `learnHarnessDataDir` because LearnHarness sets it at runtime to its active data directory.
5. OS default paths for the vault, bridge directory, LearnHarness data directory, and LearnHarness application path.

The user `config.json` file supports these keys: `vaultDir`, `bridgeDir`, `learnHarnessDataDir`, `learnHarnessExePath`, `terminologyLanguage`, and `defaultExplanationLanguage`. For security, `learnHarnessExePath` is read-only over MCP and plugin RPC—configure it via `T3_LH_EXE_PATH` or by editing `config.json` directly (only recognized LearnHarness app/executable targets are launched).

### Cross-Platform Configuration

| Setting | Windows | macOS | Linux |
| --- | --- | --- | --- |
| User config file | `%APPDATA%\t3-learnharness\config.json` | `~/Library/Application Support/t3-learnharness/config.json` | `$XDG_CONFIG_HOME/t3-learnharness/config.json` (defaults to `~/.config`) |
| Bridge directory | `%APPDATA%\t3-learnharness\bridge` | `~/Library/Application Support/t3-learnharness/bridge` | `$XDG_CONFIG_HOME/t3-learnharness/bridge` (defaults to `~/.config`) |
| LearnHarness data directory | `%APPDATA%\LearnHarness\data` | `~/Library/Application Support/LearnHarness/data` | `$XDG_CONFIG_HOME/LearnHarness/data` (defaults to `~/.config`) |
| LearnHarness app path | `%LOCALAPPDATA%\Programs\learnharness\LearnHarness.exe` | `/Applications/LearnHarness.app` or `~/Applications/LearnHarness.app` | `/opt/LearnHarness/learnharness`, `/usr/bin/learnharness`, `/usr/local/bin/learnharness`, or `~/.local/bin/learnharness` |

Set `T3_LH_VAULT_DIR` or `vaultDir` in `config.json` if your vault is stored outside the default repository vault location. Set `T3_LH_DATA_DIR` when your LearnHarness data directory is relocated, or rely on `LH_DATA_DIR` as a fallback.
