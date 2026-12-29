import type {
  PluginAction,
  PluginActionContext,
  PluginActionPlacement,
  PluginCleanup,
  PluginCodeHighlightRange,
  PluginFrontendContext,
  PluginPageWindowRegistration,
  PluginSelection,
  PluginSidePanelContext,
  PluginSidePanelRegistration,
  PluginTranscriptEntryActionRegistration,
  PluginView,
  PluginWidgetHandle,
  PluginSettingsSchema,
} from "./plugin-types.js";

/* -------------------------------------------------------------------------- */
/* Shared UI data shapes (mirroring backend payloads)                         */
/* -------------------------------------------------------------------------- */

interface UiLanguagePolicy {
  explanationLanguage?: string;
  terminologyLanguage?: string;
  notes?: string;
}

interface UiMaterialRef {
  path: string;
  label?: string;
  pages?: string;
  section?: string;
  kind?: string;
}

interface UiKeyFile {
  path: string;
  role: string;
  lines?: string;
  excerpt?: string;
}

interface UiProjectContext {
  projectName?: string;
  projectRoot?: string;
  repoSummary?: string;
  focusQuestion?: string;
  keyFiles?: UiKeyFile[];
  architectureNotes?: string;
  relatedConcepts?: string[];
}

interface UiSessionRequest {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
  sourceType: string;
  mode: string;
  title: string;
  goal: string;
  openingPrompt: string;
  materialRefs?: UiMaterialRef[];
  projectContext?: UiProjectContext;
  graphPropositions?: Array<{ id: string; name: string; statement: string }>;
  language?: UiLanguagePolicy;
  priority?: string;
  estimatedMinutes?: number;
  chatId?: string;
}

interface UiOutcome {
  recordedAt: string;
  summary: string;
  coveredObjectives?: string[];
  misconceptions?: string[];
  confidence?: string;
  recommendedNext?: string;
}

interface UiSavedNote {
  id: string;
  savedAt: string;
  source: "selection" | "entry";
  markdown: string;
  messageId?: string;
  entryId?: string;
}

interface UiSessionLink {
  chatId: string;
  requestId?: string;
  sourceType: string;
  mode: string;
  title: string;
  projectName?: string;
  projectRoot?: string;
  linkedAt: string;
  lastSyncedAt?: string;
  outcomes?: UiOutcome[];
  savedNotes?: UiSavedNote[];
}

interface StatusResult {
  config: {
    bridgeDir: string;
    learnHarnessDataDir: string;
    learnHarnessExePath: string;
    terminologyLanguage: string;
    defaultExplanationLanguage: string;
  };
  configFilePath: string;
  pendingCount: number;
  linkedSessionCount: number;
  bridgeDirExists: boolean;
}

interface QueueListResult {
  pending: UiSessionRequest[];
  recent: UiSessionRequest[];
}

interface SessionsListResult {
  generatedAt?: string;
  linkedChatIds?: string[];
  recentSessions: UiSessionLink[];
}

interface SessionBriefResult {
  linked: boolean;
  chatId: string;
  link: UiSessionLink | null;
  request: UiSessionRequest | null;
  pendingCount: number;
  languagePolicy: UiLanguagePolicy;
  recentOutcomes: Array<UiOutcome & { chatId?: string; sessionTitle?: string }>;
}

interface CardState {
  promptDraft?: string;
  promptOpen?: boolean;
  busy?: boolean;
  error?: string;
  startFailed?: boolean;
  copied?: boolean;
  notice?: string;
}

interface ActiveView {
  refresh(): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Small DOM and formatting helpers                                           */
/* -------------------------------------------------------------------------- */

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sourceLabel(sourceType: string): string {
  switch (sourceType) {
    case "codebase":
      return "Codebase";
    case "adhoc":
      return "Ad-hoc";
    default:
      return sourceType || "Other";
  }
}

function modeLabel(mode: string): string {
  return mode === "practice" ? "Practice" : "Teach";
}

function capitalize(value: string): string {
  return value.length > 0 ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}

function formatOrderedTime(value: string | undefined): string {
  if (!value) return "";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  try {
    return new Date(parsed).toLocaleString();
  } catch {
    return value;
  }
}

function defaultEffectivePrompt(request: UiSessionRequest): string {
  if (typeof request.openingPrompt === "string" && request.openingPrompt.trim()) {
    return request.openingPrompt;
  }
  if (typeof request.goal === "string" && request.goal.trim()) {
    return request.goal;
  }
  return request.title ?? "";
}

function effectivePromptFor(
  request: UiSessionRequest,
  state: CardState,
): string {
  return state.promptDraft !== undefined
    ? state.promptDraft
    : defaultEffectivePrompt(request);
}

function notificationTopic(event: unknown): string {
  if (typeof event === "string") return event;
  if (isRecord(event)) {
    for (const key of ["topic", "type", "event"]) {
      const value = event[key];
      if (typeof value === "string") return value;
    }
  }
  return "";
}

const EXTENSION_LANGUAGES: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  swift: "swift",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  css: "css",
  html: "html",
  xml: "xml",
  md: "markdown",
  cuda: "cpp",
  cu: "cpp",
};

function inferCodeLanguage(filePath: string): string {
  const dot = filePath.lastIndexOf(".");
  if (dot < 0) return "";
  const ext = filePath.slice(dot + 1).toLowerCase();
  return EXTENSION_LANGUAGES[ext] ?? "";
}

function applyHighlightRanges(
  codeEl: HTMLElement,
  text: string,
  ranges: readonly PluginCodeHighlightRange[],
): void {
  codeEl.replaceChildren();
  let cursor = 0;
  for (const range of ranges) {
    const start = Math.max(cursor, Math.min(range.from, text.length));
    const end = Math.max(start, Math.min(range.to, text.length));
    if (start > cursor) {
      codeEl.append(document.createTextNode(text.slice(cursor, start)));
    }
    if (end > start) {
      const span = createElement("span", "t3cb-hl-token", text.slice(start, end));
      span.style.setProperty("--t3cb-hl-light", range.light);
      span.style.setProperty("--t3cb-hl-dark", range.dark);
      codeEl.append(span);
    }
    cursor = end;
  }
  if (cursor < text.length) {
    codeEl.append(document.createTextNode(text.slice(cursor)));
  }
}

function renderCodeExcerpt(
  ctx: PluginFrontendContext,
  excerpt: string,
  filePath: string,
  signal: AbortSignal,
): HTMLElement {
  const pre = createElement("pre", "t3cb-code-excerpt");
  const code = createElement("code", "t3cb-code-excerpt-inner", excerpt);
  pre.append(code);

  const language = inferCodeLanguage(filePath);
  if (
    language &&
    typeof ctx.ui?.highlightCode === "function" &&
    !signal.aborted
  ) {
    void ctx.ui
      .highlightCode({ text: excerpt, language }, { signal })
      .then((result) => {
        if (signal.aborted || result.status !== "highlighted") return;
        applyHighlightRanges(code, excerpt, result.ranges);
      })
      .catch(() => {
        // Keep plain monospace fallback on highlight failure or abort.
      });
  }
  return pre;
}

