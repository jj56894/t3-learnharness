import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  getDefaultConfigFilePath,
  resolveConfig,
  saveUserConfig,
} from "../src/config.js";
import { createTempDir, writeFile } from "./test-helpers.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(testDir, "../..");
const repoRoot = path.resolve(packageRoot, "../..");

function fakeModuleUrl(dir: string): string {
  return pathToFileURL(path.join(dir, "module", "config.js")).href;
}

test("resolveConfig finds the repository vault by default on the host platform", (t) => {
  const dir = createTempDir(t, "t3lh-config-repo");
  const config = resolveConfig(
    {},
    {
      env: { T3_LH_CONFIG: path.join(dir, "missing-config.json") },
      platform: process.platform,
      homedir: path.join(dir, "home"),
    },
  );

  assert.equal(config.vaultDir, path.join(repoRoot, "vault"));
  assert.equal(config.terminologyLanguage, "en");
  assert.equal(config.defaultExplanationLanguage, "auto");
});

test("resolveConfig uses Windows defaults and APPDATA/LOCALAPPDATA paths", (t) => {
  const dir = createTempDir(t, "t3lh-config-win32");
  const moduleUrl = fakeModuleUrl(dir);
  const homedir = "C:\\profiles\\tester";
  const appData = "C:\\profiles\\tester\\AppData\\Roaming";
  const localAppData = "C:\\profiles\\tester\\AppData\\Local";
  const env: NodeJS.ProcessEnv = {
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    T3_LH_CONFIG: path.join(dir, "missing-config.json"),
  };

  const config = resolveConfig(
    {},
    { env, platform: "win32", homedir, cwd: dir, moduleUrl },
  );

  assert.equal(config.vaultDir, path.win32.join(appData, "t3-learnharness", "vault"));
  assert.equal(config.bridgeDir, path.win32.join(appData, "t3-learnharness", "bridge"));
  assert.equal(
    config.learnHarnessDataDir,
    path.win32.join(appData, "LearnHarness", "data"),
  );
  assert.equal(
    config.learnHarnessExePath,
    path.win32.join(localAppData, "Programs", "learnharness", "LearnHarness.exe"),
  );
  assert.equal(
    getDefaultConfigFilePath(env, "win32", homedir),
    path.win32.join(appData, "t3-learnharness", "config.json"),
  );

  // Without APPDATA/LOCALAPPDATA, Windows falls back to the homedir profile.
  const fallbackEnv: NodeJS.ProcessEnv = {
    T3_LH_CONFIG: path.join(dir, "missing-fallback-config.json"),
  };
  const fallback = resolveConfig(
    {},
    { env: fallbackEnv, platform: "win32", homedir, cwd: dir, moduleUrl },
  );
  assert.equal(
    fallback.vaultDir,
    "C:\\profiles\\tester\\AppData\\Roaming\\t3-learnharness\\vault",
  );
  assert.equal(
    fallback.bridgeDir,
    "C:\\profiles\\tester\\AppData\\Roaming\\t3-learnharness\\bridge",
  );
  assert.equal(
    fallback.learnHarnessDataDir,
    "C:\\profiles\\tester\\AppData\\Roaming\\LearnHarness\\data",
  );
  assert.equal(
    fallback.learnHarnessExePath,
    "C:\\profiles\\tester\\AppData\\Local\\Programs\\learnharness\\LearnHarness.exe",
  );
  assert.equal(
    getDefaultConfigFilePath(fallbackEnv, "win32", homedir),
    "C:\\profiles\\tester\\AppData\\Roaming\\t3-learnharness\\config.json",
  );
});

test("resolveConfig uses macOS Application Support defaults", (t) => {
  const dir = createTempDir(t, "t3lh-config-darwin");
  const moduleUrl = fakeModuleUrl(dir);
  const homedir = "/Volumes/Data/tester";
  const env: NodeJS.ProcessEnv = {
    T3_LH_CONFIG: path.join(dir, "missing-config.json"),
  };
  const config = resolveConfig(
    {},
    { env, platform: "darwin", homedir, cwd: dir, moduleUrl },
  );
  const appData = "/Volumes/Data/tester/Library/Application Support";

  assert.equal(config.vaultDir, `${appData}/t3-learnharness/vault`);
  assert.equal(config.bridgeDir, `${appData}/t3-learnharness/bridge`);
  assert.equal(config.learnHarnessDataDir, `${appData}/LearnHarness/data`);
  assert.equal(
    getDefaultConfigFilePath(env, "darwin", homedir),
    `${appData}/t3-learnharness/config.json`,
  );
  assert.ok(config.learnHarnessExePath.endsWith("LearnHarness.app"));
});

