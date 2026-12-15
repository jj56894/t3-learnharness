import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteJson, readJsonSafe } from "./fs-utils.js";
import {
  SessionLinkSchema,
  SessionOutcomeSchema,
  SessionRequestSchema,
  SessionsMapSchema,
  SessionStatusSchema,
  type SessionLink,
  type SessionLinkInput,
  type SessionMode,
  type SessionOutcome,
  type SessionOutcomeInput,
  type SessionRequest,
  type SessionRequestInput,
  type SessionsMap,
  type SessionSourceType,
  type SessionStatus,
} from "./schemas.js";

export interface BridgeStoreOptions {
  now?: () => Date;
}

export type CreateRequestInput = Omit<
  SessionRequestInput,
  "id" | "createdAt" | "updatedAt" | "status"
> &
  Partial<
    Pick<SessionRequest, "id" | "createdAt" | "updatedAt" | "status">
  >;

export interface RequestFilter {
  status?: SessionStatus;
  sourceType?: SessionSourceType;
  mode?: SessionMode;
  courseId?: string;
  topicId?: string;
  priority?: NonNullable<SessionRequest["priority"]>;
}

export type RecordOutcomeInput = Omit<SessionOutcomeInput, "recordedAt"> & {
  recordedAt?: string;
};

export type LhSnapshot = Record<string, unknown>;

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BRIDGE_WRITE_OPTIONS = { mode: 0o600, dirMode: 0o700 } as const;

function assertValidRequestId(requestId: string): void {
  if (typeof requestId !== "string" || !REQUEST_ID_PATTERN.test(requestId)) {
    throw new Error(`Invalid session request id: ${String(requestId)}`);
  }
}

function assertValidChatId(chatId: string): string {
  if (typeof chatId !== "string") {
    throw new Error("Invalid chatId: must be a non-empty string");
  }
  const trimmed = chatId.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 256 ||
    FORBIDDEN_KEYS.has(trimmed) ||
    /[\0\r\n]/.test(trimmed)
  ) {
    throw new Error(`Invalid chatId: ${String(chatId)}`);
  }
  return trimmed;
}

function hasOwnLink(
  links: Record<string, SessionLink>,
  chatId: string,
): boolean {
  return Object.prototype.hasOwnProperty.call(links, chatId);
}

function compareNewestFirst(
  a: { createdAt?: string; linkedAt?: string; id?: string; chatId?: string },
  b: { createdAt?: string; linkedAt?: string; id?: string; chatId?: string },
): number {
  const aDate = a.createdAt ?? a.linkedAt ?? "";
  const bDate = b.createdAt ?? b.linkedAt ?? "";
  const aTime = Date.parse(aDate);
  const bTime = Date.parse(bDate);
  if (!Number.isNaN(aTime) && !Number.isNaN(bTime) && aTime !== bTime) {
    return bTime - aTime;
  }
  if (aDate !== bDate) return bDate.localeCompare(aDate);
  return (a.id ?? a.chatId ?? "").localeCompare(b.id ?? b.chatId ?? "");
}

export class BridgeStore {
  readonly bridgeDir: string;
  private readonly now: () => Date;

