import * as fs from "node:fs";
import * as path from "node:path";
import { readJsonSafe } from "./fs-utils.js";
import type { SessionLink, SessionsMap } from "./schemas.js";

export type SessionsMapLike =
  | SessionsMap
  | Record<string, SessionLink>
  | null
  | undefined;

export interface LearnHarnessChat {
  id: string;
  title: string;
  kind: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  fileBytes: number;
  compactionRisk: boolean;
  compactionReasons: string[];
  link?: SessionLink;
}

export interface SessionDigest {
  chatId: string;
  title: string;
  kind: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  fileBytes: number;
  compactionRisk: boolean;
  compactionReasons: string[];
  link?: SessionLink;
  openingGoal: string;
  toolsCalled: string[];
  questionsPosed: string[];
  learnerAnswers: string[];
  learnerStruggles: string[];
  latestAssistantSummary: string;
  truncated: boolean;
}

export interface ParsedToolCall {
  name: string;
  arguments?: unknown;
}

export interface ParsedToolResult {
  name: string;
  text: string;
}

export interface ParsedCustomEvent {
  type: string;
  data: unknown;
}

export interface ParsedChatMessage {
  role: "user" | "assistant" | "toolResult" | "custom" | "system" | "unknown";
  text: string;
  toolCalls: ParsedToolCall[];
  toolResults: ParsedToolResult[];
  customEvents: ParsedCustomEvent[];
}

export type GraphRecord = Record<string, unknown>;

export interface LearnHarnessGraph {
  nodes: GraphRecord[];
  chains: GraphRecord[];
  coverage: GraphRecord[];
  warnings: string[];
}

export interface QueryGraphOptions {
  query?: string;
  courseId?: string;
  topicId?: string;
  chatId?: string;
  limit?: number;
}

export interface AttributedGraphSession {
  chatId: string;
  requestId?: string;
  sourceType: SessionLink["sourceType"];
  mode: SessionLink["mode"];
  title: string;
  courseId?: string;
  topicId?: string;
  projectName?: string;
}

export type AttributedGraphNode = GraphRecord & {
  courseIds: string[];
  topicIds: string[];
  chatIds: string[];
  sessions: AttributedGraphSession[];
};

export interface QueryGraphResult {
  nodes: AttributedGraphNode[];
  chains: GraphRecord[];
  totalMatched: number;
}

/* -------------------------------------------------------------------------- */
/* Generic helpers                                                            */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values));
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function sliceWithEllipsis(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  if (maxChars === 1) return "…";
  return `${value.slice(0, maxChars - 1).trimEnd()}…`;
}

function coerceTimestamp(value: unknown, fallbackMs: number): string {
  if (typeof value === "string" && value.trim().length > 0) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  const fallback = new Date(
    Number.isFinite(fallbackMs) && fallbackMs > 0
      ? fallbackMs
      : Date.now(),
  );
  return fallback.toISOString();
}

function getLinksMap(
  sessionsMap: SessionsMapLike,
): Record<string, SessionLink> {
  if (!sessionsMap || typeof sessionsMap !== "object") return {};
  const record = sessionsMap as Record<string, unknown>;
  if (isRecord(record.links)) {
    return record.links as Record<string, SessionLink>;
  }
  return sessionsMap as Record<string, SessionLink>;
}

export const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_GRAPH_FILE_BYTES = 25 * 1024 * 1024;

function findLink(
  sessionsMap: SessionsMapLike,
  chatId: string,
): SessionLink | undefined {
  const links = getLinksMap(sessionsMap);
  return Object.prototype.hasOwnProperty.call(links, chatId)
    ? links[chatId]
    : undefined;
}

/* -------------------------------------------------------------------------- */
/* Chat files                                                                 */
/* -------------------------------------------------------------------------- */

function chatsDirectory(dataDir: string): string {
  return path.join(dataDir, "chats");
}

function chatFileStemId(fileName: string): string {
  return fileName.replace(/\.json$/i, "").replace(/^chat_/i, "");
}

function isSafeChatId(chatId: string): boolean {
  if (typeof chatId !== "string") return false;
  if (chatId.length === 0 || chatId.length > 256) return false;
  if (chatId === "." || chatId === "..") return false;
  if (/[\\/\0]/.test(chatId)) return false;
  if (chatId.startsWith(".")) return false;
  return true;
}

interface ChatMetadata {
  id: string;
  title: string;
  kind: string;
  createdAt: string;
  updatedAt: string;
  messages: unknown[];
  messageCount: number;
  fileBytes: number;
  compactionRisk: boolean;
  compactionReasons: string[];
  link?: SessionLink;
}

function extractMessages(raw: Record<string, unknown>): unknown[] {
  if (Array.isArray(raw.messages)) return raw.messages;
  if (Array.isArray(raw.turns)) return raw.turns;
  return [];
}