function renderSessionLinks(
  ctx: PluginFrontendContext,
  links: UiSessionLink[],
): HTMLElement {
  const wrap = createElement("div", "t3cb-session-links");
  for (const link of links) {
    if (!link || typeof link.chatId !== "string" || !link.chatId) continue;
    const button = createElement("button", "t3cb-session-link");
    button.type = "button";
    const title = createElement(
      "span",
      "t3cb-session-link-title",
      link.title || "Untitled session",
    );
    const outcomeCount = Array.isArray(link.outcomes) ? link.outcomes.length : 0;
    const noteCount = Array.isArray(link.savedNotes)
      ? link.savedNotes.length
      : 0;
    const metaParts = [
      modeLabel(link.mode),
      link.projectName ?? sourceLabel(link.sourceType),
      `${outcomeCount} outcome${outcomeCount === 1 ? "" : "s"}`,
      ...(noteCount > 0
        ? [`${noteCount} note${noteCount === 1 ? "" : "s"}`]
        : []),
    ];
    const meta = createElement(
      "span",
      "t3cb-session-link-meta",
      metaParts.join(" · "),
    );
    button.append(title, meta);
    button.addEventListener("click", () => {
      try {
        ctx.app.openSession(link.chatId);
      } catch {
        // Navigation failures are host-reported.
      }
    });
    wrap.append(button);
  }
  return wrap;
}

/* -------------------------------------------------------------------------- */
/* Launchpad view                                                             */
/* -------------------------------------------------------------------------- */

