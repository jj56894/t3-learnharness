import assert from "node:assert/strict";
import type { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import {
  focusOrLaunchLearnHarness,
  isAllowedLearnHarnessTarget,
  type LauncherOptions,
} from "../src/launcher.js";
import { createTempDir, writeFile } from "./test-helpers.js";

interface SpawnCall {
  command: string;
  args: readonly string[];
  options: Record<string, unknown>;
}

function makeSpawnMock(): {
  calls: SpawnCall[];
  spawnFn: typeof spawn;
} {
  const calls: SpawnCall[] = [];
  const spawnFn = ((
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => {
    calls.push({ command, args, options });
    return {
      on() {},
      unref() {},
    };
  }) as unknown as typeof spawn;
  return { calls, spawnFn };
}

function fakeOptions(
  platform: NodeJS.Platform,
  isDirectory: boolean,
  spawnFn: typeof spawn,
  extra: Partial<LauncherOptions> = {},
): LauncherOptions {
  return {
    platform,
    spawnFn,
    existsSync: (() => true) as unknown as typeof fs.existsSync,
    statSync: (() =>
      ({ isDirectory: () => isDirectory })) as unknown as typeof fs.statSync,
    ...extra,
  };
}

test("isAllowedLearnHarnessTarget accepts only recognized LearnHarness paths per platform", () => {
  // Windows
  assert.equal(
    isAllowedLearnHarnessTarget("C:\\Apps\\LearnHarness.exe", "win32"),
    true,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("C:/Apps/learnharness.exe", "win32"),
    true,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("LearnHarness.exe", "win32"),
    false,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("C:\\Windows\\System32\\cmd.exe", "win32"),
    false,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("C:\\Apps\\learnharness", "win32"),
    false,
  );

  // macOS
  assert.equal(
    isAllowedLearnHarnessTarget("/Applications/LearnHarness.app", "darwin"),
    true,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("/Applications/LearnHarness.app/", "darwin"),
    true,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("/usr/local/bin/learnharness", "darwin"),
    true,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("LearnHarness.app", "darwin"),
    false,
  );
  assert.equal(isAllowedLearnHarnessTarget("/bin/sh", "darwin"), false);

  // Linux / POSIX
  assert.equal(
    isAllowedLearnHarnessTarget("/opt/LearnHarness/learnharness", "linux"),
    true,
  );
  assert.equal(
    isAllowedLearnHarnessTarget(
      "/opt/apps/LearnHarness-0.8.0.AppImage",
      "linux",
    ),
    true,
  );
  assert.equal(
    isAllowedLearnHarnessTarget("/opt/apps/learnharness.appimage", "linux"),
    true,
  );
  assert.equal(isAllowedLearnHarnessTarget("learnharness", "linux"), false);
  assert.equal(isAllowedLearnHarnessTarget("/bin/sh", "linux"), false);
  assert.equal(
    isAllowedLearnHarnessTarget("/tmp/not-a-real-app", "linux"),
    false,
  );
});

test("focusOrLaunchLearnHarness returns a note for missing or empty paths without throwing", (t) => {
  const dir = createTempDir(t, "t3lh-launcher");
  const exeName =
    process.platform === "win32" ? "LearnHarness.exe" : "learnharness";
  const missing = path.join(dir, "does-not-exist", exeName);

  const missingResult = focusOrLaunchLearnHarness(missing);
  assert.equal(missingResult.launched, false);
  assert.match(missingResult.note, /not found/i);
  assert.ok(missingResult.note.toLowerCase().includes("learnharness"));

  const emptyResult = focusOrLaunchLearnHarness("   ");
  assert.equal(emptyResult.launched, false);
  assert.match(emptyResult.note, /not configured/i);
});

test("focusOrLaunchLearnHarness rejects arbitrary executables, relative paths, and symlink bypasses", () => {
  const { calls, spawnFn } = makeSpawnMock();

  const winCmd = focusOrLaunchLearnHarness(
    "C:\\Windows\\System32\\cmd.exe",
    fakeOptions("win32", false, spawnFn),
  );
  assert.equal(winCmd.launched, false);
  assert.match(winCmd.note, /not an allowed LearnHarness/i);

  const posixSh = focusOrLaunchLearnHarness(
    "/bin/sh",
    fakeOptions("linux", false, spawnFn),
  );
  assert.equal(posixSh.launched, false);
  assert.match(posixSh.note, /not an allowed LearnHarness/i);

  const fakeApp = focusOrLaunchLearnHarness(
    "/tmp/not-a-real-app",
    fakeOptions("linux", false, spawnFn),
  );
  assert.equal(fakeApp.launched, false);
  assert.match(fakeApp.note, /not an allowed LearnHarness/i);

  const relWin = focusOrLaunchLearnHarness(
    "LearnHarness.exe",
    fakeOptions("win32", false, spawnFn),
  );
  assert.equal(relWin.launched, false);
  assert.match(relWin.note, /not an allowed LearnHarness/i);

  // Symlink named learnharness pointing to /bin/sh must be rejected after realpath.
  const symlinkPosix = focusOrLaunchLearnHarness(
    "/opt/LearnHarness/learnharness",
    fakeOptions("linux", false, spawnFn, {
      realpathSync: () => "/bin/sh",
    }),
  );
  assert.equal(symlinkPosix.launched, false);
  assert.match(symlinkPosix.note, /not an allowed LearnHarness/i);

  // Symlink named LearnHarness.exe pointing to cmd.exe must be rejected after realpath.
  const symlinkWin = focusOrLaunchLearnHarness(
    "C:\\Apps\\LearnHarness.exe",
    fakeOptions("win32", false, spawnFn, {
      realpathSync: () => "C:\\Windows\\System32\\cmd.exe",
    }),
  );
  assert.equal(symlinkWin.launched, false);
  assert.match(symlinkWin.note, /not an allowed LearnHarness/i);

  assert.equal(calls.length, 0);
});

test("focusOrLaunchLearnHarness swallows async spawn errors via an error listener", async (t) => {
  const dir = createTempDir(t, "t3lh-launcher-bad");
  const exeName =
    process.platform === "win32" ? "LearnHarness.exe" : "learnharness";
  const fakeExe = path.join(dir, exeName);
  writeFile(fakeExe, "this is not an executable");

  // The async spawn failure (if any) must be handled by the attached error
  // listener and must not crash the test process.
  const result = focusOrLaunchLearnHarness(fakeExe);
  assert.equal(typeof result.launched, "boolean");
  assert.equal(typeof result.note, "string");
  await new Promise((resolve) => setTimeout(resolve, 75));
});

test("focusOrLaunchLearnHarness opens a macOS .app bundle with open -a", () => {
  const { calls, spawnFn } = makeSpawnMock();
  const appPath = "/Applications/LearnHarness.app";
  const result = focusOrLaunchLearnHarness(
    appPath,
    fakeOptions("darwin", true, spawnFn),
  );

  assert.equal(result.launched, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "open");
  assert.deepEqual(calls[0].args, ["-a", appPath]);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, "ignore");
});

test("focusOrLaunchLearnHarness spawns a macOS raw binary directly", () => {
  const { calls, spawnFn } = makeSpawnMock();
  const binaryPath = "/usr/local/bin/learnharness";
  const result = focusOrLaunchLearnHarness(
    binaryPath,
    fakeOptions("darwin", false, spawnFn),
  );

  assert.equal(result.launched, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, binaryPath);
  assert.deepEqual(calls[0].args, []);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, "ignore");
});

