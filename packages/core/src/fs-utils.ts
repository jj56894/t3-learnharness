import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

export type FileContent = string | Uint8Array;
export type FileEncoding = "utf8" | "utf-8" | BufferEncoding;

export interface AtomicWriteOptions {
  encoding?: FileEncoding;
  mode?: number;
  dirMode?: number;
}

export interface AtomicWriteJsonOptions {
  spaces?: number;
  newline?: boolean;
  encoding?: FileEncoding;
  mode?: number;
  dirMode?: number;
}

export interface ReadSafeOptions {
  onParseError?: (error: unknown, filePath: string) => void;
}

const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const MAX_RENAME_ATTEMPTS = 5;
const BASE_RETRY_DELAY_MS = 15;
const MAX_RETRY_DELAY_MS = 100;

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function ensureDir(dirPath: string, mode?: number): void {
  fs.mkdirSync(
    dirPath,
    mode !== undefined ? { recursive: true, mode } : { recursive: true },
  );
}

/**
 * Write a file atomically by writing to a sibling temp file and renaming it
 * over the destination. Rename is retried briefly for transient sharing
 * violations (file watchers, antivirus, indexers) across platforms.
 */
export function atomicWriteFile(
  filePath: string,
  content: FileContent,
  options: AtomicWriteOptions = {},
): void {
  const absoluteTarget = path.resolve(filePath);
  const parentDir = path.dirname(absoluteTarget);
  ensureDir(parentDir, options.dirMode);

  const tempPath = path.join(
    parentDir,
    `${path.basename(absoluteTarget)}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`,
  );

  let renamed = false;
  try {
    if (typeof content === "string") {
      fs.writeFileSync(tempPath, content, {
        encoding: (options.encoding ?? "utf8") as BufferEncoding,
        flag: "wx",
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
      });
    } else {
      fs.writeFileSync(tempPath, content, {
        flag: "wx",
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
      });
    }

    if (options.mode !== undefined && process.platform !== "win32") {
      try {
        fs.chmodSync(tempPath, options.mode);
      } catch {
        // Best-effort POSIX permission tightening before atomic rename.
      }
    }

    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_RENAME_ATTEMPTS; attempt += 1) {
      try {
        fs.renameSync(tempPath, absoluteTarget);
        renamed = true;
        return;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        const isRetryable = typeof code === "string" && RETRYABLE_RENAME_CODES.has(code);
        if (!isRetryable || attempt === MAX_RENAME_ATTEMPTS - 1) {
          break;
        }
        const delay = Math.min(
          MAX_RETRY_DELAY_MS,
          BASE_RETRY_DELAY_MS * 2 ** attempt,
        );
        sleepSync(delay);
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`Failed to atomically write ${absoluteTarget}`);
  } finally {
    if (!renamed) {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch {
        // Best-effort cleanup of the orphaned sibling temp file.
      }
    }
  }
}

export function atomicWriteJson(
  filePath: string,
  value: unknown,
  options: AtomicWriteJsonOptions = {},
): void {
  const serialized = JSON.stringify(value, null, options.spaces ?? 2);
  if (serialized === undefined) {
    throw new TypeError(`Cannot serialize value for ${filePath} as JSON`);
  }
  const suffix = options.newline === false ? "" : "\n";
  atomicWriteFile(filePath, `${serialized}${suffix}`, {
    encoding: options.encoding,
    mode: options.mode,
    dirMode: options.dirMode,
  });
}

export function readJsonSafe<T>(filePath: string): T | undefined;
export function readJsonSafe<T>(
  filePath: string,
  fallback: T,
  options?: ReadSafeOptions,
): T;
export function readJsonSafe<T>(
  filePath: string,
  fallback?: T,
  options?: ReadSafeOptions,
): T | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      options?.onParseError?.(error, filePath);
    }
    return fallback;
  }
}