function mountLaunchpad(
  ctx: PluginFrontendContext,
  container: HTMLElement,
  signal: AbortSignal,
  activeViews: Set<ActiveView>,
  onSessionsSynced: (chatIds: string[]) => void,
): PluginCleanup {
  container.replaceChildren();
  const root = createElement("div", "t3cb-root");
  container.append(root);

  const cardStates = new Map<string, CardState>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;
  let deferredRender = false;
  let loadSequence = 0;
  let initialLoading = true;
  let loadError: string | null = null;
  let status: StatusResult | null = null;
  let queueData: QueueListResult = { pending: [], recent: [] };
  let sessionsData: SessionsListResult = { recentSessions: [] };

  function isAlive(): boolean {
    return !disposed && !signal.aborted;
  }

  function isEditingPrompt(): boolean {
    if (typeof document === "undefined") return false;
    const active = document.activeElement;
    if (!active || typeof active !== "object") return false;
    const el = active as HTMLElement;
    return Boolean(
      root.contains(el) &&
        el.classList &&
        el.classList.contains("t3cb-textarea"),
    );
  }

  function setTimer(fn: () => void, ms: number): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (isAlive()) fn();
    }, ms);
    timers.add(timer);
  }

  async function refresh(): Promise<void> {
    if (!isAlive()) return;
    const sequence = ++loadSequence;
    try {
      const [nextStatus, nextQueue, nextSessions] = await Promise.all([
        ctx.call<StatusResult>("status"),
        ctx.call<QueueListResult>("queue.list"),
        ctx.call<SessionsListResult>("sessions.list"),
      ]);
      if (!isAlive() || sequence !== loadSequence) return;
      status = nextStatus;
      queueData = {
        pending: Array.isArray(nextQueue?.pending) ? nextQueue.pending : [],
        recent: Array.isArray(nextQueue?.recent) ? nextQueue.recent : [],
      };
      sessionsData = {
        linkedChatIds: Array.isArray(nextSessions?.linkedChatIds)
          ? nextSessions.linkedChatIds
          : [],
        recentSessions: Array.isArray(nextSessions?.recentSessions)
          ? nextSessions.recentSessions
          : [],
      };
      if (sessionsData.linkedChatIds) {
        onSessionsSynced(sessionsData.linkedChatIds);
      }
      loadError = null;
    } catch (error) {
      if (!isAlive() || sequence !== loadSequence) return;
      loadError = errorMessage(error);
    } finally {
      if (isAlive() && sequence === loadSequence) {
        initialLoading = false;
        render(false);
      }
    }
  }

  async function handleStart(
    request: UiSessionRequest,
    state: CardState,
  ): Promise<void> {
    if (state.busy || !isAlive()) return;
    const promptText = effectivePromptFor(request, state);
    if (!promptText.trim()) {
      state.error =
        "The opening prompt is empty. Write a prompt or use Copy Prompt after adding one.";
      state.startFailed = true;
      render(true);
      return;
    }

    state.busy = true;
    state.error = undefined;
    state.startFailed = false;
    state.notice = undefined;
    render(true);

    let createdChatId: string | null = null;
    try {
      const response = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: request.title,
          ...(request.mode === "practice" ? { kind: "practice" } : {}),
          ...(request.graphPropositions?.length
            ? { graphContext: { propositions: request.graphPropositions } }
            : {}),
        }),
      });
      if (!response.ok) {
        let detail = "";
        try {
          const body = await response.text();
          if (body) detail = `: ${body.slice(0, 300)}`;
        } catch {
          // Ignore unreadable error bodies.
        }
        throw new Error(
          `POST /api/chats failed with HTTP ${response.status}${detail}`,
        );
      }
      const data: unknown = await response.json();
      const id = isRecord(data) && typeof data.id === "string" ? data.id : "";
      if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        throw new Error("POST /api/chats returned an invalid session id");
      }
      createdChatId = id;
      window.sessionStorage.setItem(
        `lh.openingPrompt.${id}`,
        JSON.stringify({ text: promptText, attempted: false }),
      );
      await ctx.call("queue.markStarted", {
        requestId: request.id,
        chatId: id,
      });
      state.busy = false;
      ctx.app.openSession(id);
    } catch (error) {
      if (createdChatId) {
        try {
          window.sessionStorage.removeItem(`lh.openingPrompt.${createdChatId}`);
        } catch {
          // Best-effort cleanup of orphaned pending prompt.
        }
      }
      state.busy = false;
      state.startFailed = true;
      state.error = `Could not start session: ${errorMessage(error)}. Copy the prompt and paste it into a new chat instead.`;
      if (isAlive()) render(true);
      return;
    }

    if (isAlive()) void refresh();
  }

  async function handleCopy(
    request: UiSessionRequest,
    state: CardState,
  ): Promise<void> {
    const promptText = effectivePromptFor(request, state);
    try {
      await navigator.clipboard.writeText(promptText);
      if (!isAlive()) return;
      state.copied = true;
      state.notice = "Prompt copied to clipboard.";
      render(true);
      setTimer(() => {
        state.copied = false;
        render(false);
      }, 2000);
    } catch (error) {
      if (!isAlive()) return;
      state.copied = false;
      state.error = `Could not copy prompt: ${errorMessage(error)}. Select the prompt text and copy it manually.`;
      render(true);
    }
  }

  async function handleDismiss(
    request: UiSessionRequest,
    state: CardState,
  ): Promise<void> {
    if (state.busy || !isAlive()) return;
    state.busy = true;
    state.error = undefined;
    render(true);
    try {
      await ctx.call("queue.dismiss", { requestId: request.id });
      if (!isAlive()) return;
      cardStates.delete(request.id);
      await refresh();
    } catch (error) {
      if (!isAlive()) return;
      state.busy = false;
      state.error = `Could not dismiss request: ${errorMessage(error)}`;
      render(true);
    }
  }

  function makeBadge(text: string, className: string): HTMLElement {
    return createElement("span", `t3cb-badge ${className}`, text);
  }

  function renderRequestCard(request: UiSessionRequest): HTMLElement {
    const state = cardStates.get(request.id) ?? {};
    cardStates.set(request.id, state);

    const card = createElement("article", "t3cb-card");
    card.dataset.requestId = request.id;

    const top = createElement("div", "t3cb-card-top");
    const badges = createElement("div", "t3cb-badges");
    badges.append(
      makeBadge(
        sourceLabel(request.sourceType),
        `t3cb-badge-source t3cb-source-${request.sourceType}`,
      ),
      makeBadge(
        modeLabel(request.mode),
        `t3cb-badge-mode t3cb-mode-${request.mode}`,
      ),
    );
    if (request.priority) {
      badges.append(
        makeBadge(
          `${capitalize(request.priority)} priority`,
          `t3cb-badge-priority t3cb-priority-${request.priority}`,
        ),
      );
    }
    if (request.estimatedMinutes) {
      badges.append(
        makeBadge(`~${request.estimatedMinutes} min`, "t3cb-badge-neutral"),
      );
    }
    const language =
      request.language?.explanationLanguage ??
      status?.config.defaultExplanationLanguage ??
      "auto";
    badges.append(makeBadge(`Language: ${language}`, "t3cb-badge-neutral"));
    if (request.projectContext?.projectName) {
      badges.append(
        makeBadge(request.projectContext.projectName, "t3cb-badge-tag"),
      );
    }
    top.append(badges);

    if (request.createdAt) {
      const time = createElement(
        "span",
        "t3cb-time",
        formatOrderedTime(request.createdAt),
      );
      time.title = request.createdAt;
      top.append(time);
    }
    card.append(top);

    card.append(
      createElement("h3", "t3cb-card-title", request.title || "Untitled request"),
    );
    if (request.goal) {
      card.append(createElement("p", "t3cb-goal", request.goal));
    }

    if (request.projectContext?.focusQuestion) {
      card.append(
        createElement(
          "p",
          "t3cb-meta",
          `Focus question: ${request.projectContext.focusQuestion}`,
        ),
      );
    }

    const materialRefs = request.materialRefs ?? [];
    const keyFiles = request.projectContext?.keyFiles ?? [];
    if (materialRefs.length > 0 || keyFiles.length > 0) {
      const refsBox = createElement("div", "t3cb-refs");
      if (keyFiles.length > 0) {
        refsBox.append(createElement("div", "t3cb-refs-label", "Key files"));
        const list = createElement("ul", "t3cb-ref-list");
        for (const keyFile of keyFiles) {
          const item = createElement("li", "t3cb-ref-item");
          item.append(createElement("code", "t3cb-path", keyFile.path));
          const extras = [
            keyFile.role,
            keyFile.lines ? `lines ${keyFile.lines}` : undefined,
          ]
            .filter(Boolean)
            .join(" · ");
          if (extras) {
            item.append(createElement("span", "t3cb-ref-meta", ` ${extras}`));
          }
          if (keyFile.excerpt && keyFile.excerpt.trim().length > 0) {
            item.append(
              renderCodeExcerpt(ctx, keyFile.excerpt, keyFile.path, signal),
            );
          }
          list.append(item);
        }
        refsBox.append(list);
      }
      if (materialRefs.length > 0) {
        refsBox.append(
          createElement("div", "t3cb-refs-label", "Reference files"),
        );
        const list = createElement("ul", "t3cb-ref-list");
        for (const ref of materialRefs) {
          const item = createElement("li", "t3cb-ref-item");
          item.append(createElement("code", "t3cb-path", ref.path));
          const extras = [
            ref.label,
            ref.pages ? `pp. ${ref.pages}` : undefined,
            ref.section,
            ref.kind,
          ]
            .filter(Boolean)
            .join(" · ");
          if (extras) {
            item.append(createElement("span", "t3cb-ref-meta", ` ${extras}`));
          }
          list.append(item);
        }
        refsBox.append(list);
      }
      card.append(refsBox);
    }

    const details = createElement("details", "t3cb-prompt");
    details.open = Boolean(state.promptOpen);
    details.addEventListener("toggle", () => {
      state.promptOpen = details.open;
    });
    details.append(
      createElement(
        "summary",
        "t3cb-prompt-summary",
        "Opening prompt (editable)",
      ),
    );
    const textarea = createElement("textarea", "t3cb-textarea");
    textarea.rows = 6;
    textarea.value = effectivePromptFor(request, state);
    textarea.setAttribute(
      "aria-label",
      `Opening prompt for ${request.title || "request"}`,
    );
    textarea.addEventListener("input", () => {
      state.promptDraft = textarea.value;
    });
    textarea.addEventListener("blur", () => {
      if (deferredRender && isAlive()) {
        deferredRender = false;
        render(true);
      }
    });
    details.append(textarea);
    card.append(details);

    if (state.error) {
      const banner = createElement(
        "div",
        "t3cb-banner t3cb-banner-error",
        state.error,
      );
      banner.setAttribute("role", "alert");
      card.append(banner);
    } else if (state.notice) {
      card.append(
        createElement("div", "t3cb-banner t3cb-banner-ok", state.notice),
      );
    }

    const actions = createElement("div", "t3cb-card-actions");
    const startButton = createElement(
      "button",
      "t3cb-btn t3cb-btn-primary",
      state.busy ? "Starting…" : "Start Session",
    );
    startButton.type = "button";
    startButton.disabled = Boolean(state.busy);
    startButton.addEventListener("click", () => {
      void handleStart(request, state);
    });

    const copyButton = createElement(
      "button",
      `t3cb-btn t3cb-btn-copy${state.startFailed ? " t3cb-copy-fallback" : ""}`,
      state.copied ? "Copied!" : "Copy Prompt",
    );
    copyButton.type = "button";
    if (state.startFailed) {
      copyButton.title =
        "Copy the prompt manually and paste it into a new chat.";
    }
    copyButton.addEventListener("click", () => {
      void handleCopy(request, state);
    });

    const dismissButton = createElement(
      "button",
      "t3cb-btn t3cb-btn-ghost",
      "Dismiss",
    );
    dismissButton.type = "button";
    dismissButton.disabled = Boolean(state.busy);
    dismissButton.addEventListener("click", () => {
      void handleDismiss(request, state);
    });

    actions.append(startButton, copyButton, dismissButton);
    card.append(actions);
    return card;
  }

  function renderHeader(): HTMLElement {
    const header = createElement("header", "t3cb-header");
    const titleWrap = createElement("div", "t3cb-title-wrap");
    titleWrap.append(
      createElement("h1", "t3cb-title", "T3 Study"),
      createElement(
        "p",
        "t3cb-subtitle",
        "Codebase briefs and focused sessions from T3 Code",
      ),
    );
    header.append(titleWrap);

    const pills = createElement("div", "t3cb-header-pills");
    const pendingCount = Math.max(queueData.pending.length, 0);
    pills.append(
      createElement(
        "span",
        `t3cb-pill${pendingCount > 0 ? " t3cb-pill-accent" : ""}`,
        `${pendingCount} pending`,
      ),
    );
    if (status) {
      const bridgePill = createElement(
        "span",
        `t3cb-pill ${status.bridgeDirExists ? "t3cb-pill-ok" : "t3cb-pill-warn"}`,
        status.bridgeDirExists
          ? `Bridge ready · ${status.linkedSessionCount} linked`
          : `Bridge dir missing`,
      );
      bridgePill.title = status.config.bridgeDir;
      pills.append(bridgePill);
    }
    const refreshButton = createElement(
      "button",
      "t3cb-btn t3cb-btn-secondary",
      "Refresh",
    );
    refreshButton.type = "button";
    refreshButton.addEventListener("click", () => {
      void refresh();
    });
    pills.append(refreshButton);
    header.append(pills);
    return header;
  }

  function renderLinkedSessionsSection(): HTMLElement {
    const section = createElement("section", "t3cb-section");
    const heading = createElement("div", "t3cb-section-header");
    const recentSessions = sessionsData.recentSessions ?? [];
    heading.append(
      createElement(
        "h2",
        "t3cb-section-title",
        `Linked sessions (${recentSessions.length})`,
      ),
    );
    section.append(heading);

    if (recentSessions.length === 0) {
      section.append(
        createElement(
          "p",
          "t3cb-empty",
          "No linked sessions yet. Start a session from T3 Code to link its codebase brief, outcomes, and saved takeaways.",
        ),
      );
    } else {
      section.append(renderSessionLinks(ctx, recentSessions));
    }
    return section;
  }

  function render(force = false): void {
    if (!isAlive()) return;
    if (!force && isEditingPrompt()) {
      deferredRender = true;
      return;
    }
    deferredRender = false;
    root.replaceChildren();
    root.append(renderHeader());

    if (loadError) {
      const banner = createElement(
        "div",
        "t3cb-banner t3cb-banner-error",
        `Could not load T3 Study data: ${loadError}`,
      );
      banner.setAttribute("role", "alert");
      root.append(banner);
    }

    const pendingSection = createElement("section", "t3cb-section");
    const pendingHeader = createElement("div", "t3cb-section-header");
    pendingHeader.append(
      createElement(
        "h2",
        "t3cb-section-title",
        `Pending queue (${queueData.pending.length})`,
      ),
    );
    pendingSection.append(pendingHeader);

    if (initialLoading && !status && queueData.pending.length === 0) {
      pendingSection.append(createElement("p", "t3cb-empty", "Loading…"));
    } else if (queueData.pending.length === 0) {
      pendingSection.append(
        createElement(
          "p",
          "t3cb-empty",
          "No pending session requests. Ask T3 Code to open a LearnHarness study session for your current project to see it here.",
        ),
      );
    } else {
      const list = createElement("div", "t3cb-card-list");
      for (const request of queueData.pending) {
        list.append(renderRequestCard(request));
      }
      pendingSection.append(list);
    }
    root.append(pendingSection);

    if (queueData.recent.length > 0) {
      const recentSection = createElement("section", "t3cb-section");
      const recentHeader = createElement("div", "t3cb-section-header");
      recentHeader.append(
        createElement(
          "h2",
          "t3cb-section-title",
          `Recent requests (${queueData.recent.length})`,
        ),
      );
      recentSection.append(recentHeader);
      const list = createElement("div", "t3cb-recent-list");
      for (const request of queueData.recent.slice(0, 10)) {
        const item = createElement("div", "t3cb-recent-item");
        const info = createElement("div", "t3cb-recent-info");
        info.append(
          createElement(
            "span",
            "t3cb-recent-title",
            request.title || "Untitled request",
          ),
          createElement(
            "span",
            "t3cb-recent-meta",
            `${request.status ?? "unknown"} · ${modeLabel(request.mode)} · ${sourceLabel(request.sourceType)}`,
          ),
        );
        item.append(info);
        if (request.chatId && /^[A-Za-z0-9_-]+$/.test(request.chatId)) {
          const openButton = createElement(
            "button",
            "t3cb-btn t3cb-btn-ghost",
            "Open session",
          );
          openButton.type = "button";
          openButton.addEventListener("click", () => {
            try {
              ctx.app.openSession(request.chatId as string);
            } catch {
              // Navigation failures are host-reported.
            }
          });
          item.append(openButton);
        }
        list.append(item);
      }
      recentSection.append(list);
      root.append(recentSection);
    }

    root.append(renderLinkedSessionsSection());
  }

  const viewEntry: ActiveView = { refresh };
  activeViews.add(viewEntry);

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", cleanup);
    activeViews.delete(viewEntry);
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    container.replaceChildren();
  }

  signal.addEventListener("abort", cleanup, { once: true });
  void refresh();
  return cleanup;
}

