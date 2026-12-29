import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  PluginAction,
  PluginActionPlacement,
  PluginCleanup,
  PluginFrontendContext,
  PluginNotification,
  PluginRegisteredPageWindow,
  PluginRegisteredSidePanel,
  PluginSelection,
  PluginSelectionAction,
  PluginTranscriptEntry,
  PluginTranscriptEntryAction,
  PluginView,
} from "../src/plugin-types.js";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(testsDir, "..", "..");
const distDir = path.join(packageRoot, "dist");

interface FrontendMock extends PluginFrontendContext {
  controller: AbortController;
  views: Map<string, PluginView>;
  actions: Map<string, PluginAction>;
  placements: PluginActionPlacement[];
  pageWindows: Map<string, PluginRegisteredPageWindow>;
  sidePanels: Map<string, PluginRegisteredSidePanel>;
  selectionActions: Map<string, PluginSelectionAction>;
  transcriptEntryActions: Map<string, PluginTranscriptEntryAction>;
  settingsMount: PluginView["mount"] | null;
  notificationListeners: Array<(event: PluginNotification) => void>;
  resyncListeners: Array<() => void>;
  cleanups: Array<() => void | Promise<void>>;
  openedViews: string[];
  openedSessions: string[];
  openedWindows: Array<{ id: string; target?: unknown }>;
  rpcCalls: Array<{ op: string; input: unknown }>;
  pathnameValue: string;
  rpcHandler?: (op: string, input: unknown) => unknown | Promise<unknown>;
  emitNotification(event: PluginNotification): void;
  emitResync(): void;
}

function createFrontendMock(
  options: {
    supportsPageWindow?: boolean;
    supportsSidePanel?: boolean;
    supportsSelectionAction?: boolean;
    supportsTranscriptEntryAction?: boolean;
  } = {},
): FrontendMock {
  const {
    supportsPageWindow = true,
    supportsSidePanel = true,
    supportsSelectionAction = true,
    supportsTranscriptEntryAction = true,
  } = options;

  const controller = new AbortController();
  const views = new Map<string, PluginView>();
  const actions = new Map<string, PluginAction>();
  const placements: PluginActionPlacement[] = [];
  const pageWindows = new Map<string, PluginRegisteredPageWindow>();
  const sidePanels = new Map<string, PluginRegisteredSidePanel>();
  const selectionActions = new Map<string, PluginSelectionAction>();
  const transcriptEntryActions = new Map<string, PluginTranscriptEntryAction>();
  const notificationListeners: Array<(event: PluginNotification) => void> = [];
  const resyncListeners: Array<() => void> = [];
  const cleanups: Array<() => void | Promise<void>> = [];
  const openedViews: string[] = [];
  const openedSessions: string[] = [];
  const openedWindows: Array<{ id: string; target?: unknown }> = [];
  const rpcCalls: Array<{ op: string; input: unknown }> = [];

  const mock: FrontendMock = {
    manifest: {
      apiVersion: 1,
      id: "t3-code-bridge",
      name: "T3 Code Bridge",
      version: "0.2.0",
      minAppVersion: "0.9.0",
      icon: "terminal",
      main: "main.js",
      backend: "backend.cjs",
      styles: "styles.css",
    },
    signal: controller.signal,
    controller,
    views,
    actions,
    placements,
    pageWindows,
    sidePanels,
    selectionActions,
    transcriptEntryActions,
    settingsMount: null,
    notificationListeners,
    resyncListeners,
    cleanups,
    openedViews,
    openedSessions,
    openedWindows,
    rpcCalls,
    pathnameValue: "/",
    cleanup(dispose) {
      cleanups.push(dispose);
    },
    registerView(view) {
      if (views.has(view.id)) throw new Error(`Duplicate view ${view.id}`);
      views.set(view.id, view);
      return () => views.delete(view.id);
    },
    ...(supportsPageWindow
      ? {
          registerPageWindow(win: PluginRegisteredPageWindow) {
            pageWindows.set(win.id, win);
            return {
              open(target?: unknown) {
                openedWindows.push({ id: win.id, target });
                return { dispose() {} };
              },
              close() {},
              dispose() {
                pageWindows.delete(win.id);
              },
            };
          },
        }
      : {}),
    ...(supportsSidePanel
      ? {
          registerSidePanel(panel: PluginRegisteredSidePanel) {
            sidePanels.set(panel.id, panel);
            return {
              open(target?: unknown) {
                openedWindows.push({ id: panel.id, target });
                return { dispose() {} };
              },
              dispose() {
                sidePanels.delete(panel.id);
              },
            };
          },
        }
      : {}),
    registerAction(action) {
      if (actions.has(action.id)) {
        throw new Error(`Duplicate action ${action.id}`);
      }
      actions.set(action.id, action);
      return () => actions.delete(action.id);
    },
    placeAction(placement) {
      placements.push(placement);
      return () => {
        const index = placements.indexOf(placement);
        if (index >= 0) placements.splice(index, 1);
      };
    },
    ...(supportsSelectionAction
      ? {
          registerSelectionAction(action: PluginSelectionAction) {
            selectionActions.set(action.id, action);
            return () => selectionActions.delete(action.id);
          },
        }
      : {}),
    ...(supportsTranscriptEntryAction
      ? {
          registerTranscriptEntryAction(action: PluginTranscriptEntryAction) {
            transcriptEntryActions.set(action.id, action);
            return {
              refresh() {},
              dispose() {
                transcriptEntryActions.delete(action.id);
              },
            };
          },
        }
      : {}),
    refreshActions() {},
    refreshSubmissions() {},
    registerSettings(mount) {
      mock.settingsMount = mount;
      return () => {
        if (mock.settingsMount === mount) mock.settingsMount = null;
      };
    },
    async call<T = unknown>(op: string, input?: unknown): Promise<T> {
      rpcCalls.push({ op, input });
      if (mock.rpcHandler) {
        return (await mock.rpcHandler(op, input)) as T;
      }
      return {} as T;
    },
    onNotification(listener) {
      notificationListeners.push(listener);
      return () => {
        const index = notificationListeners.indexOf(listener);
        if (index >= 0) notificationListeners.splice(index, 1);
      };
    },
    onAppEvent() {
      return () => {};
    },
    onResync(listener) {
      resyncListeners.push(listener);
      return () => {
        const index = resyncListeners.indexOf(listener);
        if (index >= 0) resyncListeners.splice(index, 1);
      };
    },
    app: {
      pathname() {
        return mock.pathnameValue;
      },
      openSession(id) {
        openedSessions.push(id);
      },
      openHome() {},
      openView(id) {
        openedViews.push(id);
      },
      openSettings() {},
    },
    emitNotification(event) {
      for (const listener of [...notificationListeners]) listener(event);
    },
    emitResync() {
      for (const listener of [...resyncListeners]) listener();
    },
  };
  return mock;
}