function deriveChatMetadata(
  raw: Record<string, unknown>,
  fileName: string,
  stat: fs.Stats,
  sessionsMap: SessionsMapLike,
): ChatMetadata {
  const stemId = chatFileStemId(fileName);
  const id =
    typeof raw.id === "string" && raw.id.trim().length > 0
      ? raw.id
      : stemId;

  const rawTitle =
    (typeof raw.title === "string" && raw.title) ||
    (typeof raw.name === "string" && raw.name) ||
    (typeof raw.subject === "string" && raw.subject) ||
    "Untitled chat";
  const title = collapseWhitespace(rawTitle) || "Untitled chat";

  const meta = isRecord(raw.metadata) ? raw.metadata : undefined;
  const rawKind =
    (typeof raw.kind === "string" && raw.kind) ||
    (typeof raw.type === "string" && raw.type) ||
    (meta && typeof meta.kind === "string" && meta.kind) ||
    "teach";
  const kind = rawKind;

  const createdAt = coerceTimestamp(
    raw.createdAt ?? raw.created_at ?? raw.created ?? raw.timestamp,
    stat.birthtimeMs || stat.mtimeMs,
  );
  const updatedAt = coerceTimestamp(
    raw.updatedAt ?? raw.updated_at ?? raw.updated ?? raw.modifiedAt,
    stat.mtimeMs,
  );

  const messages = extractMessages(raw);
  const messageCount = messages.length;
  const fileBytes = stat.size;
  const compactionReasons: string[] = [];
  if (messageCount > 120) {
    compactionReasons.push(`messageCount ${messageCount} > 120`);
  }
  if (fileBytes > 1_500_000) {
    compactionReasons.push(`fileBytes ${fileBytes} > 1500000`);
  }

  const link = findLink(sessionsMap, id) ?? findLink(sessionsMap, stemId);

  return {
    id,
    title,
    kind,
    createdAt,
    updatedAt,
    messages,
    messageCount,
    fileBytes,
    compactionRisk: compactionReasons.length > 0,
    compactionReasons,
    ...(link ? { link } : {}),
  };
}

function toChatListing(meta: ChatMetadata): LearnHarnessChat {
  return {
    id: meta.id,
    title: meta.title,
    kind: meta.kind,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messageCount: meta.messageCount,
    fileBytes: meta.fileBytes,
    compactionRisk: meta.compactionRisk,
    compactionReasons: meta.compactionReasons,
    ...(meta.link ? { link: meta.link } : {}),
  };
}

function compareChatsNewestFirst(
  a: LearnHarnessChat,
  b: LearnHarnessChat,
): number {
  const aTime = Date.parse(a.updatedAt);
  const bTime = Date.parse(b.updatedAt);
  if (!Number.isNaN(aTime) && !Number.isNaN(bTime) && aTime !== bTime) {
    return bTime - aTime;
  }
  if (a.updatedAt !== b.updatedAt) {
    return b.updatedAt.localeCompare(a.updatedAt);
  }
  return a.id.localeCompare(b.id);
}

/**
 * List LearnHarness chats without mutating the data directory. Malformed chat
 * files are ignored so one bad file cannot break the listing.
 */
