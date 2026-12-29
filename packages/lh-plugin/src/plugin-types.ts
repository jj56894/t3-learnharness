/**
 * Minimal structural types for the LearnHarness plugin API v1
 * (verified against LearnHarness v0.9.0 – v0.9.3). Kept local so the plugin
 * can be typechecked and bundled without an external SDK package dependency.
 */

export type JsonSchema = Record<string, unknown>;

export interface NativeToolResult {
  content: Array<{ type: "text"; text: string }>;
  details?: Record<string, unknown>;
}

export interface NativeTool {
  name: string;
  label: string;
  description: string;
  parameters: JsonSchema;
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<NativeToolResult>;
}

export type PluginAgentKind = "prober" | "teacher" | "practice";

export interface PluginToolContext {
  readonly chatId: string;
  readonly agent: PluginAgentKind;
}

export interface PluginManifest {
  apiVersion: 1;
  id: string;
  name: string;
  version: string;
  minAppVersion: string;
  description?: string;
  author?: string;
  /** Optional Lucide kebab-case icon name (LearnHarness 0.9.0+). */
  icon?: string;
  main?: string;
  backend?: string;
  styles?: string;
}

export interface PluginInstructions {
  agents: PluginAgentKind[];
  text: string;
}

export interface PluginTools {
  agents: PluginAgentKind[];
  create(context: PluginToolContext): NativeTool[];
}

export interface PluginLearningData {
  readonly directory: string;
  listSessions(): unknown[];
  getSession(id: string): unknown;
  graph(): unknown;
  readGraphFile(name: string): unknown;
}

export type PluginCleanup = () => void | Promise<void>;

export interface PluginBackendContext {
  readonly manifest: PluginManifest;
  readonly directory: string;
  readonly dataDirectory: string;
  readonly signal: AbortSignal;
  cleanup(dispose: PluginCleanup): void;
  learning: PluginLearningData;
  registerInstructions(contribution: PluginInstructions): () => void;
  registerTools(contribution: PluginTools): () => void;
  handle(
    operationId: string,
    handler: (input: unknown) => unknown | Promise<unknown>,
  ): () => void;
  events: {
    on(listener: (event: unknown) => void): () => void;
    emit(topic: string, data?: unknown): void;
  };
}

export interface PluginBackendModule {
  activate(
    context: PluginBackendContext,
  ): void | PluginCleanup | Promise<void | PluginCleanup>;
}

export interface PluginNotification {
  pluginId: string;
  topic: string;
  data?: unknown;
}

export interface PluginView {
  id: string;
  name: string;
  mount(
    container: HTMLElement,
    signal: AbortSignal,
  ): void | PluginCleanup | Promise<void | PluginCleanup>;
}

export interface PluginShortcutViewScope {
  readonly sessions?: readonly ("teaching" | "practice")[];
  readonly views?: readonly string[];
}

export interface PluginActionShortcut {
  readonly scope: "app" | PluginShortcutViewScope;
  readonly defaultBinding?: string;
}

export interface PluginSurfaceTarget {
  readonly __brand?: "PluginSurfaceTarget";
}

export interface PluginActionContext {
  readonly placement?: "top-bar" | "sidebar" | "graph" | "keyboard";
  readonly surface?: "session" | "plugin-view" | "sidebar" | "graph" | "app";
  readonly sessionId?: string;
  readonly kind?: "teaching" | "practice";
  readonly surfaceTarget?: PluginSurfaceTarget;
  readonly pluginId?: string;
  readonly viewId?: string;
  readonly pathname?: string;
}

export interface PluginAction {
  id: string;
  name: string;
  icon?: string;
  readonly shortcut?: PluginActionShortcut;
  disabled?: boolean | ((context: PluginActionContext) => boolean);
  run(context: PluginActionContext): void | Promise<void>;
}

export type PluginActionPlacement =
  | {
      id: string;
      actionId: string;
      location: "sidebar" | "graph";
    }
  | {
      id: string;
      actionId: string;
      location: "top-bar";
      sessions?: Array<"teaching" | "practice">;
      views?: string[];
      /** Hide the inline label on 0.9.0+ hosts; tooltip and More keep the name. */
      iconOnly?: boolean;
    };

export type PluginSidePanelContext = (
  | {
      surface: "session";
      sessionId: string;
      kind: "teaching" | "practice";
    }
  | {
      surface: "plugin-view";
      pluginId: string;
      viewId: string;
    }
  | {
      surface: "home";
    }
  | {
      surface: "draft";
      kind: "teaching" | "practice";
    }
) & {
  readonly surfaceTarget: PluginSurfaceTarget;
  readonly signal: AbortSignal;
};

export interface PluginRegisteredSidePanel {
  id: string;
  title: string;
  mount(
    container: HTMLElement,
    context: PluginSidePanelContext,
  ): void | PluginCleanup | Promise<void | PluginCleanup>;
}

export interface PluginSidePanelRegistration {
  open(target?: PluginSurfaceTarget): { dispose(): void };
  dispose(): void;
}

export interface PluginRegisteredPageWindow {
  id: string;
  title: string;
  presentation?: "floating" | "surface";
  background?: "dimmed" | "opaque";
  dockable?: boolean;
  mount(
    container: HTMLElement,
    context: PluginSidePanelContext,
  ): void | PluginCleanup | Promise<void | PluginCleanup>;
}

export interface PluginPageWindowRegistration {
  open(target?: PluginSurfaceTarget): { dispose(): void };
  close?(target?: PluginSurfaceTarget): void;
  dispose(): void;
}

