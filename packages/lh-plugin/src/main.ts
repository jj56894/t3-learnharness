import type {
  PluginAction,
  PluginActionPlacement,
  PluginCleanup,
  PluginFrontendContext,
  PluginView,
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
  courseId?: string;
  topicId?: string;
  syllabusObjectives?: string[];
  examConstraints?: string;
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

interface UiSessionLink {
  chatId: string;
  requestId?: string;
  sourceType: string;
  mode: string;
  title: string;
  courseId?: string;
  topicId?: string;
  projectName?: string;
  projectRoot?: string;
  linkedAt: string;
  lastSyncedAt?: string;
  outcomes?: UiOutcome[];
}

interface UiDeadline {
  id: string;
  title: string;
  date: string;
  kind?: string;
  notes?: string;
  courseId?: string;
  courseTitle?: string;
  courseCode?: string;
  daysUntil?: number;
}

interface UiTopicSummary {
  id: string;
  title: string;
  status: string;
  targetDepth?: string;
  prerequisites?: string[];
  objectives?: string[];
  examWeight?: number;
  estimatedMinutes?: number;
}

interface UiSyllabusStats {
  total: number;
  mastered: number;
  in_progress: number;
  needs_practice: number;
  not_started: number;
}

interface UiCourseSummary {
  id: string;
  code?: string;
  title: string;
  term?: string;
  language?: UiLanguagePolicy;
  examStyle?: string;
  materialRoots?: string[];
  deadlines?: UiDeadline[];
  notes?: string;
  upcomingDeadlines?: UiDeadline[];
  stats: UiSyllabusStats;
  progress?: { mastered: number; total: number };
  recommendedNextTopics?: UiTopicSummary[];
  recentSessions?: UiSessionLink[];
}

interface StatusResult {
  config: {
    vaultDir: string;
    bridgeDir: string;
    learnHarnessDataDir: string;
    learnHarnessExePath: string;
    terminologyLanguage: string;
    defaultExplanationLanguage: string;
  };
  configFilePath: string;
  pendingCount: number;
  courseCount: number;
  linkedSessionCount: number;
  bridgeDirExists: boolean;
  vaultDirExists: boolean;
}

interface QueueListResult {
  pending: UiSessionRequest[];
  recent: UiSessionRequest[];
}

interface CoursesListResult {
  generatedAt?: string;
  courses: UiCourseSummary[];
  upcomingDeadlines: UiDeadline[];
  recentSessions: UiSessionLink[];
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
/* Small DOM helpers                                                          */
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
    case "curriculum":
      return "Curriculum";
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
  return value.length > 0
    ? `${value[0].toUpperCase()}${value.slice(1)}`
    : value;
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

/* -------------------------------------------------------------------------- */
/* Launchpad view                                                             */
/* -------------------------------------------------------------------------- */

function mountLaunchpad(
  ctx: PluginFrontendContext,
  container: HTMLElement,
  signal: AbortSignal,
  activeViews: Set<ActiveView>,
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
  let coursesData: CoursesListResult = {
    courses: [],
    upcomingDeadlines: [],
    recentSessions: [],
  };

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
      const [nextStatus, nextQueue, nextCourses] = await Promise.all([
        ctx.call<StatusResult>("status"),
        ctx.call<QueueListResult>("queue.list"),
        ctx.call<CoursesListResult>("courses.list"),
      ]);
      if (!isAlive() || sequence !== loadSequence) return;
      status = nextStatus;
      queueData = {
        pending: Array.isArray(nextQueue?.pending) ? nextQueue.pending : [],
        recent: Array.isArray(nextQueue?.recent) ? nextQueue.recent : [],
      };
      coursesData = {
        courses: Array.isArray(nextCourses?.courses)
          ? nextCourses.courses
          : [],
        upcomingDeadlines: Array.isArray(nextCourses?.upcomingDeadlines)
          ? nextCourses.upcomingDeadlines
          : [],
        recentSessions: Array.isArray(nextCourses?.recentSessions)
          ? nextCourses.recentSessions
          : [],
      };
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
      render();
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
      const id =
        isRecord(data) && typeof data.id === "string" ? data.id : "";
      if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        throw new Error(
          "POST /api/chats returned an invalid session id",
        );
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

  function renderSessionLinks(links: UiSessionLink[]): HTMLElement {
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
      const outcomeCount = Array.isArray(link.outcomes)
        ? link.outcomes.length
        : 0;
      const metaParts = [
        modeLabel(link.mode),
        link.courseId ?? link.projectName ?? sourceLabel(link.sourceType),
        `${outcomeCount} outcome${outcomeCount === 1 ? "" : "s"}`,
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
    badges.append(
      makeBadge(`Language: ${language}`, "t3cb-badge-neutral"),
    );
    const tag = request.courseId
      ? request.topicId
        ? `${request.courseId} / ${request.topicId}`
        : request.courseId
      : request.projectContext?.projectName;
    if (tag) badges.append(makeBadge(tag, "t3cb-badge-tag"));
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

    const materialRefs = request.materialRefs ?? [];
    const keyFiles = request.projectContext?.keyFiles ?? [];
    if (materialRefs.length > 0 || keyFiles.length > 0) {
      const refsBox = createElement("div", "t3cb-refs");
      if (materialRefs.length > 0) {
        refsBox.append(createElement("div", "t3cb-refs-label", "Materials"));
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
            item.append(
              createElement("span", "t3cb-ref-meta", ` ${extras}`),
            );
          }
          list.append(item);
        }
        refsBox.append(list);
      }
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
            item.append(
              createElement("span", "t3cb-ref-meta", ` ${extras}`),
            );
          }
          list.append(item);
        }
        refsBox.append(list);
      }
      card.append(refsBox);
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

    const details = createElement("details", "t3cb-prompt");
    details.open = Boolean(state.promptOpen);
    details.addEventListener("toggle", () => {
      state.promptOpen = details.open;
    });
    details.append(
      createElement("summary", "t3cb-prompt-summary", "Opening prompt (editable)"),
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
        "Curriculum & codebase briefs from T3 Code",
      ),
    );
    header.append(titleWrap);

    const pills = createElement("div", "t3cb-header-pills");
    const pendingCount = status
      ? Math.max(queueData.pending.length, 0)
      : queueData.pending.length;
    pills.append(
      createElement(
        "span",
        `t3cb-pill${pendingCount > 0 ? " t3cb-pill-accent" : ""}`,
        `${pendingCount} pending`,
      ),
    );
    if (status) {
      const vaultPill = createElement(
        "span",
        `t3cb-pill ${status.vaultDirExists ? "t3cb-pill-ok" : "t3cb-pill-warn"}`,
        status.vaultDirExists
          ? `Vault ready · ${status.config.vaultDir}`
          : `Vault missing · ${status.config.vaultDir}`,
      );
      vaultPill.title = status.config.vaultDir;
      pills.append(vaultPill);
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

  function renderCoursesSection(): HTMLElement {
    const section = createElement("section", "t3cb-section");
    const heading = createElement("div", "t3cb-section-header");
    heading.append(
      createElement("h2", "t3cb-section-title", "Courses & linked sessions"),
    );
    section.append(heading);

    if (coursesData.courses.length === 0) {
      const message = status?.vaultDirExists
        ? "No courses found in this vault yet."
        : `Vault directory not found: ${status?.config.vaultDir ?? "(not configured)"}`;
      section.append(createElement("p", "t3cb-empty", message));
    } else {
      const grid = createElement("div", "t3cb-course-grid");
      for (const course of coursesData.courses) {
        const card = createElement("article", "t3cb-course-card");
        const titleRow = createElement("div", "t3cb-course-title-row");
        titleRow.append(
          createElement(
            "h3",
            "t3cb-course-title",
            `${course.code ? `${course.code} — ` : ""}${course.title}`,
          ),
          createElement(
            "span",
            "t3cb-progress-text",
            `${course.stats.mastered} / ${course.stats.total} mastered`,
          ),
        );
        card.append(titleRow);

        const metaParts = [
          course.id,
          course.term,
          course.language?.explanationLanguage
            ? `lang: ${course.language.explanationLanguage}`
            : undefined,
        ].filter(Boolean);
        card.append(createElement("p", "t3cb-course-meta", metaParts.join(" · ")));

        const percent =
          course.stats.total > 0
            ? Math.max(
                0,
                Math.min(
                  100,
                  Math.round((course.stats.mastered / course.stats.total) * 100),
                ),
              )
            : 0;
        const barWrap = createElement("div", "t3cb-progress");
        const barFill = createElement("div", "t3cb-progress-fill");
        barFill.style.width = `${percent}%`;
        barWrap.append(barFill);
        card.append(barWrap);
        card.append(
          createElement(
            "p",
            "t3cb-course-stats",
            `mastered ${course.stats.mastered} · in progress ${course.stats.in_progress} · needs practice ${course.stats.needs_practice} · not started ${course.stats.not_started}`,
          ),
        );

        const deadlineBox = createElement("div", "t3cb-subsection");
        deadlineBox.append(
          createElement("h4", "t3cb-subheading", "Upcoming deadlines"),
        );
        const upcoming = course.upcomingDeadlines ?? [];
        if (upcoming.length === 0) {
          deadlineBox.append(
            createElement("p", "t3cb-muted", "No upcoming deadlines."),
          );
        } else {
          const list = createElement("ul", "t3cb-deadline-list");
          for (const deadline of upcoming) {
            const item = createElement("li", "t3cb-deadline");
            const when =
              typeof deadline.daysUntil === "number"
                ? `${deadline.date} (${deadline.daysUntil}d)`
                : deadline.date;
            item.textContent = `${deadline.title} — ${when}${deadline.kind ? ` · ${deadline.kind}` : ""}`;
            list.append(item);
          }
          deadlineBox.append(list);
        }
        card.append(deadlineBox);

        if (
          course.recommendedNextTopics &&
          course.recommendedNextTopics.length > 0
        ) {
          const nextBox = createElement("div", "t3cb-subsection");
          nextBox.append(
            createElement("h4", "t3cb-subheading", "Recommended next"),
          );
          const list = createElement("ul", "t3cb-next-list");
          for (const topic of course.recommendedNextTopics.slice(0, 3)) {
            list.append(
              createElement(
                "li",
                "t3cb-next-topic",
                `${topic.title} (${topic.status})`,
              ),
            );
          }
          nextBox.append(list);
          card.append(nextBox);
        }

        if (course.recentSessions && course.recentSessions.length > 0) {
          const sessionsBox = createElement("div", "t3cb-subsection");
          sessionsBox.append(
            createElement("h4", "t3cb-subheading", "Linked sessions"),
          );
          sessionsBox.append(renderSessionLinks(course.recentSessions));
          card.append(sessionsBox);
        }

        grid.append(card);
      }
      section.append(grid);
    }

    const globalSessions = coursesData.recentSessions ?? [];
    if (globalSessions.length > 0) {
      const recentBox = createElement(
        "div",
        "t3cb-subsection t3cb-global-sessions",
      );
      recentBox.append(
        createElement(
          "h3",
          "t3cb-subheading",
          `Recent linked sessions (${globalSessions.length})`,
        ),
      );
      recentBox.append(renderSessionLinks(globalSessions));
      section.append(recentBox);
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
    if (status && !status.vaultDirExists) {
      root.append(
        createElement(
          "div",
          "t3cb-banner t3cb-banner-warn",
          `The configured vault directory does not exist yet: ${status.config.vaultDir}. Update it in the plugin settings.`,
        ),
      );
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
          "No pending session requests. Create a curriculum or codebase brief from T3 Code to see it here.",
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
        if (
          request.chatId &&
          /^[A-Za-z0-9_-]+$/.test(request.chatId)
        ) {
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

    root.append(renderCoursesSection());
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
/* Settings page                                                              */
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
  let vaultValue = "";
  let languageValue = "auto";
  let fieldsInitialized = false;
  let message: { kind: "ok" | "error"; text: string } | null = null;

  function isAlive(): boolean {
    return !disposed && !signal.aborted;
  }

  async function load(): Promise<void> {
    try {
      const nextStatus = await ctx.call<StatusResult>("status");
      if (!isAlive()) return;
      status = nextStatus;
      if (!fieldsInitialized) {
        vaultValue = nextStatus.config.vaultDir;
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
        vaultDir: vaultValue.trim(),
        defaultExplanationLanguage: languageValue.trim() || "auto",
      });
      if (!isAlive()) return;
      status = updated;
      vaultValue = updated.config.vaultDir;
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
      ["Vault directory exists", status.vaultDirExists ? "yes" : "no"],
      [
        "Bridge directory",
        `${status.config.bridgeDir} (${status.bridgeDirExists ? "exists" : "missing"})`,
      ],
      ["Config file", status.configFilePath],
      ["Pending requests", String(status.pendingCount)],
      ["Courses", String(status.courseCount)],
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
    root.replaceChildren();
    root.append(
      createElement("h2", "t3cb-settings-title", "T3 Curriculum Bridge"),
    );
    root.append(
      createElement(
        "p",
        "t3cb-settings-intro",
        "Connect T3 Code curriculum plans and codebase briefs to LearnHarness sessions.",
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

    const form = createElement("div", "t3cb-form");
    const vaultField = createElement("label", "t3cb-field");
    vaultField.append(
      createElement("span", "t3cb-field-label", "LearnHarness vault path"),
    );
    const vaultInput = createElement("input", "t3cb-input");
    vaultInput.type = "text";
    vaultInput.value = vaultValue;
    vaultInput.placeholder = "/path/to/t3-learnharness/vault";
    vaultInput.addEventListener("input", () => {
      vaultValue = vaultInput.value;
    });
    vaultField.append(vaultInput);
    vaultField.append(
      createElement(
        "span",
        "t3cb-field-hint",
        "Directory containing config.yaml and courses/<course-id>/ (course.yaml, syllabus.yaml, materials-index.json).",
      ),
    );
    form.append(vaultField);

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
        "Used when a session request does not specify an explanation language (e.g. auto, en, de, sr). All CS/technical terminology always stays in English.",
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
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5"/><path d="M9 7.5h7M9 11h5"/></svg>';

export function activate(ctx: PluginFrontendContext): PluginCleanup {
  const cleanups: Array<() => void | Promise<void>> = [];
  const activeViews = new Set<ActiveView>();
  let disposed = false;

  const track = (unregister: unknown): void => {
    if (typeof unregister === "function") {
      cleanups.push(unregister as () => void);
    }
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cleanups.splice(0).reverse().forEach((cleanup) => {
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

  const view: PluginView = {
    id: "launchpad",
    name: "T3 Study",
    mount(container, mountSignal) {
      return mountLaunchpad(ctx, container, mountSignal, activeViews);
    },
  };
  track(ctx.registerView(view));

  const action: PluginAction = {
    id: "open-launchpad",
    name: "T3 Study",
    icon: STUDY_ICON,
    run() {
      ctx.app.openView("launchpad");
    },
  };
  track(ctx.registerAction(action));

  const placement: PluginActionPlacement = {
    id: "open-launchpad-sidebar",
    actionId: "open-launchpad",
    location: "sidebar",
  };
  track(ctx.placeAction(placement));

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
        refreshViews();
      }),
    );
  }

  if (typeof ctx.onResync === "function") {
    track(
      ctx.onResync(() => {
        if (disposed) return;
        refreshViews();
      }),
    );
  }

  // On cold start, surface Launchpad if queued requests are already waiting,
  // without interrupting an active chat or auto-starting any session.
  void Promise.resolve(ctx.call<StatusResult>("status"))
    .then((st) => {
      if (disposed || !st || typeof st.pendingCount !== "number" || st.pendingCount <= 0) {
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