test("resolveConfig uses Linux XDG defaults and custom XDG_CONFIG_HOME", (t) => {
  const dir = createTempDir(t, "t3lh-config-linux");
  const moduleUrl = fakeModuleUrl(dir);
  const homedir = "/virtual/tester";
  const env: NodeJS.ProcessEnv = {
    T3_LH_CONFIG: path.join(dir, "missing-config.json"),
  };
  const config = resolveConfig(
    {},
    { env, platform: "linux", homedir, cwd: dir, moduleUrl },
  );

  assert.equal(config.vaultDir, "/virtual/tester/.config/t3-learnharness/vault");
  assert.equal(config.bridgeDir, "/virtual/tester/.config/t3-learnharness/bridge");
  assert.equal(config.learnHarnessDataDir, "/virtual/tester/.config/LearnHarness/data");
  assert.ok(config.learnHarnessExePath.endsWith("/learnharness"));
  if (process.platform !== "linux") {
    assert.equal(config.learnHarnessExePath, "/opt/LearnHarness/learnharness");
  }
  assert.equal(
    getDefaultConfigFilePath(env, "linux", homedir),
    "/virtual/tester/.config/t3-learnharness/config.json",
  );

  const xdgEnv: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: "/custom/config",
    T3_LH_CONFIG: path.join(dir, "missing-xdg-config.json"),
  };
  const xdgConfig = resolveConfig(
    {},
    { env: xdgEnv, platform: "linux", homedir, cwd: dir, moduleUrl },
  );
  assert.equal(xdgConfig.vaultDir, "/custom/config/t3-learnharness/vault");
  assert.equal(xdgConfig.bridgeDir, "/custom/config/t3-learnharness/bridge");
  assert.equal(xdgConfig.learnHarnessDataDir, "/custom/config/LearnHarness/data");
  assert.equal(
    getDefaultConfigFilePath(xdgEnv, "linux", homedir),
    "/custom/config/t3-learnharness/config.json",
  );
});

test("resolveConfig follows override > env > config file > defaults priority", (t) => {
  const dir = createTempDir(t, "t3lh-config-priority");
  const configFile = path.join(dir, "custom-config.json");
  const appData = path.join(dir, "appdata");
  writeFile(
    configFile,
    JSON.stringify({
      vaultDir: "file-vault",
      bridgeDir: "file-bridge",
      learnHarnessDataDir: "file-data",
      learnHarnessExePath: "file-learnharness",
      terminologyLanguage: "hr",
      defaultExplanationLanguage: "de",
    }),
  );

  const envWithAll: NodeJS.ProcessEnv = {
    APPDATA: appData,
    T3_LH_CONFIG: configFile,
    T3_LH_VAULT_DIR: "env-vault",
    T3_LH_BRIDGE_DIR: "env-bridge",
    T3_LH_DATA_DIR: "env-data",
    T3_LH_EXE_PATH: "env-learnharness",
  };

  const withOverrides = resolveConfig(
    { vaultDir: "override-vault" },
    { env: envWithAll, platform: "win32", homedir: path.join(dir, "home") },
  );
  assert.equal(withOverrides.vaultDir, "override-vault");
  assert.equal(withOverrides.bridgeDir, "env-bridge");
  assert.equal(withOverrides.learnHarnessDataDir, "env-data");
  assert.equal(withOverrides.learnHarnessExePath, "env-learnharness");
  assert.equal(withOverrides.terminologyLanguage, "hr");
  assert.equal(withOverrides.defaultExplanationLanguage, "de");

  const fileValues = resolveConfig(
    {},
    {
      env: {
        APPDATA: appData,
        T3_LH_CONFIG: configFile,
      },
      platform: "win32",
      homedir: path.join(dir, "home"),
    },
  );
  assert.equal(fileValues.vaultDir, "file-vault");
  assert.equal(fileValues.bridgeDir, "file-bridge");
  assert.equal(fileValues.learnHarnessDataDir, "file-data");
  assert.equal(fileValues.learnHarnessExePath, "file-learnharness");
});

test("resolveConfig uses LH_DATA_DIR as a learnHarnessDataDir fallback", (t) => {
  const dir = createTempDir(t, "t3lh-config-lh-data");
  const moduleUrl = fakeModuleUrl(dir);
  const baseOptions = {
    platform: "linux" as const,
    homedir: "/virtual/tester",
    cwd: dir,
    moduleUrl,
  };
  const lhDataDir = path.join(dir, "lh-runtime-data");

  const fromLhDir = resolveConfig(
    {},
    {
      ...baseOptions,
      env: {
        LH_DATA_DIR: lhDataDir,
        T3_LH_CONFIG: path.join(dir, "missing.json"),
      },
    },
  );
  assert.equal(fromLhDir.learnHarnessDataDir, lhDataDir);

  const configFile = path.join(dir, "config.json");
  const fileDataDir = path.join(dir, "file-data");
  writeFile(configFile, JSON.stringify({ learnHarnessDataDir: fileDataDir }));

  const fileBeatsLhDir = resolveConfig(
    {},
    {
      ...baseOptions,
      env: { LH_DATA_DIR: lhDataDir, T3_LH_CONFIG: configFile },
    },
  );
  assert.equal(fileBeatsLhDir.learnHarnessDataDir, fileDataDir);

  const t3DataDir = path.join(dir, "t3-data");
  const t3BeatsFileAndLhDir = resolveConfig(
    {},
    {
      ...baseOptions,
      env: {
        T3_LH_DATA_DIR: t3DataDir,
        LH_DATA_DIR: lhDataDir,
        T3_LH_CONFIG: configFile,
      },
    },
  );
  assert.equal(t3BeatsFileAndLhDir.learnHarnessDataDir, t3DataDir);

  const overrideDataDir = path.join(dir, "override-data");
  const overrideWins = resolveConfig(
    { learnHarnessDataDir: overrideDataDir },
    {
      ...baseOptions,
      env: {
        T3_LH_DATA_DIR: t3DataDir,
        LH_DATA_DIR: lhDataDir,
        T3_LH_CONFIG: configFile,
      },
    },
  );
  assert.equal(overrideWins.learnHarnessDataDir, overrideDataDir);

  const osDefault = resolveConfig(
    {},
    {
      ...baseOptions,
      env: { T3_LH_CONFIG: path.join(dir, "missing-no-lh.json") },
    },
  );
  assert.equal(
    osDefault.learnHarnessDataDir,
    "/virtual/tester/.config/LearnHarness/data",
  );
});

