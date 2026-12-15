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
  settingsMount: PluginView["mount"] | null;
  notificationListeners: Array<(event: PluginNotification) => void>;
  resyncListeners: Array<() => void>;
  cleanups: Array<() => void | Promise<void>>;
  openedViews: string[];
  openedSessions: string[];
  pathnameValue: string;
  emitNotification(event: PluginNotification): void;
  emitResync(): void;
}

function createFrontendMock(): FrontendMock {
  const controller = new AbortController();
  const views = new Map<string, PluginView>();
  const actions = new Map<string, PluginAction>();
  const placements: PluginActionPlacement[] = [];
  const notificationListeners: Array<(event: PluginNotification) => void> = [];
  const resyncListeners: Array<() => void> = [];
  const cleanups: Array<() => void | Promise<void>> = [];
  const openedViews: string[] = [];
  const openedSessions: string[] = [];

  const mock: FrontendMock = {
    manifest: {
      apiVersion: 1,
      id: "t3-curriculum-bridge",
      name: "T3 Curriculum Bridge",
      version: "0.1.0",
      minAppVersion: "0.8.0",
      main: "main.js",
      backend: "backend.cjs",
      styles: "styles.css",
    },
    signal: controller.signal,
    controller,
    views,
    actions,
    placements,
    settingsMount: null,
    notificationListeners,
    resyncListeners,
    cleanups,
    openedViews,
    openedSessions,
    pathnameValue: "/",
    cleanup(dispose) {
      cleanups.push(dispose);
    },
    registerView(view) {
      if (views.has(view.id)) throw new Error(`Duplicate view ${view.id}`);
      views.set(view.id, view);
      return () => views.delete(view.id);
    },
    registerAction(action) {
      if (actions.has(action.id)) throw new Error(`Duplicate action ${action.id}`);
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
    refreshActions() {},
    refreshSubmissions() {},
    registerSettings(mount) {
      mock.settingsMount = mount;
      return () => {
        if (mock.settingsMount === mount) mock.settingsMount = null;
      };
    },
    async call() {
      return {} as never;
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
  const moduleUrl = `${pathToFileURL(path.join(distDir, "main.js")).href}?test=${Date.now()}`;
  return (await import(moduleUrl)) as {
    activate: (ctx: PluginFrontendContext) => PluginCleanup | void;
  };
}

test("dist/main.js exports activate and registers the launchpad view, action, placement and settings", async (t) => {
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
  assert.equal(typeof mod.activate, "function");
  const ctx = createFrontendMock();
  const cleanup = mod.activate(ctx);
  assert.equal(typeof cleanup, "function");

  const view = ctx.views.get("launchpad");
  assert.ok(view, "launchpad view registered");
  assert.equal(view?.name, "T3 Study");
  assert.equal(typeof view?.mount, "function");

  const action = ctx.actions.get("open-launchpad");
  assert.ok(action, "open-launchpad action registered");
  assert.equal(action?.name, "T3 Study");
  assert.equal(typeof action?.icon, "string");
  assert.ok(String(action?.icon).includes("<svg"));
  action?.run({});
  assert.deepEqual(ctx.openedViews, ["launchpad"]);

  assert.deepEqual(ctx.placements, [
    {
      id: "open-launchpad-sidebar",
      actionId: "open-launchpad",
      location: "sidebar",
    },
  ]);
  assert.equal(typeof ctx.settingsMount, "function");
  assert.equal(ctx.notificationListeners.length, 1);
  assert.equal(ctx.resyncListeners.length, 1);
  assert.equal(ctx.cleanups.length, 1);

  // session-request opens the launchpad when not already inside a chat.
  ctx.openedViews.length = 0;
  ctx.pathnameValue = "/";
  ctx.emitNotification({
    pluginId: "t3-curriculum-bridge",
    topic: "session-request",
    data: { requestId: "req_1" },
  });
  assert.deepEqual(ctx.openedViews, ["launchpad"]);

  // Never hijack an active chat session.
  ctx.openedViews.length = 0;
  ctx.pathnameValue = "/chat/abc123";
  ctx.emitNotification({
    pluginId: "t3-curriculum-bridge",
    topic: "session-request",
    data: { requestId: "req_2" },
  });
  assert.deepEqual(ctx.openedViews, []);
  assert.equal(fetchCalled, false, "notifications must never auto-start a session");

  // Resync listener is wired without throwing.
  ctx.emitResync();

  // Cleanup removes all registrations and subscriptions.
  if (typeof cleanup === "function") cleanup();
  assert.equal(ctx.views.size, 0);
  assert.equal(ctx.actions.size, 0);
  assert.equal(ctx.placements.length, 0);
  assert.equal(ctx.settingsMount, null);
  assert.equal(ctx.notificationListeners.length, 0);
  assert.equal(ctx.resyncListeners.length, 0);

  // No navigation after cleanup.
  ctx.openedViews.length = 0;
  ctx.pathnameValue = "/";
  ctx.emitNotification({
    pluginId: "t3-curriculum-bridge",
    topic: "session-request",
    data: { requestId: "req_3" },
  });
  assert.deepEqual(ctx.openedViews, []);
});

test("frontend activation cleanup runs when the activation signal aborts", async () => {
  const mod = await loadFrontendModule();
  const ctx = createFrontendMock();
  mod.activate(ctx);
  assert.ok(ctx.views.has("launchpad"));
  ctx.controller.abort();
  assert.equal(ctx.views.size, 0);
  assert.equal(ctx.actions.size, 0);
  assert.equal(ctx.placements.length, 0);
  assert.equal(ctx.notificationListeners.length, 0);
  assert.equal(ctx.resyncListeners.length, 0);
});

test("regression: cold-start opens launchpad when pendingCount > 0 unless already in a chat", async () => {
  const mod = await loadFrontendModule();

  // On home route with pendingCount > 0 -> opens launchpad.
  const homeCtx = createFrontendMock();
  homeCtx.pathnameValue = "/";
  homeCtx.call = async (op) => {
    if (op === "status") return { pendingCount: 2 } as never;
    return {} as never;
  };
  const cleanupHome = mod.activate(homeCtx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(homeCtx.openedViews, ["launchpad"]);
  if (typeof cleanupHome === "function") cleanupHome();

  // Inside /chat/abc with pendingCount > 0 -> never hijacks navigation.
  const chatCtx = createFrontendMock();
  chatCtx.pathnameValue = "/chat/abc";
  chatCtx.call = async (op) => {
    if (op === "status") return { pendingCount: 2 } as never;
    return {} as never;
  };
  const cleanupChat = mod.activate(chatCtx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(chatCtx.openedViews, []);
  if (typeof cleanupChat === "function") cleanupChat();
});

test("regression: launchpad preserves <details> promptOpen and draft text across background refresh", async (t) => {
  class MiniElement {
    tagName: string;
    className = "";
    textContent = "";
    value = "";
    type = "";
    disabled = false;
    open = false;
    rows = 0;
    title = "";
    placeholder = "";
    style: Record<string, string> = {};
    dataset: Record<string, string> = {};
    children: MiniElement[] = [];
    parent: MiniElement | null = null;
    listeners = new Map<string, Array<() => void>>();
    classList = {
      contains: (cls: string) => this.className.split(/\s+/).includes(cls),
    };
    constructor(tag: string) {
      this.tagName = tag.toLowerCase();
    }
    append(...nodes: MiniElement[]): void {
      for (const node of nodes) {
        node.parent = this;
        this.children.push(node);
      }
    }
    replaceChildren(...nodes: MiniElement[]): void {
      for (const child of this.children) child.parent = null;
      this.children = [];
      this.append(...nodes);
    }
    setAttribute(): void {}
    addEventListener(type: string, fn: () => void): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(type: string): void {
      for (const fn of this.listeners.get(type) ?? []) fn();
    }
    contains(target: unknown): boolean {
      if (target === this) return true;
      return this.children.some((child) => child.contains(target));
    }
    findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
      const out: MiniElement[] = [];
      if (pred(this)) out.push(this);
      for (const child of this.children) out.push(...child.findAll(pred));
      return out;
    }
  }

  const prevDocument = globalThis.document;
  const fakeDoc = {
    activeElement: null as MiniElement | null,
    createElement: (tag: string) => new MiniElement(tag),
  };
  (globalThis as unknown as { document: typeof fakeDoc }).document = fakeDoc;
  t.after(() => {
    (globalThis as unknown as { document: typeof prevDocument }).document =
      prevDocument;
  });

  const mod = await loadFrontendModule();
  const ctx = createFrontendMock();
  ctx.call = async (op) => {
    if (op === "status") {
      return {
        config: {
          vaultDir: "/vault",
          bridgeDir: "/bridge",
          learnHarnessDataDir: "/data",
          learnHarnessExePath: "/apps/learnharness",
          terminologyLanguage: "en",
          defaultExplanationLanguage: "auto",
        },
        configFilePath: "/config.json",
        pendingCount: 1,
        courseCount: 0,
        linkedSessionCount: 0,
        bridgeDirExists: true,
        vaultDirExists: true,
      } as never;
    }
    if (op === "queue.list") {
      return {
        pending: [
          {
            id: "req_preserve_1",
            sourceType: "curriculum",
            mode: "teach",
            title: "Preserve prompt test",
            goal: "Goal",
            openingPrompt: "Original prompt",
          },
        ],
        recent: [],
      } as never;
    }
    if (op === "courses.list") {
      return { courses: [], upcomingDeadlines: [], recentSessions: [] } as never;
    }
    return {} as never;
  };

  const cleanup = mod.activate(ctx);
  const view = ctx.views.get("launchpad");
  assert.ok(view);

  const container = new MiniElement("div");
  const mountController = new AbortController();
  view.mount(container as unknown as HTMLElement, mountController.signal);
  await new Promise((resolve) => setTimeout(resolve, 25));

  const details1 = container.findAll((el) => el.tagName === "details")[0];
  const textarea1 = container.findAll((el) => el.tagName === "textarea")[0];
  assert.ok(details1 && textarea1);
  assert.equal(details1.open, false);

  // User opens <details>, focuses textarea, and edits draft text.
  details1.open = true;
  details1.dispatch("toggle");
  fakeDoc.activeElement = textarea1;
  textarea1.value = "Edited draft prompt";
  textarea1.dispatch("input");

  // Background refresh while textarea is focused defers re-render until blur.
  ctx.emitNotification({
    pluginId: "t3-curriculum-bridge",
    topic: "queue-changed",
    data: { pendingCount: 1 },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(
    container.findAll((el) => el.tagName === "textarea")[0],
    textarea1,
    "active textarea must not be replaced mid-typing",
  );

  // Blur triggers the deferred render, preserving both promptOpen and draft text.
  fakeDoc.activeElement = null;
  textarea1.dispatch("blur");
  const details2 = container.findAll((el) => el.tagName === "details")[0];
  const textarea2 = container.findAll((el) => el.tagName === "textarea")[0];
  assert.equal(details2.open, true);
  assert.equal(textarea2.value, "Edited draft prompt");

  mountController.abort();
  if (typeof cleanup === "function") cleanup();
});