/* -------------------------------------------------------------------------- */
/* T3 Brief companion (dockable floating window / right-panel tab)            */
/* -------------------------------------------------------------------------- */

function mountBriefCompanion(
  ctx: PluginFrontendContext,
  container: HTMLElement,
  panelCtx: PluginSidePanelContext,
  activeViews: Set<ActiveView>,
): PluginCleanup {
  container.replaceChildren();
  const root = createElement("div", "t3cb-panel");
  container.append(root);

  const signal = panelCtx.signal;
  let disposed = false;
  let loadSequence = 0;
  let loading = true;
  let loadError: string | null = null;
  let briefData: SessionBriefResult | null = null;
  let statusNotice: string | null = null;

  function isAlive(): boolean {
    return !disposed && !signal.aborted;
  }

  async function refresh(): Promise<void> {
    if (!isAlive()) return;
    const sequence = ++loadSequence;
    if (panelCtx.surface !== "session") {
      try {
        const nextStatus = await ctx.call<StatusResult>("status");
        if (!isAlive() || sequence !== loadSequence) return;
        briefData = {
          linked: false,
          chatId: "",
          link: null,
          request: null,
          pendingCount: nextStatus?.pendingCount ?? 0,
          languagePolicy: {
            explanationLanguage:
              nextStatus?.config.defaultExplanationLanguage ?? "auto",
            terminologyLanguage: "en",
          },
          recentOutcomes: [],
        };
        loadError = null;
      } catch (error) {
        if (!isAlive() || sequence !== loadSequence) return;
        loadError = errorMessage(error);
      } finally {
        if (isAlive() && sequence === loadSequence) {
          loading = false;
          render();
        }
      }
      return;
    }

    try {
      const nextBrief = await ctx.call<SessionBriefResult>("session.brief", {
        chatId: panelCtx.sessionId,
      });
      if (!isAlive() || sequence !== loadSequence) return;
      briefData = nextBrief;
      loadError = null;
    } catch (error) {
      if (!isAlive() || sequence !== loadSequence) return;
      loadError = errorMessage(error);
    } finally {
      if (isAlive() && sequence === loadSequence) {
        loading = false;
        render();
      }
    }
  }

  async function handleDeleteNote(noteId: string): Promise<void> {
    if (panelCtx.surface !== "session" || !isAlive()) return;
    try {
      await ctx.call("session.deleteNote", {
        chatId: panelCtx.sessionId,
        noteId,
      });
      if (!isAlive()) return;
      statusNotice = "Takeaway removed.";
      await refresh();
    } catch (error) {
      if (!isAlive()) return;
      loadError = `Could not remove takeaway: ${errorMessage(error)}`;
      render();
    }
  }

  function render(): void {
    if (!isAlive()) return;
    root.replaceChildren();

    const header = createElement("div", "t3cb-panel-header");
    header.append(createElement("h2", "t3cb-panel-title", "T3 Code Brief"));
    const openLaunchpadBtn = createElement(
      "button",
      "t3cb-btn t3cb-btn-ghost",
      "T3 Study",
    );
    openLaunchpadBtn.type = "button";
    openLaunchpadBtn.addEventListener("click", () => {
      try {
        ctx.app.openView("launchpad");
      } catch {
        // Host-reported navigation failure.
      }
    });
    header.append(openLaunchpadBtn);
    root.append(header);

    if (loadError) {
      const banner = createElement(
        "div",
        "t3cb-banner t3cb-banner-error",
        loadError,
      );
      banner.setAttribute("role", "alert");
      root.append(banner);
    }
    if (statusNotice) {
      root.append(
        createElement("div", "t3cb-banner t3cb-banner-ok", statusNotice),
      );
    }

    if (loading && !briefData) {
      root.append(createElement("p", "t3cb-empty", "Loading session brief…"));
      return;
    }

    if (briefData && briefData.pendingCount > 0) {
      const pendingBar = createElement("div", "t3cb-pending-bar");
      pendingBar.append(
        createElement(
          "span",
          "t3cb-pending-bar-text",
          `${briefData.pendingCount} pending brief${briefData.pendingCount === 1 ? "" : "s"} queued from T3 Code`,
        ),
      );
      const viewBtn = createElement(
        "button",
        "t3cb-btn t3cb-btn-secondary",
        "View queue",
      );
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () => {
        try {
          ctx.app.openView("launchpad");
        } catch {
          // Ignore host navigation failures.
        }
      });
      pendingBar.append(viewBtn);
      root.append(pendingBar);
    }

    if (!briefData || !briefData.linked) {
      root.append(
        createElement(
          "p",
          "t3cb-empty",
          "This session is not linked to a T3 Code brief. Queue a codebase or ad-hoc study session from T3 Code to view its context and save takeaways here.",
        ),
      );
      return;
    }

    const request = briefData.request;
    const link = briefData.link;
    const project = request?.projectContext;

    const overview = createElement("section", "t3cb-panel-section");
    overview.append(
      createElement(
        "h3",
        "t3cb-panel-heading",
        request?.title ?? link?.title ?? "Linked T3 Session",
      ),
    );
    const badgeRow = createElement("div", "t3cb-badges");
    badgeRow.append(
      createElement(
        "span",
        "t3cb-badge t3cb-badge-source",
        sourceLabel(request?.sourceType ?? link?.sourceType ?? "adhoc"),
      ),
      createElement(
        "span",
        "t3cb-badge t3cb-badge-mode",
        modeLabel(request?.mode ?? link?.mode ?? "teach"),
      ),
    );
    if (project?.projectName ?? link?.projectName) {
      badgeRow.append(
        createElement(
          "span",
          "t3cb-badge t3cb-badge-tag",
          (project?.projectName ?? link?.projectName) as string,
        ),
      );
    }
    if (briefData.languagePolicy?.explanationLanguage) {
      badgeRow.append(
        createElement(
          "span",
          "t3cb-badge",
          `Lang: ${briefData.languagePolicy.explanationLanguage} (CS: en)`,
        ),
      );
    }
    overview.append(badgeRow);

    if (request?.goal) {
      overview.append(createElement("p", "t3cb-goal", request.goal));
    }
    if (project?.focusQuestion) {
      overview.append(
        createElement(
          "p",
          "t3cb-meta",
          `Focus: ${project.focusQuestion}`,
        ),
      );
    }
    if (project?.repoSummary) {
      overview.append(createElement("p", "t3cb-meta", project.repoSummary));
    }
    if (project?.projectRoot ?? link?.projectRoot) {
      const rootRow = createElement("div", "t3cb-panel-root-row");
      rootRow.append(
        createElement("span", "t3cb-muted", "Root: "),
        createElement(
          "code",
          "t3cb-path",
          (project?.projectRoot ?? link?.projectRoot) as string,
        ),
      );
      overview.append(rootRow);
    }
    root.append(overview);

    const keyFiles = project?.keyFiles ?? [];
    if (keyFiles.length > 0) {
      const filesSection = createElement("section", "t3cb-panel-section");
      filesSection.append(
        createElement(
          "h4",
          "t3cb-subheading",
          `Key files (${keyFiles.length})`,
        ),
      );
      const list = createElement("ul", "t3cb-ref-list");
      for (const file of keyFiles) {
        const item = createElement("li", "t3cb-ref-item");
        item.append(createElement("code", "t3cb-path", file.path));
        const meta = [file.role, file.lines ? `lines ${file.lines}` : undefined]
          .filter(Boolean)
          .join(" · ");
        if (meta) item.append(createElement("span", "t3cb-ref-meta", ` ${meta}`));
        if (file.excerpt && file.excerpt.trim().length > 0) {
          item.append(renderCodeExcerpt(ctx, file.excerpt, file.path, signal));
        }
        list.append(item);
      }
      filesSection.append(list);
      root.append(filesSection);
    }

    if (
      project &&
      (project.architectureNotes || (project.relatedConcepts?.length ?? 0) > 0)
    ) {
      const notesSection = createElement("section", "t3cb-panel-section");
      notesSection.append(createElement("h4", "t3cb-subheading", "Context"));
      if (project.architectureNotes) {
        notesSection.append(
          createElement("p", "t3cb-meta", project.architectureNotes),
        );
      }
      if (project.relatedConcepts && project.relatedConcepts.length > 0) {
        const conceptRow = createElement("div", "t3cb-badges");
        for (const concept of project.relatedConcepts) {
          conceptRow.append(createElement("span", "t3cb-badge", concept));
        }
        notesSection.append(conceptRow);
      }
      root.append(notesSection);
    }

    const materialRefs = request?.materialRefs ?? [];
    if (materialRefs.length > 0) {
      const refsSection = createElement("section", "t3cb-panel-section");
      refsSection.append(
        createElement(
          "h4",
          "t3cb-subheading",
          `Reference files (${materialRefs.length})`,
        ),
      );
      const list = createElement("ul", "t3cb-ref-list");
      for (const ref of materialRefs) {
        const item = createElement("li", "t3cb-ref-item");
        item.append(createElement("code", "t3cb-path", ref.path));
        const meta = [
          ref.label,
          ref.pages ? `pp. ${ref.pages}` : undefined,
          ref.section,
          ref.kind,
        ]
          .filter(Boolean)
          .join(" · ");
        if (meta) item.append(createElement("span", "t3cb-ref-meta", ` ${meta}`));
        list.append(item);
      }
      refsSection.append(list);
      root.append(refsSection);
    }

    const savedNotes = link?.savedNotes ?? [];
    const notesSection = createElement("section", "t3cb-panel-section");
    notesSection.append(
      createElement(
        "h4",
        "t3cb-subheading",
        `Saved takeaways for T3 Code (${savedNotes.length})`,
      ),
    );
    if (savedNotes.length === 0) {
      notesSection.append(
        createElement(
          "p",
          "t3cb-muted",
          'Select tutor text and choose "Save for T3", or click the bookmark button beside a tutor reply, to capture takeaways for T3 Code.',
        ),
      );
    } else {
      const notesList = createElement("div", "t3cb-notes-list");
      for (const note of [...savedNotes].reverse()) {
        const item = createElement("div", "t3cb-note-card");
        const noteTop = createElement("div", "t3cb-note-top");
        noteTop.append(
          createElement(
            "span",
            "t3cb-badge",
            note.source === "entry" ? "Reply" : "Selection",
          ),
          createElement("span", "t3cb-time", formatOrderedTime(note.savedAt)),
        );
        const delBtn = createElement("button", "t3cb-btn t3cb-btn-ghost", "Remove");
        delBtn.type = "button";
        delBtn.addEventListener("click", () => {
          void handleDeleteNote(note.id);
        });
        noteTop.append(delBtn);
        item.append(noteTop);
        item.append(createElement("pre", "t3cb-note-body", note.markdown));
        notesList.append(item);
      }
      notesSection.append(notesList);
    }
    root.append(notesSection);

    const outcomes = link?.outcomes ?? [];
    if (outcomes.length > 0) {
      const outcomesSection = createElement("section", "t3cb-panel-section");
      outcomesSection.append(
        createElement(
          "h4",
          "t3cb-subheading",
          `Recorded outcomes (${outcomes.length})`,
        ),
      );
      const list = createElement("ul", "t3cb-outcome-list");
      for (const outcome of [...outcomes].reverse()) {
        const li = createElement("li", "t3cb-outcome-item");
        li.append(createElement("p", "t3cb-goal", outcome.summary));
        const meta = [
          outcome.confidence ? `confidence: ${outcome.confidence}` : undefined,
          outcome.recommendedNext ? `next: ${outcome.recommendedNext}` : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
        if (meta) li.append(createElement("p", "t3cb-muted", meta));
        list.append(li);
      }
      outcomesSection.append(list);
      root.append(outcomesSection);
    }
  }

  const viewEntry: ActiveView = { refresh };
  activeViews.add(viewEntry);

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", cleanup);
    activeViews.delete(viewEntry);
    container.replaceChildren();
  }

  signal.addEventListener("abort", cleanup, { once: true });
  void refresh();
  return cleanup;
}