export interface PluginSelectionSource {
  readonly kind: string;
  readonly messageId: string;
}

export interface PluginSelection {
  /** Reconstructed Markdown passage (LearnHarness 0.9.1+); fall back to `text`. */
  readonly markdown?: string;
  readonly text: string;
  readonly source: PluginSelectionSource;
  readonly selector: Readonly<{
    start: number;
    end: number;
    prefix: string;
    suffix: string;
  }>;
  readonly sessionId: string;
  readonly kind: "teaching" | "practice";
  readonly surfaceTarget: PluginSurfaceTarget;
  readonly signal: AbortSignal;
}

export interface PluginSelectionAction {
  id: string;
  name: string;
  ariaLabel?: string;
  icon?: string;
  visible?: (selection: PluginSelection) => boolean;
  disabledLabel?: (selection: PluginSelection) => string | null;
  run(selection: PluginSelection): void | Promise<void>;
}

export interface PluginTranscriptEntry {
  readonly id: string;
  readonly sessionId: string;
  readonly kind:
    | "message"
    | "thinking"
    | "question"
    | "problem"
    | "plan"
    | "artifact"
    | "tool"
    | "notice"
    | "other";
  readonly author?: "tutor" | "learner";
  readonly streaming: boolean;
}

export interface PluginTranscriptEntryButton {
  readonly label: string;
  /** Host Lucide icon name (not SVG). */
  readonly icon?: string;
  readonly disabled?: boolean;
}

export interface PluginTranscriptEntryActionContext {
  readonly entry: PluginTranscriptEntry;
  readonly text?: string;
  readonly surfaceTarget: PluginSurfaceTarget;
  readonly signal: AbortSignal;
}

export interface PluginTranscriptEntryAction {
  id: string;
  button(entry: PluginTranscriptEntry): PluginTranscriptEntryButton | null;
  run(context: PluginTranscriptEntryActionContext): void | Promise<void>;
}

export interface PluginTranscriptEntryActionRegistration {
  refresh(entryId?: string): void;
  dispose(): void;
}

export interface PluginWidgetOptions {
  signal: AbortSignal;
}

export interface PluginWidgetHandle<TProps> {
  update(props: Partial<TProps>): void;
  dispose(): void;
}

export interface PluginSettingsRowBase<T> {
  key: string;
  label: string;
  description?: string;
  value: T;
  disabled?: boolean;
  validate?: (value: T) => string | undefined;
  onChange: (value: T) => void | Promise<void>;
}

export type PluginSettingsRow =
  | (PluginSettingsRowBase<boolean> & { type: "toggle" })
  | (PluginSettingsRowBase<string> & { type: "text" })
  | (PluginSettingsRowBase<string> & {
      type: "dropdown";
      options: Array<{ value: string; label: string }>;
    })
  | (PluginSettingsRowBase<number> & {
      type: "number" | "slider";
      min?: number;
      max?: number;
      step?: number;
    });

export interface PluginSettingsSchema {
  rows: PluginSettingsRow[];
}

export interface PluginCodeHighlightRange {
  readonly from: number;
  readonly to: number;
  readonly light: string;
  readonly dark: string;
}

export type PluginHighlightCodeResult =
  | {
      readonly status: "highlighted";
      readonly ranges: readonly PluginCodeHighlightRange[];
    }
  | {
      readonly status: "plain";
      readonly reason: "unsupported-language" | "too-large" | "unavailable";
    };

export interface PluginUi {
  highlightCode?(
    props: { text: string; language: string },
    options: PluginWidgetOptions,
  ): Promise<PluginHighlightCodeResult>;
  mountSettingsRows?(
    container: HTMLElement,
    props: PluginSettingsSchema,
    options: PluginWidgetOptions,
  ): PluginWidgetHandle<PluginSettingsSchema>;
}

export interface PluginFrontendContext {
  readonly manifest: PluginManifest;
  readonly signal: AbortSignal;
  cleanup(dispose: PluginCleanup): void;
  registerView(view: PluginView): () => void;
  /** Persistent right-panel tab registration (LearnHarness 0.9.0+). */
  registerSidePanel?(panel: PluginRegisteredSidePanel): PluginSidePanelRegistration;
  /** Persistent floating/dockable window registration (LearnHarness 0.9.3+). */
  registerPageWindow?(
    window: PluginRegisteredPageWindow,
  ): PluginPageWindowRegistration;
  registerAction(action: PluginAction): () => void;
  placeAction(placement: PluginActionPlacement): () => void;
  refreshActions(): void;
  /** Tutor text selection toolbar button (LearnHarness 0.9.0+). */
  registerSelectionAction?(action: PluginSelectionAction): () => void;
  /** Transcript row icon button (LearnHarness 0.9.3+). */
  registerTranscriptEntryAction?(
    action: PluginTranscriptEntryAction,
  ): PluginTranscriptEntryActionRegistration;
  refreshSubmissions(): void;
  registerSettings(mount: PluginView["mount"]): () => void;
  readonly ui?: PluginUi;
  call<T = unknown>(operation: string, input?: unknown): Promise<T>;
  onNotification(listener: (event: PluginNotification) => void): () => void;
  onAppEvent(listener: (event: unknown) => void): () => void;
  onResync(listener: () => void): () => void;
  app: {
    pathname(): string;
    openSession(id: string): void;
    openHome(): void;
    openView(id: string): void;
    openSettings(): void;
  };
}

export interface PluginFrontendModule {
  activate(
    context: PluginFrontendContext,
  ): void | PluginCleanup | Promise<void | PluginCleanup>;
}