test("resolveConfig reads the default user config file and ignores corrupt JSON", (t) => {
  const dir = createTempDir(t, "t3lh-config-default");
  const platform = process.platform;
  const homedir = path.join(dir, "home");
  const env: NodeJS.ProcessEnv = {};
  if (platform === "win32") {
    env.APPDATA = path.join(dir, "appdata");
  } else if (platform === "linux") {
    env.XDG_CONFIG_HOME = path.join(dir, "xdg-config");
  }
  const defaultPath = getDefaultConfigFilePath(env, platform, homedir);
  const moduleUrl = fakeModuleUrl(dir);
  writeFile(
    defaultPath,
    JSON.stringify({ vaultDir: "from-default-path", bridgeDir: "b" }),
  );
  const config = resolveConfig(
    {},
    { env, platform, homedir, cwd: dir, moduleUrl },
  );
  assert.equal(config.vaultDir, "from-default-path");
  assert.equal(config.bridgeDir, "b");

  writeFile(defaultPath, "{ not valid json");
  const fallbackConfig = resolveConfig(
    {},
    { env, platform, homedir, cwd: dir, moduleUrl },
  );
  assert.equal(
    fallbackConfig.vaultDir,
    path.join(path.dirname(defaultPath), "vault"),
  );
  assert.equal(
    fallbackConfig.bridgeDir,
    path.join(path.dirname(defaultPath), "bridge"),
  );
});

test("saveUserConfig merges, preserves unknown keys, and honors default path", (t) => {
  const dir = createTempDir(t, "t3lh-config-save");
  const configFile = path.join(dir, "config.json");
  writeFile(
    configFile,
    JSON.stringify({ vaultDir: "old-vault", customKey: "keep-me" }),
  );

  const saved = saveUserConfig(
    { vaultDir: "new-vault", bridgeDir: "new-bridge" },
    configFile,
  );
  assert.equal(saved.vaultDir, "new-vault");
  assert.equal(saved.bridgeDir, "new-bridge");

  const onDisk = JSON.parse(fs.readFileSync(configFile, "utf8")) as Record<
    string,
    unknown
  >;
  assert.deepEqual(onDisk, {
    vaultDir: "new-vault",
    customKey: "keep-me",
    bridgeDir: "new-bridge",
  });

  const platform = process.platform;
  const homedir = path.join(dir, "home");
  const env: NodeJS.ProcessEnv = {};
  if (platform === "win32") {
    env.APPDATA = path.join(dir, "appdata");
  } else if (platform === "linux") {
    env.XDG_CONFIG_HOME = path.join(dir, "xdg-config");
  }
  const defaultFile = getDefaultConfigFilePath(env, platform, homedir);
  saveUserConfig(
    { learnHarnessDataDir: "data-path" },
    undefined,
    env,
    platform,
    homedir,
  );
  assert.equal(fs.existsSync(defaultFile), true);
  const defaultSaved = JSON.parse(
    fs.readFileSync(defaultFile, "utf8"),
  ) as Record<string, unknown>;
  assert.equal(defaultSaved.learnHarnessDataDir, "data-path");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(defaultFile).mode & 0o777, 0o600);
  }
});

test("saveUserConfig strips prototype-polluting keys from existing config", (t) => {
  const dir = createTempDir(t, "t3lh-config-proto");
  const configFile = path.join(dir, "config.json");
  writeFile(
    configFile,
    '{"__proto__":{"polluted":true},"constructor":{"bad":1},"vaultDir":"v1"}',
  );
  saveUserConfig({ bridgeDir: "b1" }, configFile);
  const rawText = fs.readFileSync(configFile, "utf8");
  assert.equal(rawText.includes("__proto__"), false);
  assert.equal(rawText.includes("constructor"), false);
  assert.deepEqual(JSON.parse(rawText), { vaultDir: "v1", bridgeDir: "b1" });
});