test("focusOrLaunchLearnHarness spawns a Windows executable directly with windowsHide false", () => {
  const { calls, spawnFn } = makeSpawnMock();
  const exePath = "C:\\Apps\\LearnHarness.exe";
  const result = focusOrLaunchLearnHarness(
    exePath,
    fakeOptions("win32", false, spawnFn),
  );

  assert.equal(result.launched, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, exePath);
  assert.deepEqual(calls[0].args, []);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, "ignore");
  assert.equal(calls[0].options.windowsHide, false);
});

test("focusOrLaunchLearnHarness spawns a Linux binary or AppImage directly", () => {
  const { calls, spawnFn } = makeSpawnMock();
  const binaryPath = "/opt/LearnHarness/learnharness";
  const result = focusOrLaunchLearnHarness(
    binaryPath,
    fakeOptions("linux", false, spawnFn),
  );

  assert.equal(result.launched, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, binaryPath);
  assert.deepEqual(calls[0].args, []);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, "ignore");

  const appImagePath = "/opt/apps/LearnHarness-0.8.0.AppImage";
  const appImageResult = focusOrLaunchLearnHarness(
    appImagePath,
    fakeOptions("linux", false, spawnFn),
  );
  assert.equal(appImageResult.launched, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].command, appImagePath);
});

test("focusOrLaunchLearnHarness rejects a directory on Linux", () => {
  const { calls, spawnFn } = makeSpawnMock();
  const result = focusOrLaunchLearnHarness(
    "/opt/learnharness",
    fakeOptions("linux", true, spawnFn),
  );

  assert.equal(result.launched, false);
  assert.match(result.note, /directory/i);
  assert.equal(calls.length, 0);
});