export function listLearnHarnessChats(
  dataDir: string,
  sessionsMap?: SessionsMapLike,
): LearnHarnessChat[] {
  const dir = chatsDirectory(dataDir);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const chats: LearnHarnessChat[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/^chat_.*\.json$/i.test(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    try {
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      if (stat.size > MAX_CHAT_FILE_BYTES) {
        const stemId = chatFileStemId(entry.name);
        const link = findLink(sessionsMap, stemId);
        chats.push({
          id: stemId,
          title: link?.title ?? "Oversized chat",
          kind: "teach",
          createdAt: coerceTimestamp(undefined, stat.birthtimeMs || stat.mtimeMs),
          updatedAt: coerceTimestamp(undefined, stat.mtimeMs),
          messageCount: 0,
          fileBytes: stat.size,
          compactionRisk: true,
          compactionReasons: [
            `fileBytes ${stat.size} > 1500000`,
            `fileBytes ${stat.size} exceeds max read limit (${MAX_CHAT_FILE_BYTES})`,
          ],
          ...(link ? { link } : {}),
        });
        continue;
      }
      const raw = readJsonSafe<unknown>(fullPath);
      if (!isRecord(raw)) continue;
      const meta = deriveChatMetadata(raw, entry.name, stat, sessionsMap);
      chats.push(toChatListing(meta));
    } catch {
      // Skip unreadable or corrupt chat files.
    }
  }
  return chats.sort(compareChatsNewestFirst);
}

function readChatByChatId(
  dataDir: string,
  chatId: string,
): { meta: ChatMetadata; raw: Record<string, unknown> } | null {
  if (!isSafeChatId(chatId)) return null;
  const dir = chatsDirectory(dataDir);
  const candidateNames = [`chat_${chatId}.json`];
  // Some callers pass a chat id that already includes the `chat_` prefix,
  // matching a file named `chat_<id>.json` directly.
  if (chatId.startsWith("chat_")) {
    candidateNames.push(`${chatId}.json`);
  }

  for (const fileName of candidateNames) {
    const fullPath = path.join(dir, fileName);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    if (stat.size > MAX_CHAT_FILE_BYTES) continue;
    const raw = readJsonSafe<unknown>(fullPath);
    if (!isRecord(raw)) continue;
    const meta = deriveChatMetadata(raw, fileName, stat, undefined);
    return { meta, raw };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Message parsing                                                            */
/* -------------------------------------------------------------------------- */

function normalisedType(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.toLowerCase().replace(/[\s_-]+/g, "");
}

function extractTextFromContent(value: unknown, depth = 0): string {
  if (depth > 8) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => extractTextFromContent(item, depth + 1))
      .filter((part) => part.length > 0)
      .join("\n");
  }
  if (!isRecord(value)) return "";

  const type = normalisedType(value.type ?? value.kind);
  if (
    type.includes("toolcall") ||
    type.includes("toolresult") ||
    type === "custom" ||
    type === "thinking"
  ) {
    return "";
  }

  for (const key of [
    "text",
    "content",
    "value",
    "message",
    "output",
    "result",
  ]) {
    const candidate = value[key];
    if (typeof candidate === "string") return candidate;
    if (candidate !== undefined && candidate !== null) {
      const nested = extractTextFromContent(candidate, depth + 1);
      if (nested.length > 0) return nested;
    }
  }
  return "";
}

function getToolCallName(record: Record<string, unknown>): string {
  const fn = isRecord(record.function) ? record.function : undefined;
  const candidate =
    record.name ??
    record.toolName ??
    record.tool_name ??
    record.tool ??
    record.functionName ??
    fn?.name;
  return typeof candidate === "string" && candidate.trim().length > 0
    ? candidate.trim()
    : "unknown";
}

function getToolCallArguments(record: Record<string, unknown>): unknown {
  const fn = isRecord(record.function) ? record.function : undefined;
  return (
    record.arguments ??
    record.args ??
    record.input ??
    record.parameters ??
    fn?.arguments ??
    fn?.args
  );
}

function extractToolCallObject(
  value: unknown,
): ParsedToolCall | undefined {
  if (!isRecord(value)) return undefined;
  const nested =
    value.toolCall ?? value.tool_call ?? value.functionCall ?? value.function_call;
  if (nested !== undefined) {
    const parsed = extractToolCallObject(nested);
    if (parsed) return parsed;
  }
  const name = getToolCallName(value);
  return {
    name,
    arguments: getToolCallArguments(value),
  };
}

function appendText(
  parts: string[],
  value: unknown,
): void {
  if (typeof value === "string") {
    if (value.length > 0) parts.push(value);
    return;
  }
  const extracted = extractTextFromContent(value);
  if (extracted.length > 0) parts.push(extracted);
}

function parseAssistantBlock(
  block: unknown,
  parts: string[],
  toolCalls: ParsedToolCall[],
  toolResults: ParsedToolResult[],
  customEvents: ParsedCustomEvent[],
): void {
  if (typeof block === "string") {
    appendText(parts, block);
    return;
  }
  if (!isRecord(block)) return;

  const type = normalisedType(
    block.type ?? block.kind ?? block.blockType ?? block.block_type,
  );

  if (
    type === "toolcall" ||
    type === "tooluse" ||
    type === "functioncall" ||
    type === "toolinvocation"
  ) {
    const call = extractToolCallObject(block);
    if (call) toolCalls.push(call);
    return;
  }

  if (
    type === "toolresult" ||
    type === "toolresponse" ||
    type === "functionresult" ||
    type === "tooloutput"
  ) {
    const fn = isRecord(block.function) ? block.function : undefined;
    const rawName =
      block.toolName ??
      block.tool_name ??
      block.name ??
      block.tool ??
      fn?.name ??
      "tool";
    const name =
      typeof rawName === "string" && rawName.trim().length > 0
        ? rawName.trim()
        : "tool";
    const resultValue =
      block.result ?? block.content ?? block.output ?? block.text ?? block.value;
    toolResults.push({ name, text: extractTextFromContent(resultValue) });
    return;
  }

  if (type === "custom") {
    const customType =
      block.customType ??
      block.custom_type ??
      block.name ??
      block.subtype ??
      (isRecord(block.custom) ? block.custom.type : undefined) ??
      "custom";
    const data =
      block.data ?? block.payload ?? block.value ?? block.content ?? block.custom;
    customEvents.push({
      type:
        typeof customType === "string" && customType.trim().length > 0
          ? customType.trim()
          : "custom",
      data,
    });
    appendText(parts, extractTextFromContent(data));
    return;
  }

  if (
    type === "thinking" ||
    type === "image" ||
    type === "imageurl" ||
    type === "file"
  ) {
    return;
  }

  // Text-like or unknown block: capture any readable text it carries.
  if (typeof block.text === "string") {
    appendText(parts, block.text);
  } else if (block.text !== undefined) {
    appendText(parts, extractTextFromContent(block.text));
  } else if (typeof block.content === "string") {
    appendText(parts, block.content);
  } else if (block.content !== undefined) {
    appendText(parts, extractTextFromContent(block.content));
  } else if (typeof block.value === "string") {
    appendText(parts, block.value);
  } else {
    const embeddedCall = extractToolCallObject(block);
    if (embeddedCall && embeddedCall.name !== "unknown") {
      toolCalls.push(embeddedCall);
    }
  }
}

function parseAssistantMessage(
  raw: Record<string, unknown>,
  content: unknown,
): ParsedChatMessage {
  const parts: string[] = [];
  const toolCalls: ParsedToolCall[] = [];
  const toolResults: ParsedToolResult[] = [];
  const customEvents: ParsedCustomEvent[] = [];

  if (Array.isArray(content)) {
    for (const block of content) {
      parseAssistantBlock(block, parts, toolCalls, toolResults, customEvents);
    }
  } else if (typeof content === "string") {
    parts.push(content);
  } else if (content !== undefined && content !== null) {
    parseAssistantBlock(content, parts, toolCalls, toolResults, customEvents);
  }

  const topLevelCalls = raw.tool_calls ?? raw.toolCalls;
  if (Array.isArray(topLevelCalls)) {
    for (const item of topLevelCalls) {
      const call = extractToolCallObject(item);
      if (call) toolCalls.push(call);
    }
  } else if (topLevelCalls !== undefined) {
    const call = extractToolCallObject(topLevelCalls);
    if (call) toolCalls.push(call);
  }
  const singleCall = raw.toolCall ?? raw.tool_call ?? raw.function_call;
  if (singleCall !== undefined && !Array.isArray(topLevelCalls)) {
    const call = extractToolCallObject(singleCall);
    if (call) toolCalls.push(call);
  }

  return {
    role: "assistant",
    text: parts.join("\n").trim(),
    toolCalls,
    toolResults,
    customEvents,
  };
}

function parseRole(raw: Record<string, unknown>): string {
  const explicit =
    raw.role ?? raw.type ?? raw.kind ?? raw.author ?? raw.from ?? raw.sender;
  if (typeof explicit === "string" && explicit.trim().length > 0) {
    return normalisedType(explicit);
  }
  if ("toolResult" in raw || "tool_result" in raw) return "toolresult";
  if ("customType" in raw || "custom_type" in raw) return "custom";
  if ("toolCall" in raw || "tool_calls" in raw) return "assistant";
  if (typeof raw.user === "string") return "user";
  if (typeof raw.assistant === "string" || Array.isArray(raw.assistant)) {
    return "assistant";
  }
  return "unknown";
}

export function parseChatMessages(messages: unknown[]): ParsedChatMessage[] {
  const parsed: ParsedChatMessage[] = [];

  for (const rawMessage of messages) {
    if (typeof rawMessage === "string") {
      parsed.push({
        role: "user",
        text: rawMessage,
        toolCalls: [],
        toolResults: [],
        customEvents: [],
      });
      continue;
    }
    if (!isRecord(rawMessage)) continue;

    // Tolerate compact `{ user: "..." }` / `{ assistant: [...] }` records.
    let raw: Record<string, unknown> = rawMessage;
    if (
      rawMessage.role === undefined &&
      rawMessage.type === undefined &&
      typeof rawMessage.user === "string" &&
      rawMessage.content === undefined
    ) {
      raw = { ...rawMessage, role: "user", content: rawMessage.user };
    } else if (
      rawMessage.role === undefined &&
      rawMessage.type === undefined &&
      rawMessage.assistant !== undefined &&
      rawMessage.content === undefined
    ) {
      raw = { ...rawMessage, role: "assistant", content: rawMessage.assistant };
    }

    const role = parseRole(raw);

    if (role === "user" || role === "human" || role === "learner") {
      const content =
        raw.content ?? raw.text ?? raw.message ?? raw.value ?? raw.input;
      parsed.push({
        role: "user",
        text: extractTextFromContent(content).trim(),
        toolCalls: [],
        toolResults: [],
        customEvents: [],
      });
      continue;
    }

    if (role === "assistant" || role === "ai" || role === "model") {
      const content =
        raw.content ??
        raw.text ??
        raw.message ??
        raw.output ??
        raw.value ??
        raw.assistant;
      parsed.push(parseAssistantMessage(raw, content));
      continue;
    }

    if (
      role === "toolresult" ||
      role === "tool" ||
      role === "function" ||
      role === "functionresult" ||
      role === "toolresponse"
    ) {
      const fn = isRecord(raw.function) ? raw.function : undefined;
      const rawName =
        raw.toolName ??
        raw.tool_name ??
        raw.name ??
        raw.tool ??
        fn?.name ??
        "tool";
      const name =
        typeof rawName === "string" && rawName.trim().length > 0
          ? rawName.trim()
          : "tool";
      const toolResults: ParsedToolResult[] = [];
      let text = "";
      if (Array.isArray(raw.content)) {
        const parts: string[] = [];
        const calls: ParsedToolCall[] = [];
        const customEvents: ParsedCustomEvent[] = [];
        for (const block of raw.content) {
          parseAssistantBlock(
            block,
            parts,
            calls,
            toolResults,
            customEvents,
          );
        }
        text = parts.join("\n").trim();
      } else {
        text = extractTextFromContent(
          raw.content ?? raw.result ?? raw.output ?? raw.text ?? raw.value,
        ).trim();
      }
      if (toolResults.length === 0) {
        toolResults.push({ name, text });
      }
      parsed.push({
        role: "toolResult",
        text,
        toolCalls: [],
        toolResults,
        customEvents: [],
      });
      continue;
    }

    if (role === "custom") {
      const rawType =
        raw.customType ??
        raw.custom_type ??
        raw.name ??
        raw.subtype ??
        (isRecord(raw.custom) ? raw.custom.type : undefined) ??
        "custom";
      const customType =
        typeof rawType === "string" && rawType.trim().length > 0
          ? rawType.trim()
          : "custom";
      const data =
        raw.data ??
        raw.payload ??
        raw.value ??
        raw.content ??
        raw.custom;
      parsed.push({
        role: "custom",
        text: extractTextFromContent(data).trim(),
        toolCalls: [],
        toolResults: [],
        customEvents: [{ type: customType, data }],
      });
      continue;
    }

    if (role === "system" || role === "developer") {
      parsed.push({
        role: "system",
        text: extractTextFromContent(
          raw.content ?? raw.text ?? raw.message ?? raw.value,
        ).trim(),
        toolCalls: [],
        toolResults: [],
        customEvents: [],
      });
      continue;
    }

    const fallbackText = extractTextFromContent(
      raw.content ?? raw.text ?? raw.message ?? raw.value,
    ).trim();
    parsed.push({
      role: "unknown",
      text: fallbackText,
      toolCalls: [],
      toolResults: [],
      customEvents: [],
    });
  }

  return parsed;
}

/* -------------------------------------------------------------------------- */
/* Digest extraction                                                          */
/* -------------------------------------------------------------------------- */

const STRUGGLE_PATTERN =
  /\b(?:i\s*(?:'|’)?m\s+)?(?:don'?t|do not|dont)\s+understand\b|\bconfused\b|\bnot\s+sure\b|\b(?:i\s*(?:'|’)?m\s+)?stuck\b|\bno\s+idea\b|\bhelp\b|\bne\s+znam\b|\bne\s+razumijem\b|\bzbunjen[ae]?\b|\bne\s+kontam\b|\bne\s+shva[cć]am\b|\bte[sš]ko\b|\bcan(?:'|’)?t\s+(?:get|follow|understand)\b|\bstruggling\b/i;

const QUESTION_MARKER_PATTERN =
  /^(?:(?:\d+[.)]\s*)|[-*]\s*)?(?:problem|question|exercise|task|zadatak|pitanje)\b/i;

function extractQuestions(assistantTexts: string[]): string[] {
  const questions: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string): void => {
    let cleaned = collapseWhitespace(raw);
    if (cleaned.length < 3) return;
    // If a captured chunk starts after an earlier sentence, keep the question.
    const sentenceBreak = cleaned.lastIndexOf(". ");
    if (sentenceBreak >= 0 && cleaned.indexOf("?") > sentenceBreak) {
      cleaned = cleaned.slice(sentenceBreak + 2).trim();
    }
    cleaned = sliceWithEllipsis(cleaned, 240);
    if (seen.has(cleaned)) return;
    seen.add(cleaned);
    questions.push(cleaned);
  };

  for (const text of assistantTexts) {
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      if (line.includes("?")) {
        for (const chunk of line.split(/(?<=\?)\s+/)) {
          if (chunk.includes("?")) {
            for (const match of chunk.match(/[^?]*\?/g) ?? []) {
              push(match);
              if (questions.length >= 12) return questions;
            }
          }
        }
      } else if (QUESTION_MARKER_PATTERN.test(line)) {
        push(line);
        if (questions.length >= 12) return questions;
      }
    }
  }
  return questions;
}

