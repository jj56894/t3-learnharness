/**
 * Minimal structural types for the LearnHarness plugin API v1
 * (verified against LearnHarness v0.8.0). Kept local so the plugin can be
 * typechecked and bundled without an external SDK package dependency.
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

export interface PluginAction {
  id: string;
  name: string;
  icon?: string;
  disabled?: boolean | ((context: unknown) => boolean);
  run(context: unknown): void | Promise<void>;
}

export interface PluginActionPlacement {
  id: string;
  actionId: string;
  location: "sidebar" | "graph" | "top-bar";
  sessions?: Array<"teaching" | "practice">;
  views?: string[];
}

export interface PluginFrontendContext {
  readonly manifest: PluginManifest;
  readonly signal: AbortSignal;
  cleanup(dispose: PluginCleanup): void;
  registerView(view: PluginView): () => void;
  registerAction(action: PluginAction): () => void;
  placeAction(placement: PluginActionPlacement): () => void;
  refreshActions(): void;
  refreshSubmissions(): void;
  registerSettings(
    mount: PluginView["mount"],
  ): () => void;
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