async function loadFrontendModule(): Promise<{
  activate: (ctx: PluginFrontendContext) => PluginCleanup | void;
}> {
  const moduleUrl = `${pathToFileURL(path.join(distDir, "main.js")).href}?test=${Date.now()}-${Math.random()}`;
  return (await import(moduleUrl)) as {
    activate: (ctx: PluginFrontendContext) => PluginCleanup | void;
  };
}

test("dist/main.js registers Launchpad, 0.9.3 dockable page window, top-bar iconOnly action, selection action, and transcript entry action", async (t) => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("fetch must not be called by activate/notifications");
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const mod = await loadFrontendModule();
  const ctx = createFrontendMock();
  ctx.rpcHandler = (op) => {
    if (op === "sessions.list") {
      return { linkedChatIds: ["chat-linked"], recentSessions: [] };
    }
    if (op === "status") {
      return { pendingCount: 0 };
    }
    return {};
  };

  const cleanup = mod.activate(ctx);
  assert.equal(typeof cleanup, "function");
  // Wait a microtask for initial syncLinkedChatIds to settle.
  await new Promise((r) => setTimeout(r, 10));

  // Launchpad view + sidebar action
  assert.ok(ctx.views.has("launchpad"));
  assert.ok(ctx.actions.has("open-launchpad"));
  ctx.actions.get("open-launchpad")?.run({});
  assert.deepEqual(ctx.openedViews, ["launchpad"]);

  // 0.9.3 dockable floating window registered (and not duplicate sidePanel)
  const briefWin = ctx.pageWindows.get("session-brief");
  assert.ok(briefWin);
  assert.equal(briefWin?.presentation, "floating");
  assert.equal(briefWin?.dockable, true);
  assert.equal(ctx.sidePanels.size, 0);

  // Top-bar iconOnly action with keyboard shortcut scope
  const openBrief = ctx.actions.get("open-brief");
  assert.ok(openBrief);
  assert.deepEqual(openBrief?.shortcut, {
    scope: { sessions: ["teaching", "practice"] },
  });
  const topBarPlacement = ctx.placements.find(
    (p) => p.id === "open-brief-top-bar",
  );
  assert.deepEqual(topBarPlacement, {
    id: "open-brief-top-bar",
    actionId: "open-brief",
    location: "top-bar",
    sessions: ["teaching", "practice"],
    iconOnly: true,
  });

  const fakeTarget = {} as NonNullable<PluginSelection["surfaceTarget"]>;
  openBrief?.run({
    placement: "top-bar",
    surface: "session",
    sessionId: "chat-linked",
    kind: "teaching",
    surfaceTarget: fakeTarget,
  });
  assert.equal(ctx.openedWindows.length, 1);
  assert.equal(ctx.openedWindows[0].id, "session-brief");
  assert.equal(ctx.openedWindows[0].target, fakeTarget);

  // 0.9.0 / 0.9.1 selection action: visible ONLY for linked sessions, uses markdown ?? text
  const selAction = ctx.selectionActions.get("save-for-t3");
  assert.ok(selAction);
  const linkedSelection: PluginSelection = {
    text: "plain fallback",
    markdown: "**Markdown** insight",
    source: { kind: "message", messageId: "m-1" },
    selector: { start: 0, end: 14, prefix: "", suffix: "" },
    sessionId: "chat-linked",
    kind: "teaching",
    surfaceTarget: fakeTarget,
    signal: new AbortController().signal,
  };
  const unrelatedSelection: PluginSelection = {
    ...linkedSelection,
    sessionId: "chat-chess",
  };
  assert.equal(selAction?.visible?.(linkedSelection), true);
  assert.equal(selAction?.visible?.(unrelatedSelection), false);
  await selAction?.run(linkedSelection);
  const saveCall = ctx.rpcCalls.find((c) => c.op === "session.saveNote");
  assert.deepEqual(saveCall?.input, {
    chatId: "chat-linked",
    markdown: "**Markdown** insight",
    source: "selection",
    messageId: "m-1",
  });

  // 0.9.3 transcript entry action: visible ONLY on non-streaming tutor messages in linked chats
  const entryAction = ctx.transcriptEntryActions.get("save-entry-for-t3");
  assert.ok(entryAction);
  const tutorEntry: PluginTranscriptEntry = {
    id: "entry-1",
    sessionId: "chat-linked",
    kind: "message",
    author: "tutor",
    streaming: false,
  };
  assert.deepEqual(entryAction?.button(tutorEntry), {
    label: "Save takeaway for T3",
    icon: "bookmark",
  });
  assert.equal(
    entryAction?.button({ ...tutorEntry, streaming: true }),
    null,
  );
  assert.equal(
    entryAction?.button({ ...tutorEntry, author: "learner" }),
    null,
  );
  assert.equal(
    entryAction?.button({ ...tutorEntry, sessionId: "chat-chess" }),
    null,
  );

  // session-request notification opens launchpad when outside a chat, never hijacks active chat
  ctx.openedViews.length = 0;
  ctx.pathnameValue = "/";
  ctx.emitNotification({
    pluginId: "t3-code-bridge",
    topic: "session-request",
    data: { requestId: "req_1" },
  });
  assert.deepEqual(ctx.openedViews, ["launchpad"]);

  ctx.openedViews.length = 0;
  ctx.pathnameValue = "/chat/chat-linked";
  ctx.emitNotification({
    pluginId: "t3-code-bridge",
    topic: "session-request",
    data: { requestId: "req_2" },
  });
  assert.deepEqual(ctx.openedViews, []);

  assert.equal(fetchCalled, false);

  if (typeof cleanup === "function") cleanup();
  assert.equal(ctx.views.size, 0);
  assert.equal(ctx.actions.size, 0);
  assert.equal(ctx.placements.length, 0);
  assert.equal(ctx.pageWindows.size, 0);
  assert.equal(ctx.selectionActions.size, 0);
  assert.equal(ctx.transcriptEntryActions.size, 0);
});

test("dist/main.js falls back to registerSidePanel on LearnHarness 0.9.0-0.9.2 hosts without registerPageWindow", async () => {
  const mod = await loadFrontendModule();
  const ctx = createFrontendMock({
    supportsPageWindow: false,
    supportsSidePanel: true,
    supportsTranscriptEntryAction: false,
  });
  const cleanup = mod.activate(ctx);
  assert.equal(ctx.pageWindows.size, 0);
  assert.ok(ctx.sidePanels.has("session-brief"));
  assert.ok(ctx.actions.has("open-brief"));
  assert.equal(ctx.transcriptEntryActions.size, 0);
  if (typeof cleanup === "function") cleanup();
  assert.equal(ctx.sidePanels.size, 0);
});
