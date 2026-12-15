import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteJson, readJsonSafe } from "./fs-utils.js";

export interface LearnHarnessConfig {
  vaultDir: string;
  bridgeDir: string;
  learnHarnessDataDir: string;
  learnHarnessExePath: string;
  terminologyLanguage: string;
  defaultExplanationLanguage: string;
}

export type ConfigOverrides = Partial<LearnHarnessConfig>;
export type UserConfigFile = Partial<LearnHarnessConfig>;

export interface ResolveConfigOptions {
  env?: NodeJS.ProcessEnv;
  /** Override for tests/embedding; defaults to this module's URL. */
  moduleUrl?: string;
  /** Override for tests/embedding; defaults to `process.cwd()`. */
  cwd?: string;
  /** Explicit config-file path; takes precedence over `T3_LH_CONFIG`. */
  configFilePath?: string;
  /** Override for tests/embedding; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Override for tests/embedding; defaults to `os.homedir()`. */
  homedir?: string;
}

const CONFIG_FILE_NAME = "config.json";
const USER_CONFIG_KEYS: Array<keyof LearnHarnessConfig> = [
  "vaultDir",
  "bridgeDir",
  "learnHarnessDataDir",
  "learnHarnessExePath",
  "terminologyLanguage",
  "defaultExplanationLanguage",
];

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function pathApiFor(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

/**
 * Platform-appropriate per-user application data directory.
 *
 * - Windows: `%APPDATA%` or `~/AppData/Roaming`
 * - macOS: `~/Library/Application Support`
 * - Linux/other POSIX: `$XDG_CONFIG_HOME` or `~/.config`
 */
function defaultAppDataDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homedir: string,
): string {
  if (platform === "win32") {
    return (
      nonEmpty(env.APPDATA) ??
      path.win32.join(homedir, "AppData", "Roaming")
    );
  }
  if (platform === "darwin") {
    return path.posix.join(homedir, "Library", "Application Support");
  }
  return (
    nonEmpty(env.XDG_CONFIG_HOME) ??
    path.posix.join(homedir, ".config")
  );
}

/**
 * Windows per-user local application data directory.
 */
function defaultLocalAppDataDir(
  env: NodeJS.ProcessEnv,
  homedir: string,
): string {
  return (
    nonEmpty(env.LOCALAPPDATA) ??
    path.win32.join(homedir, "AppData", "Local")
  );
}

/**
 * Resolve the default user configuration file path for the target platform.
 */
export function getDefaultConfigFilePath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homedir: string = os.homedir(),
): string {
  const pathApi = pathApiFor(platform);
  return pathApi.join(
    defaultAppDataDir(env, platform, homedir),
    "t3-learnharness",
    CONFIG_FILE_NAME,
  );
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function findAncestorVaultDir(startDir: string): string | null {
  let current = path.resolve(startDir);
  for (;;) {
    if (
      isDirectory(path.join(current, "vault")) ||
      isDirectory(path.join(current, "packages", "core"))
    ) {
      return path.join(current, "vault");
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function getDefaultVaultDir(
  options: ResolveConfigOptions,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homedir: string,
): string {
  // Ancestor probing relies on the host filesystem and host path semantics, so
  // only run it when resolving for the host platform.
  if (platform === process.platform) {
    const startDirs: string[] = [];

    const moduleUrl = options.moduleUrl ?? import.meta.url;
    try {
      startDirs.push(path.dirname(fileURLToPath(moduleUrl)));
    } catch {
      // Ignore an invalid custom module URL and try the remaining candidates.
    }
    startDirs.push(path.resolve(options.cwd ?? process.cwd()));

    for (const startDir of startDirs) {
      const found = findAncestorVaultDir(startDir);
      if (found) return found;
    }
  }

  const pathApi = pathApiFor(platform);
  return pathApi.join(
    defaultAppDataDir(env, platform, homedir),
    "t3-learnharness",
    "vault",
  );
}

function getDefaultBridgeDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homedir: string,
): string {
  const pathApi = pathApiFor(platform);
  return pathApi.join(
    defaultAppDataDir(env, platform, homedir),
    "t3-learnharness",
    "bridge",
  );
}

function getDefaultLearnHarnessDataDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homedir: string,
): string {
  const pathApi = pathApiFor(platform);
  return pathApi.join(
    defaultAppDataDir(env, platform, homedir),
    "LearnHarness",
    "data",
  );
}

function getDefaultLearnHarnessExePath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homedir: string,
): string {
  if (platform === "win32") {
    return path.win32.join(
      defaultLocalAppDataDir(env, homedir),
      "Programs",
      "learnharness",
      "LearnHarness.exe",
    );
  }

  if (platform === "darwin") {
    const systemAppPath = "/Applications/LearnHarness.app";
    const userAppPath = path.posix.join(
      homedir,
      "Applications",
      "LearnHarness.app",
    );
    if (platform === process.platform) {
      try {
        if (fs.existsSync(systemAppPath)) return systemAppPath;
        if (fs.existsSync(userAppPath)) return userAppPath;
      } catch {
        // Fall through to the default macOS application path.
      }
    }
    return systemAppPath;
  }

  const candidates = [
    "/opt/LearnHarness/learnharness",
    "/usr/bin/learnharness",
    "/usr/local/bin/learnharness",
    path.posix.join(homedir, ".local", "bin", "learnharness"),
  ];
  if (platform === process.platform) {
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        // Ignore unreadable candidates and keep probing.
      }
    }
  }
  return "/opt/LearnHarness/learnharness";
}