function trimDigestToBudget(
  digest: SessionDigest,
  maxChars: number,
): SessionDigest {
  const limit = Number.isFinite(maxChars)
    ? Math.max(1, Math.floor(maxChars))
    : 6000;
  const clone: SessionDigest = {
    ...digest,
    toolsCalled: [...digest.toolsCalled],
    questionsPosed: [...digest.questionsPosed],
    learnerAnswers: [...digest.learnerAnswers],
    learnerStruggles: [...digest.learnerStruggles],
  };
  const measure = (): number => JSON.stringify(clone).length;
  if (measure() <= limit) return clone;

  clone.truncated = true;
  const arrays = [
    clone.learnerAnswers,
    clone.questionsPosed,
    clone.learnerStruggles,
    clone.toolsCalled,
  ];
  let guard = 0;

  while (measure() > limit && guard < 20_000) {
    guard += 1;
    const over = measure() - limit;

    if (clone.latestAssistantSummary.length > 24) {
      const target = Math.max(
        24,
        clone.latestAssistantSummary.length - over,
      );
      clone.latestAssistantSummary = sliceWithEllipsis(
        clone.latestAssistantSummary,
        target,
      );
      continue;
    }
    if (clone.openingGoal.length > 24) {
      const target = Math.max(24, clone.openingGoal.length - over);
      clone.openingGoal = sliceWithEllipsis(clone.openingGoal, target);
      continue;
    }

    let shortenedArrayItem = false;
    for (const arr of arrays) {
      for (let index = arr.length - 1; index >= 0; index -= 1) {
        if (arr[index].length > 40) {
          const target = Math.max(40, arr[index].length - over);
          arr[index] = sliceWithEllipsis(arr[index], target);
          shortenedArrayItem = true;
          break;
        }
      }
      if (shortenedArrayItem) break;
    }
    if (shortenedArrayItem) continue;

    const longestArray = arrays
      .filter((arr) => arr.length > 0)
      .sort((a, b) => b.length - a.length)[0];
    if (longestArray) {
      longestArray.pop();
      continue;
    }

    if (clone.latestAssistantSummary.length > 0) {
      const target = Math.max(0, clone.latestAssistantSummary.length - over);
      clone.latestAssistantSummary = sliceWithEllipsis(
        clone.latestAssistantSummary,
        target,
      );
      continue;
    }
    if (clone.openingGoal.length > 0) {
      const target = Math.max(0, clone.openingGoal.length - over);
      clone.openingGoal = sliceWithEllipsis(clone.openingGoal, target);
      continue;
    }
    if (clone.title.length > 8) {
      const target = Math.max(8, clone.title.length - over);
      clone.title = sliceWithEllipsis(clone.title, target);
      continue;
    }
    if (clone.link) {
      delete clone.link;
      continue;
    }
    break;
  }
  return clone;
}

