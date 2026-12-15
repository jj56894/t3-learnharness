import { spawn, type SpawnOptions } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface LaunchResult {
  launched: boolean;
  note: string;
}

export interface LauncherOptions {
  /** Override for tests/embedding; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Override for tests/embedding; defaults to `child_process.spawn`. */
  spawnFn?: typeof spawn;
  /** Override for tests/embedding; defaults to `fs.existsSync`. */
  existsSync?: typeof fs.existsSync;
  /** Override for tests/embedding; defaults to `fs.statSync`. */
  statSync?: typeof fs.statSync;
  /** Override for tests/embedding; defaults to `fs.realpathSync.native ?? fs.realpathSync`. */
  realpathSync?: (target: string) => string;
}

const LINUX_APPIMAGE_PATTERN =
  /^learnharness(?:[-_.][0-9a-z._-]+)?\.appimage$/i;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Return true only when `targetPath` is an absolute path to a recognized
 * LearnHarness executable or app bundle for the given platform.
 */
export function isAllowedLearnHarnessTarget(
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (typeof targetPath !== "string") return false;
  const trimmed = targetPath.trim();
  if (trimmed.length === 0 || /[\0\r\n]/.test(trimmed)) return false;

  const isWin = platform === "win32";
  const isAbs = isWin
    ? path.win32.isAbsolute(trimmed)
    : path.posix.isAbsolute(trimmed);
  if (!isAbs) return false;

  let stripped = trimmed;
  if (isWin) {
    if (!/^[A-Za-z]:[\\/]+$/.test(stripped) && !/^[\\/]+$/.test(stripped)) {
      stripped = stripped.replace(/[\\/]+$/, "");
    }
  } else if (!/^\/+$/.test(stripped)) {
    stripped = stripped.replace(/\/+$/, "");
  }

  const base = (
    isWin ? path.win32.basename(stripped) : path.posix.basename(stripped)
  ).toLowerCase();
  if (base.length === 0) return false;

  if (platform === "win32") {
    return base === "learnharness.exe";
  }
  if (platform === "darwin") {
    return base === "learnharness.app" || base === "learnharness";
  }
  return base === "learnharness" || LINUX_APPIMAGE_PATTERN.test(base);
}

/**
 * Focus or launch the LearnHarness desktop app.
 *
 * This helper is deliberately best-effort: a missing executable, a failed
 * spawn, or an asynchronous child-process error must never crash the MCP
 * server or throw into a tool handler.
 */
export function focusOrLaunchLearnHarness(
  exePath: string,
  options: LauncherOptions = {},
): LaunchResult {
  const candidate = typeof exePath === "string" ? exePath.trim() : "";
  if (candidate.length === 0) {
    return {
      launched: false,
      note: "LearnHarness executable path is not configured.",
    };
  }

  const platform = options.platform ?? process.platform;
  const spawnFn = options.spawnFn ?? spawn;
  const existsSync = options.existsSync ?? fs.existsSync;
  const statSync = options.statSync ?? fs.statSync;
  const realpathSync =
    options.realpathSync ??
    ((target: string) =>
      (fs.realpathSync.native ?? fs.realpathSync)(target));

  if (!isAllowedLearnHarnessTarget(candidate, platform)) {
    return {
      launched: false,
      note: `Refusing to launch ${candidate}: target is not an allowed LearnHarness executable or app.`,
    };
  }

  let exists = false;
  try {
    exists = existsSync(candidate);
  } catch {
    exists = false;
  }
  if (!exists) {
    return {
      launched: false,
      note: `LearnHarness executable not found at ${candidate}.`,
    };
  }

  let resolvedTarget = candidate;
  try {
    resolvedTarget = realpathSync(candidate);
    if (!isAllowedLearnHarnessTarget(resolvedTarget, platform)) {
      return {
        launched: false,
        note: `Refusing to launch ${candidate}: resolved target (${resolvedTarget}) is not an allowed LearnHarness executable or app.`,
      };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      return {
        launched: false,
        note: `Failed to resolve LearnHarness executable at ${candidate}: ${errorMessage(error)}`,
      };
    }
    resolvedTarget = candidate;
  }

  let isDirectory = false;
  try {
    const stat = statSync(resolvedTarget);
    isDirectory =
      typeof (stat as { isDirectory?: unknown })?.isDirectory === "function" &&
      Boolean(stat.isDirectory());
  } catch {
    isDirectory = false;
  }

  let command = resolvedTarget;
  let args: string[] = [];
  let spawnOptions: SpawnOptions = {
    detached: true,
    stdio: "ignore",
  };

  if (platform === "darwin") {
    const isAppBundle =
      resolvedTarget.toLowerCase().endsWith(".app") || isDirectory;
    if (isAppBundle) {
      command = "open";
      args = ["-a", resolvedTarget];
    }
  } else if (platform === "win32") {
    if (isDirectory) {
      return {
        launched: false,
        note: `LearnHarness path is a directory, not an executable: ${candidate}.`,
      };
    }
    spawnOptions = {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    };
  } else {
    if (isDirectory) {
      return {
        launched: false,
        note: `LearnHarness path is a directory, not an executable: ${candidate}.`,
      };
    }
  }

  try {
    const child = spawnFn(command, args, spawnOptions);
    // An async spawn failure (for example ENOENT/EACCES/UNKNOWN) is emitted as
    // an 'error' event. Without a listener it would become an uncaught
    // exception and crash Node, so attach a no-op listener before unref().
    child.on("error", () => {
      // Best-effort launch; failures are non-fatal for the MCP server.
    });
    child.unref();
    return {
      launched: true,
      note: `Focused/launched LearnHarness at ${candidate}.`,
    };
  } catch (error) {
    return {
      launched: false,
      note: `Failed to launch LearnHarness at ${candidate}: ${errorMessage(error)}`,
    };
  }
}