/* -------------------------------------------------------------------------- */
/* Settings page (uses LearnHarness 0.9.0 native settings rows when present)  */
/* -------------------------------------------------------------------------- */

function mountSettings(
  ctx: PluginFrontendContext,
  container: HTMLElement,
  signal: AbortSignal,
  onConfigSaved?: () => void,
): PluginCleanup {
  container.replaceChildren();
  const root = createElement("div", "t3cb-settings");
  container.append(root);

  let disposed = false;
  let saving = false;
  let loadError: string | null = null;
  let status: StatusResult | null = null;
  let languageValue = "auto";
  let fieldsInitialized = false;
  let message: { kind: "ok" | "error"; text: string } | null = null;
  let nativeRowsHandle: PluginWidgetHandle<PluginSettingsSchema> | null = null;

  function isAlive(): boolean {
    return !disposed && !signal.aborted;
  }

  function buildNativeSchema(): PluginSettingsSchema {
    return {
      rows: [
        {
          key: "defaultExplanationLanguage",
          type: "text",
          label: "Default explanation language",
          description:
            "Used when a session request does not specify an explanation language (e.g. auto, en, hr, de). All CS and technical terminology always stays in English.",
          value: languageValue,
          disabled: saving,
          validate(value) {
            return value.trim().length === 0
              ? 'Enter a language code or "auto".'
              : undefined;
          },
          async onChange(nextValue) {
            languageValue = nextValue.trim() || "auto";
            await save();
          },
        },
      ],
    };
  }

  async function load(): Promise<void> {
    try {
      const nextStatus = await ctx.call<StatusResult>("status");
      if (!isAlive()) return;
      status = nextStatus;
      if (!fieldsInitialized) {
        languageValue = nextStatus.config.defaultExplanationLanguage;
        fieldsInitialized = true;
      }
      loadError = null;
    } catch (error) {
      if (!isAlive()) return;
      loadError = errorMessage(error);
    }
    render();
  }

  async function save(): Promise<void> {
    if (saving || !isAlive()) return;
    saving = true;
    message = null;
    render();
    try {
      const updated = await ctx.call<StatusResult>("config.save", {
        defaultExplanationLanguage: languageValue.trim() || "auto",
      });
      if (!isAlive()) return;
      status = updated;
      languageValue = updated.config.defaultExplanationLanguage;
      fieldsInitialized = true;
      message = { kind: "ok", text: "Settings saved." };
      onConfigSaved?.();
    } catch (error) {
      if (!isAlive()) return;
      message = {
        kind: "error",
        text: `Could not save settings: ${errorMessage(error)}`,
      };
    } finally {
      saving = false;
      if (isAlive()) render();
    }
  }

  function renderStatusRows(parent: HTMLElement): void {
    if (!status) return;
    const list = createElement("dl", "t3cb-status-list");
    const rows: Array<[string, string]> = [
      [
        "Bridge directory",
        `${status.config.bridgeDir} (${status.bridgeDirExists ? "exists" : "missing"})`,
      ],
      ["Config file", status.configFilePath],
      ["Pending requests", String(status.pendingCount)],
      ["Linked sessions", String(status.linkedSessionCount)],
      [
        "Terminology language",
        `${status.config.terminologyLanguage} (fixed: technical terms stay in English)`,
      ],
    ];
    for (const [label, value] of rows) {
      list.append(createElement("dt", "t3cb-status-label", label));
      list.append(createElement("dd", "t3cb-status-value", value));
    }
    parent.append(list);
  }

  function render(): void {
    if (!isAlive()) return;
    if (nativeRowsHandle) {
      try {
        nativeRowsHandle.dispose();
      } catch {
        // Ignore disposal errors on rerender.
      }
      nativeRowsHandle = null;
    }

    root.replaceChildren();
    root.append(createElement("h2", "t3cb-settings-title", "T3 Code Bridge"));
    root.append(
      createElement(
        "p",
        "t3cb-settings-intro",
        "Connect T3 Code codebase briefs and focused study sessions to LearnHarness.",
      ),
    );

    if (loadError) {
      const banner = createElement(
        "div",
        "t3cb-banner t3cb-banner-error",
        `Could not load status: ${loadError}`,
      );
      banner.setAttribute("role", "alert");
      root.append(banner);
    }
    if (message) {
      const banner = createElement(
        "div",
        `t3cb-banner ${message.kind === "ok" ? "t3cb-banner-ok" : "t3cb-banner-error"}`,
        message.text,
      );
      if (message.kind === "error") banner.setAttribute("role", "alert");
      root.append(banner);
    }

    if (typeof ctx.ui?.mountSettingsRows === "function") {
      const rowsHost = createElement("div", "t3cb-native-settings");
      root.append(rowsHost);
      nativeRowsHandle = ctx.ui.mountSettingsRows(
        rowsHost,
        buildNativeSchema(),
        { signal },
      );
    } else {
      const form = createElement("div", "t3cb-form");
      const languageField = createElement("label", "t3cb-field");
      languageField.append(
        createElement(
          "span",
          "t3cb-field-label",
          "Default explanation language",
        ),
      );
      const languageInput = createElement("input", "t3cb-input");
      languageInput.type = "text";
      languageInput.value = languageValue;
      languageInput.placeholder = "auto";
      languageInput.addEventListener("input", () => {
        languageValue = languageInput.value;
      });
      languageField.append(languageInput);
      languageField.append(
        createElement(
          "span",
          "t3cb-field-hint",
          "Used when a session request does not specify an explanation language (e.g. auto, en, hr, de). All CS/technical terminology always stays in English.",
        ),
      );
      form.append(languageField);

      const actions = createElement("div", "t3cb-form-actions");
      const saveButton = createElement(
        "button",
        "t3cb-btn t3cb-btn-primary",
        saving ? "Saving…" : "Save settings",
      );
      saveButton.type = "button";
      saveButton.disabled = saving;
      saveButton.addEventListener("click", () => {
        void save();
      });
      actions.append(saveButton);
      form.append(actions);
      root.append(form);
    }

    const statusSection = createElement("div", "t3cb-settings-status");
    statusSection.append(
      createElement("h3", "t3cb-subheading", "Current status"),
    );
    if (status) {
      renderStatusRows(statusSection);
    } else {
      statusSection.append(createElement("p", "t3cb-muted", "Loading…"));
    }
    root.append(statusSection);
  }

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", cleanup);
    if (nativeRowsHandle) {
      try {
        nativeRowsHandle.dispose();
      } catch {
        // Ignore disposal failures.
      }
      nativeRowsHandle = null;
    }
    container.replaceChildren();
  }

  signal.addEventListener("abort", cleanup, { once: true });
  render();
  void load();
  return cleanup;
}