export function atomicWriteYaml(filePath: string, value: unknown): void {
  const serialized = stringifyYaml(value);
  atomicWriteFile(
    filePath,
    serialized.endsWith("\n") ? serialized : `${serialized}\n`,
  );
}

export function readYamlSafe<T>(filePath: string): T | undefined;
export function readYamlSafe<T>(
  filePath: string,
  fallback: T,
  options?: ReadSafeOptions,
): T;
export function readYamlSafe<T>(
  filePath: string,
  fallback?: T,
  options?: ReadSafeOptions,
): T | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = parseYaml(raw) as T | null | undefined;
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      options?.onParseError?.(error, filePath);
    }
    return fallback;
  }
}

/**
 * Normalize a path for comparison: resolve it, use forward slashes, strip
 * trailing separators (except filesystem roots), and lowercase Windows drive
 * letters.
 */
export function normalizePathForCompare(inputPath: string): string {
  const resolved = /^[A-Za-z]:[\\/]/.test(inputPath)
    ? path.win32.resolve(inputPath)
    : inputPath.startsWith("/") && !inputPath.startsWith("//")
      ? path.posix.resolve(inputPath)
      : path.resolve(inputPath);
  let normalized = resolved.replace(/\\/g, "/");

  if (normalized.length > 1) {
    const isDriveRoot = /^[A-Za-z]:\/$/.test(normalized);
    if (!isDriveRoot) {
      normalized = normalized.replace(/\/+$/, "");
    }
    if (normalized === "") normalized = "/";
  }

  if (/^[A-Za-z]:/.test(normalized)) {
    normalized = normalized[0].toLowerCase() + normalized.slice(1);
  }
  return normalized;
}

/**
 * Resolve the real path of a file or directory, tolerating paths that do not
 * exist yet by resolving their nearest existing ancestor and re-appending the
 * missing tail.
 */
export function resolveRealPath(inputPath: string): string {
  const absolute = path.resolve(inputPath);
  const missingSegments: string[] = [];
  let current = absolute;

  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return missingSegments.length > 0
        ? path.join(real, ...missingSegments.reverse())
        : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return absolute;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return absolute;
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

function comparisonKey(normalizedPath: string): string {
  const isCaseInsensitive =
    process.platform === "win32" ||
    /^[a-z]:\//i.test(normalizedPath) ||
    normalizedPath.startsWith("//");
  return isCaseInsensitive ? normalizedPath.toLowerCase() : normalizedPath;
}

/**
 * Check whether a candidate path is contained in one of the allowed roots.
 * Both sides are resolved through real paths (including the nearest existing
 * ancestor for not-yet-existing paths), so `..` and symlink/junction escapes
 * are rejected.
 */
export function isPathInside(
  candidatePath: string,
  allowedRoots: string | string[],
): boolean {
  const roots = Array.isArray(allowedRoots) ? allowedRoots : [allowedRoots];
  if (roots.length === 0) return false;

  let candidateKey: string;
  try {
    candidateKey = comparisonKey(
      normalizePathForCompare(resolveRealPath(candidatePath)),
    );
  } catch {
    return false;
  }

  for (const root of roots) {
    if (typeof root !== "string" || root.length === 0) continue;
    try {
      const rootKey = comparisonKey(
        normalizePathForCompare(resolveRealPath(root)),
      );
      if (candidateKey === rootKey) return true;
      const prefix = rootKey.endsWith("/") ? rootKey : `${rootKey}/`;
      if (candidateKey.startsWith(prefix)) return true;
    } catch {
      // Ignore malformed/unresolvable roots and try the rest.
    }
  }
  return false;
}

function splitPathSegments(filePath: string): string[] {
  return filePath
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".");
}

const SENSITIVE_BASENAMES = new Set([
  "auth.json",
  "chatgpt-credentials.json",
  ".env",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "token.json",
  "tokens.json",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
  "secrets.toml",
  "secrets.env",
  ".secrets",
  ".htpasswd",
]);