/**
 * Build a structured, bounded digest for a LearnHarness chat. Returns `null`
 * when the chat does not exist or cannot be parsed.
 */
export function getSessionDigest(
  dataDir: string,
  chatId: string,
  sessionsMap?: SessionsMapLike,
  maxChars = 6000,
): SessionDigest | null {
  const loaded = readChatByChatId(dataDir, chatId);
  if (!loaded) return null;

  const { meta, raw } = loaded;
  const rawMessages = extractMessages(raw);
  const parsedMessages = parseChatMessages(rawMessages);

  const link =
    meta.link ??
    findLink(sessionsMap, meta.id) ??
    findLink(sessionsMap, chatId);
  if (link && !meta.link) meta.link = link;

  const userTexts = parsedMessages
    .filter((message) => message.role === "user")
    .map((message) => collapseWhitespace(message.text))
    .filter((text) => text.length > 0);
  const assistantTexts = parsedMessages
    .filter((message) => message.role === "assistant")
    .map((message) => message.text.trim())
    .filter((text) => text.length > 0);

  let openingGoal = userTexts[0] ?? "";
  if (openingGoal.length === 0) {
    for (const message of parsedMessages) {
      for (const event of message.customEvents) {
        if (isRecord(event.data)) {
          const candidate =
            typeof event.data.goal === "string"
              ? event.data.goal
              : typeof event.data.prompt === "string"
                ? event.data.prompt
                : undefined;
          if (candidate && candidate.trim().length > 0) {
            openingGoal = collapseWhitespace(candidate);
            break;
          }
        }
      }
      if (openingGoal.length > 0) break;
    }
  }
  openingGoal = sliceWithEllipsis(openingGoal, 500);

  const toolsCalled: string[] = [];
  for (const message of parsedMessages) {
    for (const call of message.toolCalls) {
      const name = call.name.trim();
      if (name.length > 0 && name !== "unknown" && !toolsCalled.includes(name)) {
        toolsCalled.push(name);
      }
    }
  }

  const questionsPosed = extractQuestions(assistantTexts);

  const learnerAnswers: string[] = [];
  for (const text of userTexts.slice(1)) {
    const cleaned = sliceWithEllipsis(text, 300);
    if (!learnerAnswers.includes(cleaned)) learnerAnswers.push(cleaned);
    if (learnerAnswers.length >= 12) break;
  }

  const learnerStruggles: string[] = [];
  for (const text of userTexts.slice(1)) {
    if (!STRUGGLE_PATTERN.test(text)) continue;
    const cleaned = sliceWithEllipsis(text, 300);
    if (!learnerStruggles.includes(cleaned)) learnerStruggles.push(cleaned);
    if (learnerStruggles.length >= 8) break;
  }

  const latestAssistantSummary = sliceWithEllipsis(
    assistantTexts.length > 0
      ? assistantTexts[assistantTexts.length - 1]
      : "",
    1600,
  );

  const digest: SessionDigest = {
    chatId: meta.id,
    title: meta.title,
    kind: meta.kind,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messageCount: meta.messageCount,
    fileBytes: meta.fileBytes,
    compactionRisk: meta.compactionRisk,
    compactionReasons: meta.compactionReasons,
    ...(link ? { link } : {}),
    openingGoal,
    toolsCalled,
    questionsPosed,
    learnerAnswers,
    learnerStruggles,
    latestAssistantSummary,
    truncated: false,
  };

  return trimDigestToBudget(digest, maxChars);
}