/* -------------------------------------------------------------------------- */
/* Activation                                                                 */
/* -------------------------------------------------------------------------- */

const STUDY_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';

const BRIEF_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="13" y2="17"/></svg>';

const BOOKMARK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';

export function activate(ctx: PluginFrontendContext): PluginCleanup {
  const cleanups: Array<() => void | Promise<void>> = [];
  const activeViews = new Set<ActiveView>();
  const linkedChatIds = new Set<string>();
  let transcriptEntryReg: PluginTranscriptEntryActionRegistration | null = null;
  let disposed = false;

  const track = (unregister: unknown): void => {
    if (typeof unregister === "function") {
      cleanups.push(unregister as () => void);
    }
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cleanups
      .splice(0)
      .reverse()
      .forEach((cleanup) => {
        try {
          const result = cleanup();
          if (result && typeof (result as Promise<void>).catch === "function") {
            void (result as Promise<void>).catch(() => {});
          }
        } catch {
          // Cleanup is best-effort.
        }
      });
  }

  if (ctx.signal) {
    if (ctx.signal.aborted) {
      dispose();
    } else {
      ctx.signal.addEventListener("abort", dispose, { once: true });
      cleanups.push(() => {
        ctx.signal.removeEventListener("abort", dispose);
      });
    }
  }
  try {
    ctx.cleanup?.(dispose);
  } catch {
    // Ignore cleanup registration failures.
  }

  const updateLinkedChatIds = (ids: string[]): void => {
    let changed = ids.length !== linkedChatIds.size;
    if (!changed) {
      for (const id of ids) {
        if (!linkedChatIds.has(id)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    linkedChatIds.clear();
    for (const id of ids) linkedChatIds.add(id);
    try {
      ctx.refreshActions?.();
    } catch {
      // Best-effort refresh.
    }
    try {
      transcriptEntryReg?.refresh();
    } catch {
      // Best-effort refresh.
    }
  };

  const syncLinkedChatIds = async (): Promise<void> => {
    if (disposed) return;
    try {
      const payload = await ctx.call<SessionsListResult>("sessions.list");
      if (disposed || !payload) return;
      const ids = Array.isArray(payload.linkedChatIds)
        ? payload.linkedChatIds
        : Array.isArray(payload.recentSessions)
          ? payload.recentSessions.map((item) => item.chatId)
          : [];
      updateLinkedChatIds(ids);
    } catch {
      // Non-fatal; will retry on next notification or resync.
    }
  };

  // 1. Launchpad full view + sidebar action
  const view: PluginView = {
    id: "launchpad",
    name: "T3 Study",
    mount(container, mountSignal) {
      return mountLaunchpad(
        ctx,
        container,
        mountSignal,
        activeViews,
        updateLinkedChatIds,
      );
    },
  };
  track(ctx.registerView(view));

  const launchpadAction: PluginAction = {
    id: "open-launchpad",
    name: "T3 Study",
    icon: STUDY_ICON,
    run() {
      ctx.app.openView("launchpad");
    },
  };
  track(ctx.registerAction(launchpadAction));

  const launchpadPlacement: PluginActionPlacement = {
    id: "open-launchpad-sidebar",
    actionId: "open-launchpad",
    location: "sidebar",
  };
  track(ctx.placeAction(launchpadPlacement));

  // 2. Dockable floating window (0.9.3) with right-panel fallback (0.9.0–0.9.2)
  let briefCompanion:
    | PluginPageWindowRegistration
    | PluginSidePanelRegistration
    | null = null;
  if (typeof ctx.registerPageWindow === "function") {
    const reg = ctx.registerPageWindow({
      id: "session-brief",
      title: "T3 Brief",
      presentation: "floating",
      dockable: true,
      mount(container, panelCtx) {
        return mountBriefCompanion(ctx, container, panelCtx, activeViews);
      },
    });
    briefCompanion = reg;
    cleanups.push(() => reg.dispose());
  } else if (typeof ctx.registerSidePanel === "function") {
    const reg = ctx.registerSidePanel({
      id: "session-brief",
      title: "T3 Brief",
      mount(container, panelCtx) {
        return mountBriefCompanion(ctx, container, panelCtx, activeViews);
      },
    });
    briefCompanion = reg;
    cleanups.push(() => reg.dispose());
  }

  // 3. Top-bar icon-only action + keyboard shortcut to open the T3 Brief companion
  if (briefCompanion) {
    const companion = briefCompanion;
    const openBriefAction: PluginAction = {
      id: "open-brief",
      name: "T3 Brief",
      icon: BRIEF_ICON,
      shortcut: {
        scope: { sessions: ["teaching", "practice"] },
      },
      run(actionCtx: PluginActionContext) {
        if (actionCtx?.surface === "session" && actionCtx.surfaceTarget) {
          companion.open(actionCtx.surfaceTarget);
        } else {
          companion.open();
        }
      },
    };
    track(ctx.registerAction(openBriefAction));
    track(
      ctx.placeAction({
        id: "open-brief-top-bar",
        actionId: "open-brief",
        location: "top-bar",
        sessions: ["teaching", "practice"],
        iconOnly: true,
      }),
    );
  }

  // 4. Selection action (0.9.0 + 0.9.1 selection.markdown) for T3-linked sessions
  if (typeof ctx.registerSelectionAction === "function") {
    track(
      ctx.registerSelectionAction({
        id: "save-for-t3",
        name: "Save for T3",
        ariaLabel: "Save selected passage as a takeaway for T3 Code",
        icon: BOOKMARK_ICON,
        visible(selection: PluginSelection) {
          return linkedChatIds.has(selection.sessionId);
        },
        disabledLabel(selection: PluginSelection) {
          return selection.text.length > 16_000 ? "Selection too long" : null;
        },
        async run(selection: PluginSelection) {
          const markdown = (selection.markdown ?? selection.text).trim();
          if (!markdown || selection.signal.aborted) return;
          await ctx.call("session.saveNote", {
            chatId: selection.sessionId,
            markdown,
            source: "selection",
            messageId: selection.source?.messageId,
          });
        },
      }),
    );
  }

  // 5. Transcript entry action (0.9.3) for T3-linked sessions
  if (typeof ctx.registerTranscriptEntryAction === "function") {
    const reg = ctx.registerTranscriptEntryAction({
      id: "save-entry-for-t3",
      button(entry) {
        if (
          entry.kind === "message" &&
          entry.author === "tutor" &&
          !entry.streaming &&
          linkedChatIds.has(entry.sessionId)
        ) {
          return {
            label: "Save takeaway for T3",
            icon: "bookmark",
          };
        }
        return null;
      },
      async run({ entry, text, signal }) {
        const markdown = typeof text === "string" ? text.trim() : "";
        if (!markdown || signal.aborted) return;
        await ctx.call("session.saveNote", {
          chatId: entry.sessionId,
          markdown,
          source: "entry",
          entryId: entry.id,
        });
      },
    });
    transcriptEntryReg = reg;
    cleanups.push(() => {
      if (transcriptEntryReg === reg) transcriptEntryReg = null;
      reg.dispose();
    });
  }

  const refreshViews = (): void => {
    for (const activeView of [...activeViews]) {
      void activeView.refresh().catch(() => {});
    }
  };

  track(
    ctx.registerSettings((container, mountSignal) =>
      mountSettings(ctx, container, mountSignal, refreshViews),
    ),
  );

  if (typeof ctx.onNotification === "function") {
    track(
      ctx.onNotification((event) => {
        if (disposed) return;
        const topic = notificationTopic(event);
        if (topic === "session-request") {
          const pathname =
            typeof ctx.app?.pathname === "function" ? ctx.app.pathname() : "";
          if (!pathname.startsWith("/chat/")) {
            try {
              ctx.app.openView("launchpad");
            } catch {
              // Navigation failures are host-reported.
            }
          }
        }
        if (topic === "session-updated" || topic === "queue-changed") {
          void syncLinkedChatIds();
        }
        refreshViews();
      }),
    );
  }

  if (typeof ctx.onResync === "function") {
    track(
      ctx.onResync(() => {
        if (disposed) return;
        void syncLinkedChatIds();
        refreshViews();
      }),
    );
  }

  // Initial sync of linked chat IDs + surface Launchpad if pending requests await
  // (never interrupting an active chat or auto-starting a session).
  void syncLinkedChatIds();
  void Promise.resolve(ctx.call<StatusResult>("status"))
    .then((st) => {
      if (
        disposed ||
        !st ||
        typeof st.pendingCount !== "number" ||
        st.pendingCount <= 0
      ) {
        return;
      }
      const pathname =
        typeof ctx.app?.pathname === "function" ? ctx.app.pathname() : "";
      if (!pathname.startsWith("/chat/")) {
        try {
          ctx.app.openView("launchpad");
        } catch {
          // Navigation failures are host-reported.
        }
      }
    })
    .catch(() => {});

  return dispose;
}
