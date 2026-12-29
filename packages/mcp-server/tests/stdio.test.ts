import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TOOL_NAMES } from "../src/server.js";
import { createFixture } from "./test-helpers.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(thisDir, "..", "..");
const entryPath = path.join(packageRoot, "dist", "index.js");

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test(
  "stdio server speaks clean JSON-RPC: tools/list shows all 7 tools and tools/call works",
  { timeout: 30_000 },
  async (t) => {
    assert.equal(
      fs.existsSync(entryPath),
      true,
      `built entrypoint missing at ${entryPath}; run npm run build -w packages/mcp-server first`,
    );
    const f = createFixture(t);

    const child = spawn(process.execPath, [entryPath], {
      cwd: packageRoot,
      env: {
        ...f.env,
        T3_LH_BRIDGE_DIR: f.bridgeDir,
        T3_LH_DATA_DIR: f.dataDir,
        T3_LH_EXE_PATH: f.exePath,
        T3_LH_CONFIG: f.configPath,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const rawStdoutLines: string[] = [];
    const jsonRpcMessages: any[] = [];
    const protocolErrors: string[] = [];
    let stdoutBuffer = "";
    let stderrText = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderrText += chunk.toString("utf8");
    });

    interface PendingRequest {
      resolve: (value: any) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
    const pending = new Map<number, PendingRequest>();
    let nextId = 1;

    const handleLine = (line: string): void => {
      rawStdoutLines.push(line);
      if (line.trim().length === 0) {
        protocolErrors.push("empty stdout line");
        return;
      }
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        protocolErrors.push(`non-JSON stdout line: ${JSON.stringify(line)}`);
        return;
      }
      if (
        message === null ||
        typeof message !== "object" ||
        Array.isArray(message) ||
        message.jsonrpc !== "2.0"
      ) {
        protocolErrors.push(`non-JSON-RPC stdout line: ${line}`);
        return;
      }
      jsonRpcMessages.push(message);
      if (typeof message.id === "number" && pending.has(message.id)) {
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
          entry.reject(
            new Error(`JSON-RPC error: ${JSON.stringify(message.error)}`),
          );
        } else {
          entry.resolve(message.result);
        }
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      let newlineIndex: number;
      while ((newlineIndex = stdoutBuffer.indexOf("\n")) >= 0) {
        let line = stdoutBuffer.slice(0, newlineIndex);
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        handleLine(line);
      }
    });
    child.on("error", (error) => {
      protocolErrors.push(`child process error: ${String(error)}`);
    });

    const request = (method: string, params?: unknown): Promise<any> => {
      const id = nextId;
      nextId += 1;
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new Error(
              `Timed out waiting for ${method} (id=${id}). stderr=${stderrText}`,
            ),
          );
        }, 10_000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${payload}\n`);
      });
    };

    const notify = (method: string, params?: unknown): void => {
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
      child.stdin.write(`${payload}\n`);
    };

    try {
      const init = await request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "mcp-stdio-smoke-test", version: "1.0.0" },
      });
      assert.ok(init.protocolVersion);
      assert.ok(init.serverInfo?.name);

      notify("notifications/initialized");

      const toolsList = await request("tools/list", {});
      assert.ok(Array.isArray(toolsList.tools));
      assert.equal(toolsList.tools.length, 7);
      const listedNames = toolsList.tools
        .map((tool: any) => tool.name)
        .sort();
      assert.deepEqual(listedNames, [...TOOL_NAMES].sort());
      for (const tool of toolsList.tools) {
        assert.equal(typeof tool.description, "string");
        assert.ok(tool.inputSchema);
      }

      const listCall = await request("tools/call", {
        name: "learnharness_list_sessions",
        arguments: { projectName: "mini-torch" },
      });
      assert.notEqual(listCall.isError, true);
      const listed = JSON.parse(listCall.content[0].text);
      assert.equal(listed.count, 1);
      assert.equal(listed.sessions[0].id, "chat_a");

      const openCall = await request("tools/call", {
        name: "learnharness_open_session",
        arguments: {
          sourceType: "codebase",
          goal: "Stdio smoke session",
          projectContext: {
            projectName: "mini-torch",
            projectRoot: f.projectDir,
            repoSummary: "Minimal training loop",
            focusQuestion: "How does loss scaling work?",
            keyFiles: [{ path: "src/train.py", role: "training loop" }],
          },
          graphNodeIds: ["n1", "n2"],
          language: { explanationLanguage: "bs" },
          focusApp: false,
        },
      });
      assert.notEqual(openCall.isError, true);
      const openData = JSON.parse(openCall.content[0].text);
      assert.equal(openData.status, "pending");
      assert.equal(openData.mode, "teach");
      assert.match(openData.requestId, /^req_/);
      const requestFile = path.join(
        f.bridgeDir,
        "requests",
        `${openData.requestId}.json`,
      );
      assert.equal(fs.existsSync(requestFile), true);
      const persisted = JSON.parse(fs.readFileSync(requestFile, "utf8"));
      assert.equal(persisted.status, "pending");
      assert.equal(persisted.projectContext.projectName, "mini-torch");
      assert.equal(persisted.graphPropositions.length, 2);
      assert.deepEqual(persisted.language, {
        explanationLanguage: "bs",
        terminologyLanguage: "en",
      });

      const queueCall = await request("tools/call", {
        name: "learnharness_queue_list",
        arguments: { status: "pending" },
      });
      assert.notEqual(queueCall.isError, true);
      const queue = JSON.parse(queueCall.content[0].text);
      assert.equal(queue.count, 1);
      assert.equal(queue.requests[0].id, openData.requestId);

      // Give any late contamination a chance to arrive before checking stdout.
      await delay(100);
      assert.equal(
        protocolErrors.length,
        0,
        `stdout protocol errors: ${protocolErrors.join(" | ")}`,
      );
      assert.ok(rawStdoutLines.length >= 5);
      for (const line of rawStdoutLines) {
        assert.notEqual(line.trim().length, 0);
        const parsed = JSON.parse(line);
        assert.equal(parsed.jsonrpc, "2.0");
      }
      assert.ok(jsonRpcMessages.length >= 5);
      assert.ok(
        jsonRpcMessages.every((message) => message.jsonrpc === "2.0"),
      );
    } finally {
      child.stdin.end();
      const exitPromise = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => resolve());
      });
      child.kill();
      await Promise.race([exitPromise, delay(3000)]);
      if (stdoutBuffer.trim().length > 0) {
        handleLine(stdoutBuffer);
        stdoutBuffer = "";
      }
    }

    // Final stdout hygiene check after the child has been stopped.
    assert.equal(
      protocolErrors.length,
      0,
      `stdout protocol errors: ${protocolErrors.join(" | ")}`,
    );
    for (const line of rawStdoutLines) {
      assert.notEqual(line.trim().length, 0);
      const parsed = JSON.parse(line);
      assert.equal(parsed.jsonrpc, "2.0");
    }
  },
);