  constructor(bridgeDir: string, options: BridgeStoreOptions = {}) {
    this.bridgeDir = path.resolve(bridgeDir);
    this.now = options.now ?? (() => new Date());
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private get requestsDir(): string {
    return path.join(this.bridgeDir, "requests");
  }

  private get sessionsMapPath(): string {
    return path.join(this.bridgeDir, "sessions-map.json");
  }

  private get snapshotPath(): string {
    return path.join(this.bridgeDir, "lh-snapshot.json");
  }

  private requestPath(requestId: string): string {
    assertValidRequestId(requestId);
    return path.join(this.requestsDir, `${requestId}.json`);
  }

  /* ----------------------------- Requests ------------------------------ */

  createRequest(input: CreateRequestInput): SessionRequest {
    const timestamp = this.nowIso();
    const id = input.id ?? `req_${randomUUID()}`;
    assertValidRequestId(id);
    const request = SessionRequestSchema.parse({
      ...input,
      id,
      createdAt: input.createdAt ?? timestamp,
      updatedAt: input.updatedAt ?? timestamp,
      status: input.status ?? "pending",
    });
    atomicWriteJson(
      this.requestPath(request.id),
      request,
      BRIDGE_WRITE_OPTIONS,
    );
    return request;
  }

  getRequest(requestId: string): SessionRequest | null {
    const filePath = this.requestPath(requestId);
    const raw = readJsonSafe<unknown>(filePath);
    if (raw === undefined) return null;
    const parsed = SessionRequestSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  listRequests(filter: RequestFilter = {}): SessionRequest[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.requestsDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const requests: SessionRequest[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const raw = readJsonSafe<unknown>(
        path.join(this.requestsDir, entry.name),
      );
      if (raw === undefined) continue;
      const parsed = SessionRequestSchema.safeParse(raw);
      if (!parsed.success) continue;
      const request = parsed.data;
      if (filter.status !== undefined && request.status !== filter.status) {
        continue;
      }
      if (
        filter.sourceType !== undefined &&
        request.sourceType !== filter.sourceType
      ) {
        continue;
      }
      if (filter.mode !== undefined && request.mode !== filter.mode) continue;
      if (
        filter.courseId !== undefined &&
        request.courseId !== filter.courseId
      ) {
        continue;
      }
      if (
        filter.topicId !== undefined &&
        request.topicId !== filter.topicId
      ) {
        continue;
      }
      if (
        filter.priority !== undefined &&
        request.priority !== filter.priority
      ) {
        continue;
      }
      requests.push(request);
    }
    return requests.sort(compareNewestFirst);
  }

  markStarted(requestId: string, chatId: string): SessionRequest {
    const trimmedChatId = assertValidChatId(chatId);
    const existing = this.getRequest(requestId);
    if (!existing) {
      throw new Error(`Session request not found: ${requestId}`);
    }
    const timestamp = this.nowIso();
    const updated = SessionRequestSchema.parse({
      ...existing,
      status: "started",
      chatId: trimmedChatId,
      startedAt: existing.startedAt ?? timestamp,
      updatedAt: timestamp,
    });
    atomicWriteJson(
      this.requestPath(updated.id),
      updated,
      BRIDGE_WRITE_OPTIONS,
    );
    return updated;
  }

  updateRequestStatus(
    requestId: string,
    status: SessionStatus,
  ): SessionRequest {
    const nextStatus = SessionStatusSchema.parse(status);
    const existing = this.getRequest(requestId);
    if (!existing) {
      throw new Error(`Session request not found: ${requestId}`);
    }
    const updated = SessionRequestSchema.parse({
      ...existing,
      status: nextStatus,
      updatedAt: this.nowIso(),
    });
    atomicWriteJson(
      this.requestPath(updated.id),
      updated,
      BRIDGE_WRITE_OPTIONS,
    );
    return updated;
  }

  /* --------------------------- Sessions map ---------------------------- */

  readSessionsMap(): SessionsMap {
    const raw = readJsonSafe<unknown>(this.sessionsMapPath);
    if (raw === undefined) {
      return SessionsMapSchema.parse({});
    }
    const parsed = SessionsMapSchema.safeParse(raw);
    return parsed.success ? parsed.data : SessionsMapSchema.parse({});
  }

  private writeSessionsMap(map: SessionsMap): void {
    atomicWriteJson(
      this.sessionsMapPath,
      SessionsMapSchema.parse(map),
      BRIDGE_WRITE_OPTIONS,
    );
  }

  upsertSessionLink(link: SessionLinkInput): SessionLink {
    const timestamp = this.nowIso();
    const parsed = SessionLinkSchema.parse({
      ...link,
      linkedAt: link.linkedAt ?? timestamp,
    });
    assertValidChatId(parsed.chatId);
    const map = this.readSessionsMap();
    const existing = hasOwnLink(map.links, parsed.chatId)
      ? map.links[parsed.chatId]
      : undefined;

    let merged: SessionLink;
    if (existing) {
      const definedParsed = Object.fromEntries(
        Object.entries(parsed).filter(([, value]) => value !== undefined),
      ) as Partial<SessionLink>;
      merged = SessionLinkSchema.parse({
        ...existing,
        ...definedParsed,
        linkedAt: existing.linkedAt,
        outcomes:
          parsed.outcomes.length > 0 ? parsed.outcomes : existing.outcomes,
        lastSyncedAt: parsed.lastSyncedAt ?? existing.lastSyncedAt,
      });
    } else {
      merged = parsed;
    }

    map.links[merged.chatId] = merged;
    this.writeSessionsMap(map);
    return merged;
  }

  getSessionByChatId(chatId: string): SessionLink | null {
    if (typeof chatId !== "string" || FORBIDDEN_KEYS.has(chatId)) return null;
    const links = this.readSessionsMap().links;
    return hasOwnLink(links, chatId) ? links[chatId] : null;
  }

  getSessionsForCourse(
    courseId: string,
    topicId?: string,
  ): SessionLink[] {
    return Object.values(this.readSessionsMap().links)
      .filter(
        (link) =>
          link.courseId === courseId &&
          (topicId === undefined || link.topicId === topicId),
      )
      .sort(compareNewestFirst);
  }

  recordOutcome(chatId: string, outcome: RecordOutcomeInput): SessionLink {
    const validChatId = assertValidChatId(chatId);
    const map = this.readSessionsMap();
    const existing = hasOwnLink(map.links, validChatId)
      ? map.links[validChatId]
      : undefined;
    if (!existing) {
      throw new Error(`No session link found for chat: ${validChatId}`);
    }
    const timestamp = this.nowIso();
    const parsedOutcome: SessionOutcome = SessionOutcomeSchema.parse({
      ...outcome,
      recordedAt: outcome.recordedAt ?? timestamp,
    });
    const updated = SessionLinkSchema.parse({
      ...existing,
      outcomes: [...existing.outcomes, parsedOutcome],
      lastSyncedAt: timestamp,
    });
    map.links[validChatId] = updated;
    this.writeSessionsMap(map);
    return updated;
  }

  /* --------------------------- LH snapshot ----------------------------- */

  writeSnapshot(snapshot: LhSnapshot): void {
    if (
      snapshot === null ||
      typeof snapshot !== "object" ||
      Array.isArray(snapshot)
    ) {
      throw new TypeError("LH snapshot must be a JSON object");
    }
    atomicWriteJson(this.snapshotPath, snapshot, BRIDGE_WRITE_OPTIONS);
  }

  readSnapshot(): LhSnapshot | null {
    const raw = readJsonSafe<unknown>(this.snapshotPath);
    if (
      raw === undefined ||
      raw === null ||
      typeof raw !== "object" ||
      Array.isArray(raw)
    ) {
      return null;
    }
    return raw as LhSnapshot;
  }
}