function readUserConfigFile(configFilePath: string): UserConfigFile {
  const raw = readJsonSafe<unknown>(configFilePath);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Record<string, unknown>;
  const result: UserConfigFile = {};
  for (const key of USER_CONFIG_KEYS) {
    const value = nonEmpty(record[key]);
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function readUserConfigRecord(configFilePath: string): Record<string, unknown> {
  const raw = readJsonSafe<unknown>(configFilePath);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  return raw as Record<string, unknown>;
}

/**
 * Resolve the effective configuration.
 *
 * Priority (highest to lowest):
 * 1. explicit `overrides`
 * 2. `T3_LH_*` environment variables
 * 3. JSON config file (`T3_LH_CONFIG` or the platform default user config
 *    file, e.g. `%APPDATA%/t3-learnharness/config.json` on Windows,
 *    `~/Library/Application Support/t3-learnharness/config.json` on macOS, and
 *    `$XDG_CONFIG_HOME/t3-learnharness/config.json` on Linux)
 * 4. `LH_DATA_DIR` as a `learnHarnessDataDir` fallback (LearnHarness sets it
 *    at runtime to its active data directory)
 * 5. platform-specific built-in defaults
 */
export function resolveConfig(
  overrides: ConfigOverrides = {},
  options: ResolveConfigOptions = {},
): LearnHarnessConfig {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? os.homedir();
  const configFilePath =
    options.configFilePath ??
    nonEmpty(env.T3_LH_CONFIG) ??
    getDefaultConfigFilePath(env, platform, homedir);
  const fileConfig = readUserConfigFile(configFilePath);

  const pick = (
    overrideValue: string | undefined,
    envValue: string | undefined,
    fileValue: string | undefined,
    fallback: () => string,
  ): string =>
    nonEmpty(overrideValue) ??
    nonEmpty(envValue) ??
    nonEmpty(fileValue) ??
    fallback();

  return {
    vaultDir: pick(
      overrides.vaultDir,
      env.T3_LH_VAULT_DIR,
      fileConfig.vaultDir,
      () => getDefaultVaultDir(options, env, platform, homedir),
    ),
    bridgeDir: pick(
      overrides.bridgeDir,
      env.T3_LH_BRIDGE_DIR,
      fileConfig.bridgeDir,
      () => getDefaultBridgeDir(env, platform, homedir),
    ),
    learnHarnessDataDir:
      nonEmpty(overrides.learnHarnessDataDir) ??
      nonEmpty(env.T3_LH_DATA_DIR) ??
      nonEmpty(fileConfig.learnHarnessDataDir) ??
      nonEmpty(env.LH_DATA_DIR) ??
      getDefaultLearnHarnessDataDir(env, platform, homedir),
    learnHarnessExePath: pick(
      overrides.learnHarnessExePath,
      env.T3_LH_EXE_PATH,
      fileConfig.learnHarnessExePath,
      () => getDefaultLearnHarnessExePath(env, platform, homedir),
    ),
    terminologyLanguage:
      nonEmpty(overrides.terminologyLanguage) ??
      nonEmpty(fileConfig.terminologyLanguage) ??
      "en",
    defaultExplanationLanguage:
      nonEmpty(overrides.defaultExplanationLanguage) ??
      nonEmpty(fileConfig.defaultExplanationLanguage) ??
      "auto",
  };
}

/**
 * Merge a patch into the user config file, preserving unknown fields already
 * present on disk. Returns the merged object that was written.
 */
export function saveUserConfig(
  patch: UserConfigFile,
  configPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homedir: string = os.homedir(),
): UserConfigFile {
  const targetPath =
    configPath ??
    nonEmpty(env.T3_LH_CONFIG) ??
    getDefaultConfigFilePath(env, platform, homedir);
  const existing = readUserConfigRecord(targetPath);
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    merged[key] = value;
  }

  for (const key of USER_CONFIG_KEYS) {
    const value = patch[key];
    if (value !== undefined) {
      merged[key] = value;
    }
  }

  atomicWriteJson(targetPath, merged, { mode: 0o600, dirMode: 0o700 });
  return merged as UserConfigFile;
}