const SENSITIVE_DIR_SEGMENTS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
]);

function isLexicalFilesystemRoot(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return false;

  const slashed = trimmed.replace(/\\/g, "/");
  if (/^\/+$/.test(slashed)) return true;
  if (/^[A-Za-z]:[\\/]*$/.test(trimmed)) return true;
  if (/^\/\/[^/]+(?:\/[^/]+)?\/*$/.test(slashed)) return true;

  if (/^[A-Za-z]:[\\/]/.test(trimmed) || /^[\\/]{2}/.test(trimmed)) {
    const resolvedWin = path.win32.resolve(trimmed);
    if (path.win32.dirname(resolvedWin) === resolvedWin) return true;
  } else if (trimmed.startsWith("/")) {
    const resolvedPosix = path.posix.resolve(trimmed);
    if (path.posix.dirname(resolvedPosix) === resolvedPosix) return true;
  } else {
    const resolvedNative = path.resolve(trimmed);
    if (path.dirname(resolvedNative) === resolvedNative) return true;
  }

  const normalized = normalizePathForCompare(trimmed);
  if (normalized === "/" || /^[a-z]:\/$/i.test(normalized)) return true;
  return false;
}

/**
 * Return true when a path is a filesystem root (such as `/`, `C:\`, `C:/`,
 * or a UNC share root) either lexically or after resolving symlinks.
 */
export function isFilesystemRoot(dirPath: string): boolean {
  if (typeof dirPath !== "string") return false;
  const trimmed = dirPath.trim();
  if (trimmed.length === 0) return false;
  if (isLexicalFilesystemRoot(trimmed)) return true;

  // Skip realpath probing for UNC network paths to avoid blocking network I/O;
  // UNC share roots are already caught by the lexical check above.
  if (/^(?:\\\\|\/\/)/.test(trimmed)) return false;

  // Resolve symlinks on the host OS to catch links pointing at a root.
  try {
    const real = resolveRealPath(trimmed);
    if (path.dirname(real) === real) return true;
    const normalizedReal = normalizePathForCompare(real);
    if (normalizedReal === "/" || /^[a-z]:\/$/i.test(normalizedReal)) {
      return true;
    }
  } catch {
    // Ignore resolution errors; lexical check above already ran.
  }
  return false;
}

/**
 * Detect files that may contain credentials/secrets. Matches by filename and
 * by path segment so nested credential stores are also blocked.
 */
export function isSensitiveSecretFile(filePath: string): boolean {
  const segments = splitPathSegments(filePath);
  if (segments.length === 0) return false;

  const lowered = segments.map((segment) => segment.toLowerCase());
  const base = lowered[lowered.length - 1];

  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (base.startsWith(".env.")) return true;
  if (base.includes("credential")) return true;
  if (/\.(?:pem|key|p12|pfx|jks|keystore|tfvars)$/.test(base)) return true;
  if (/^id_(?:rsa|ed25519|ecdsa|dsa)/.test(base)) return true;
  if (/^service[-_]?account.*\.json$/i.test(base)) return true;
  if (lowered.some((segment) => segment.includes("credential"))) return true;
  if (lowered.some((segment) => SENSITIVE_DIR_SEGMENTS.has(segment))) return true;
  return false;
}

const SKIPPED_INDEX_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
]);

export function shouldSkipIndexDir(dirPathOrName: string): boolean {
  return splitPathSegments(dirPathOrName).some((segment) =>
    SKIPPED_INDEX_DIRS.has(segment.toLowerCase()),
  );
}

/**
 * Combined guard for indexing/ingesting arbitrary files: secrets plus VCS and
 * dependency directories that must never be indexed.
 */
export function isSecretFile(filePath: string): boolean {
  if (isSensitiveSecretFile(filePath)) return true;
  return splitPathSegments(filePath).some((segment) => {
    const lowered = segment.toLowerCase();
    return lowered === ".git" || lowered === "node_modules";
  });
}