/* -------------------------------------------------------------------------- */
/* Graph reading and querying                                                 */
/* -------------------------------------------------------------------------- */

function readJsonlRecords(
  filePath: string,
  warnings: string[],
): GraphRecord[] {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    warnings.push(`Unable to read ${filePath}: ${String(error)}`);
    return [];
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    warnings.push(`Skipped non-regular or symlinked graph file ${filePath}`);
    return [];
  }
  if (stat.size > MAX_GRAPH_FILE_BYTES) {
    warnings.push(
      `Skipped ${filePath}: size (${stat.size} bytes) exceeds max graph file limit (${MAX_GRAPH_FILE_BYTES} bytes)`,
    );
    return [];
  }

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    warnings.push(`Unable to read ${filePath}: ${String(error)}`);
    return [];
  }

  const records: GraphRecord[] = [];
  const lines = raw.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        records.push(parsed);
      } else {
        warnings.push(
          `${filePath}:${index + 1}: ignored non-object JSONL entry`,
        );
      }
    } catch {
      warnings.push(
        `${filePath}:${index + 1}: ignored malformed JSONL line`,
      );
    }
  }
  return records;
}

/**
 * Read LearnHarness graph JSONL files strictly read-only. Missing files yield
 * empty arrays, and malformed lines are skipped with warnings.
 */
