# T3 Code Bridge

T3 Code Bridge (`t3-code-bridge`) is a LearnHarness 0.9.0+ plugin that connects T3 Code codebase briefs and focused study sessions to LearnHarness.

## Features

- **T3 Study Launchpad**: Sidebar view showing pending session requests queued from T3 Code, with syntax-highlighted key file excerpts (`ctx.ui.highlightCode`), editable opening prompts, 1-click **Start Session**, copy fallback, dismiss controls, and linked sessions.
- **T3 Brief Dockable Companion**: Floating, resizable window that can be pinned into the LearnHarness right panel (`ctx.registerPageWindow` with `dockable: true` on 0.9.3+, falling back to `ctx.registerSidePanel` on 0.9.0–0.9.2). Accessible via an `iconOnly` top-bar button and optional Keyboard Settings shortcut.
- **Save Takeaways Back to T3 Code**: Select tutor text and click **Save for T3** (`ctx.registerSelectionAction` with 0.9.1 `selection.markdown`), or click the bookmark icon beside a tutor reply (`ctx.registerTranscriptEntryAction` on 0.9.3+). Shown only on T3-linked sessions so unrelated chats stay untouched.
- **3 Focused Tutor Tools**: `t3_get_session_brief`, `t3_read_project_context`, and `t3_record_outcome`.
- **Native Look & Icon**: Uses manifest Lucide icon `"terminal"` and native host settings rows (`ctx.ui.mountSettingsRows`).

## Prerequisites

- LearnHarness desktop app version `0.9.0` or newer (`0.9.3+` recommended for dockable floating windows and transcript entry buttons).
- T3 Code with `@t3-learnharness/mcp-server` registered as an MCP server.

## Installation

From the repository root:

```bash
npm install
npm run build
npm run install:plugin
```

Then in **LearnHarness**:
1. Open **Settings → Community plugins**
2. Click **Refresh**
3. Enable **T3 Code Bridge**
4. Restart **LearnHarness**

Use `npm run package:plugin` to generate a verified deterministic `.zip` and `.sha256` in `release/`.