export function readGraph(dataDir: string): LearnHarnessGraph {
  const graphDir = path.join(dataDir, "graph");
  const warnings: string[] = [];
  return {
    nodes: readJsonlRecords(path.join(graphDir, "nodes.jsonl"), warnings),
    chains: readJsonlRecords(path.join(graphDir, "chains.jsonl"), warnings),
    coverage: readJsonlRecords(
      path.join(graphDir, "coverage.jsonl"),
      warnings,
    ),
    warnings,
  };
}

function provenanceChatIds(node: GraphRecord): string[] {
  const ids: string[] = [];
  const provenance = node.provenance;
  const entries = Array.isArray(provenance)
    ? provenance
    : isRecord(provenance)
      ? [provenance]
      : [];
  for (const entry of entries) {
    if (typeof entry === "string" && entry.length > 0) {
      ids.push(entry);
    } else if (isRecord(entry) && typeof entry.chatId === "string") {
      if (entry.chatId.length > 0) ids.push(entry.chatId);
    }
  }
  return uniqueStrings(ids);
}

function graphNodeSearchText(node: GraphRecord): string {
  const parts: string[] = [];
  const pushValue = (value: unknown): void => {
    if (typeof value === "string") {
      parts.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") parts.push(item);
      }
    }
  };
  for (const key of [
    "id",
    "name",
    "title",
    "statement",
    "aliases",
    "description",
    "label",
    "summary",
    "concept",
    "tags",
    "keywords",
    "properties",
  ]) {
    pushValue(node[key]);
  }
  if (isRecord(node.properties)) {
    for (const value of Object.values(node.properties)) {
      pushValue(value);
    }
  }
  return collapseWhitespace(parts.join(" ")).toLowerCase();
}

const CHAIN_NODE_KEYS = [
  "premises",
  "conclusion",
  "nodeIds",
  "node_ids",
  "nodes",
  "propositions",
  "propositionIds",
  "proposition_ids",
  "members",
  "path",
  "from",
  "to",
  "source",
  "target",
  "sourceId",
  "targetId",
  "source_id",
  "target_id",
  "fromNodeId",
  "toNodeId",
  "from_node_id",
  "to_node_id",
  "a",
  "b",
  "via",
  "edges",
  "steps",
  "links",
  "route",
];

function extractChainNodeIds(
  chain: GraphRecord,
  knownNodeIds: ReadonlySet<string>,
): string[] {
  const ids: string[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 5 || value === null || value === undefined) return;
    if (typeof value === "string") {
      if (knownNodeIds.has(value)) ids.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (isRecord(value)) {
      for (const key of [
        "id",
        "nodeId",
        "node_id",
        "from",
        "to",
        "source",
        "target",
        "sourceId",
        "targetId",
        "fromNodeId",
        "toNodeId",
      ]) {
        if (key in value) visit(value[key], depth + 1);
      }
    }
  };
  for (const key of CHAIN_NODE_KEYS) {
    if (key in chain) visit(chain[key], 0);
  }
  return uniqueStrings(ids);
}

/**
 * Query graph nodes with attribution through `sessionsMap`, returning the
 * matching nodes plus chains that connect at least two returned nodes.
 */
export function queryGraph(
  dataDir: string,
  sessionsMap: SessionsMapLike,
  opts: QueryGraphOptions = {},
): QueryGraphResult {
  const graph = readGraph(dataDir);
  const links = getLinksMap(sessionsMap);
  const knownNodeIds = new Set<string>();
  for (const node of graph.nodes) {
    if (typeof node.id === "string") knownNodeIds.add(node.id);
  }

  const queryText = collapseWhitespace(opts.query ?? "").toLowerCase();
  const queryTokens =
    queryText.length > 0
      ? Array.from(new Set(queryText.match(/[\p{L}\p{N}_]+/gu) ?? []))
      : [];

  const scored: Array<{ node: AttributedGraphNode; score: number; order: number }> =
    [];

  graph.nodes.forEach((node, order) => {
    const chatIds = provenanceChatIds(node);
    const nodeLinks = chatIds
      .map((chatId) => ({
        chatId,
        link: Object.prototype.hasOwnProperty.call(links, chatId)
          ? links[chatId]
          : undefined,
      }))
      .filter(
        (entry): entry is { chatId: string; link: SessionLink } =>
          entry.link !== undefined,
      );

    if (opts.chatId !== undefined && !chatIds.includes(opts.chatId)) {
      return;
    }
    if (opts.courseId !== undefined || opts.topicId !== undefined) {
      const matchesAttribution = nodeLinks.some(
        ({ link }) =>
          (opts.courseId === undefined || link.courseId === opts.courseId) &&
          (opts.topicId === undefined || link.topicId === opts.topicId),
      );
      if (!matchesAttribution) return;
    }

    let score = 0;
    if (queryTokens.length > 0) {
      const searchable = graphNodeSearchText(node);
      if (!queryTokens.every((token) => searchable.includes(token))) return;
      if (searchable.includes(queryText)) score += 10;
      const nameText = collapseWhitespace(
        [
          node.name,
          node.title,
          node.label,
          node.id,
        ]
          .filter((value): value is string => typeof value === "string")
          .join(" "),
      ).toLowerCase();
      if (nameText.includes(queryText)) score += 6;
      for (const token of queryTokens) {
        if (nameText.includes(token)) score += 2;
        if (searchable.includes(token)) score += 1;
      }
    }

    const courseIds = uniqueStrings(
      nodeLinks
        .map(({ link }) => link.courseId)
        .filter((value): value is string => typeof value === "string"),
    );
    const topicIds = uniqueStrings(
      nodeLinks
        .map(({ link }) => link.topicId)
        .filter((value): value is string => typeof value === "string"),
    );
    const seenSessionKeys = new Set<string>();
    const sessions: AttributedGraphSession[] = [];
    for (const { chatId, link } of nodeLinks) {
      if (seenSessionKeys.has(chatId)) continue;
      seenSessionKeys.add(chatId);
      sessions.push({
        chatId,
        ...(link.requestId !== undefined
          ? { requestId: link.requestId }
          : {}),
        sourceType: link.sourceType,
        mode: link.mode,
        title: link.title,
        ...(link.courseId !== undefined ? { courseId: link.courseId } : {}),
        ...(link.topicId !== undefined ? { topicId: link.topicId } : {}),
        ...(link.projectName !== undefined
          ? { projectName: link.projectName }
          : {}),
      });
    }

    const attributed: AttributedGraphNode = {
      ...node,
      courseIds,
      topicIds,
      chatIds,
      sessions,
    };
    scored.push({ node: attributed, score, order });
  });

  if (queryTokens.length > 0) {
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
  }
  const totalMatched = scored.length;

  const rawLimit = opts.limit ?? 50;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(200, Math.max(0, Math.floor(rawLimit)))
    : 50;
  const selected = scored.slice(0, limit).map((entry) => entry.node);
  const matchedIds = new Set(
    selected
      .map((node) => node.id)
      .filter((id): id is string => typeof id === "string"),
  );

  const chains = graph.chains.filter((chain) => {
    const chainIds = extractChainNodeIds(chain, knownNodeIds);
    const matchedCount = chainIds.filter((id) => matchedIds.has(id)).length;
    return matchedCount >= 2;
  });

  return { nodes: selected, chains, totalMatched };
}
